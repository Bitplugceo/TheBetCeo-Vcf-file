// 24/7 notification tick. Called every 15 minutes by the GitHub Actions
// workflow (x-send-secret) AND piggybacked (throttled, deduped) on public
// page API reads, so events fire even if the scheduler is delayed.
// Every event is claimed once in notify_events — ticks can race safely.
// Issue 128: each section runs in its own try/catch; one failing section
// can never silence the drop/digest/slot events behind it.
import {notifyBroadcast,notifyPhone,claimEvent,ensureNotifyTables,retryFailedEvents,cleanNotifyRecords} from "./notify.js";
import {getSettings,dropTimesFrom,releasedAt} from "./settings.js";
import {ensureSponsoredTables,sponsoredSettings,sweepExpired} from "./sponsored.js";
import {ensureTables,ensureDownloadEvents,hourWords} from "./contacts.js";
import {claimSaveReminders} from "./save-reminder.js";
import {autoMessages,dueSlot,fill,isDropDay,LATE_MS} from "./auto-messages.js";
import {sweepChecks} from "./task-check.js";
import {secretMatches,secretGuessLimited} from "./send-push.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const sql=d=>d.toISOString().slice(0,19).replace("T"," ");
const parseSql=s=>new Date(String(s).replace(" ","T")+"Z");

// "1 hour", "30 minutes", "6 hours": how long it really is until the drop.
const untilWords=ms=>{const m=Math.max(5,Math.round(ms/300e3)*5);
  return m<55?m+" minutes":Math.round(m/60)===1?"1 hour":Math.round(m/60)+" hours";};
export async function notifyTick(env,now=new Date()){
  const fired=[];const errors=[];
  if(!env.DB)return {fired,errors};
  const section=async(name,fn)=>{try{await fn();}
    catch(e){errors.push({section:name,error:String(e).slice(0,160)});}};
  await section("setup",async()=>{
    await ensureTables(env.DB);await ensureSponsoredTables(env.DB);await ensureNotifyTables(env.DB);
  });
  // 0) Issue 124: retry due failed events first (stored body/audience).
  await section("retries",async()=>{fired.push(...await retryFailedEvents(env));});
  // 1) Sponsored expiry sweep -> advertiser push + one slot-free broadcast.
  await section("sweep",async()=>{await sweepExpired(env);});
  let cfg={maxSlots:5,sectionVisible:true};let ads=[];
  await section("sponsored-read",async()=>{
    cfg=await sponsoredSettings(env.DB);
    const live=await env.DB.prepare(
      "SELECT id,business,phone,ends_at FROM sponsored_ads WHERE status='live' ORDER BY ends_at ASC").all();
    ads=live.results||[];
  });
  // Issue 114/116: full/nextSlotAt from ALL live ads (no preview mode);
  // opening needs (live-max+1) expiries when live exceeds max.
  // Round-2 136: null/invalid ends_at never drives the countdown maths
  // (the sweep above expires such ads; this guards a failed sweep too).
  const full=ads.length>=cfg.maxSlots;
  const validEnds=ads.map(a=>a.ends_at)
    .filter(v=>v&&Number.isFinite(parseSql(v).getTime())).sort();
  const nextSlotAt=full?(validEnds[ads.length-cfg.maxSlots]||null):null;
  // Round-2 120: pause switches for public broadcasts.
  let siteSettings=null; // unreadable settings = fail closed for broadcasts
  await section("settings-read",async()=>{siteSettings=await getSettings(env.DB);});
  // What the owner set for every message that goes out by itself. Not readable: none goes out.
  let auto=null;
  await section("auto-read",async()=>{auto=await autoMessages(env.DB,siteSettings);});
  // 2) Countdown ending: full slots, next opening within 24h / 1h.
  //    Suppressed while Diana has hidden the section (issue 108 spirit).
  await section("slot-countdown",async()=>{
    // Round-2 120: no countdown invitations while hidden, Sponsored is
    // closed, or the site is in maintenance. (Advertiser expiry
    // warnings below are private to the ad owner and still go out.)
    if(!full||!nextSlotAt||cfg.sectionVisible===false||!siteSettings||
       siteSettings.maintenance||siteSettings.sponsoredOpen===false||!auto?.ads.on)return;
    const ms=parseSql(nextSlotAt)-now;
    if(ms>0&&ms<=3600e3)
      fired.push({event:"slot-countdown-1h",...(await notifyBroadcast(env,{
        key:`slot-countdown-1h:${nextSlotAt}`,audience:"all",
        body:"Sponsored ⭐ slot opens in under 1 hour ⏳\nVerified members — get ready to secure it for a week!",url:"/#sponsored"}))});
    else if(ms>3600e3&&ms<=24*3600e3)
      fired.push({event:"slot-countdown-24h",...(await notifyBroadcast(env,{
        key:`slot-countdown-24h:${nextSlotAt}`,audience:"all",
        body:"Sponsored ⭐ countdown is ending ⏳\nA top slot opens within 24 hours — verified members, get ready!",url:"/#sponsored"}))});
  });
  // 3) Advertiser expiry warnings (24h / 1h before their ad leaves).
  for(const ad of ads){
    await section("ad-expiry:"+ad.id,async()=>{
      if(!ad.ends_at)return;
      const ms=parseSql(ad.ends_at)-now;
      if(ms>0&&ms<=3600e3)
        fired.push({event:"ad-expiry-1h",...(await notifyPhone(env,{
          key:`ad-expiry-1h:${ad.id}:${ad.ends_at}`,phone:ad.phone,
          body:`Sponsored ⭐ ending soon ⏳\nYour ad “${ad.business}” leaves the top in under 1 hour. Apply again to stay.`,url:"/#sponsored"}))});
      else if(ms>3600e3&&ms<=24*3600e3)
        fired.push({event:"ad-expiry-24h",...(await notifyPhone(env,{
          key:`ad-expiry-24h:${ad.id}:${ad.ends_at}`,phone:ad.phone,
          body:`Sponsored ⭐ ends tomorrow ⏳\nYour ad “${ad.business}” has under 24 hours left at the top.`,url:"/#sponsored"}))});
    });
  }
  // 4) Contact drop: reminder 1h before, live at drop time.
  //    LOCKED (owner 2026-12-27): only Premium members are told about a new
  //    file. A free member opens the site on the drop days by themselves.
  //    Issue 127: drop-live catches up for 24h after the drop (deduped by
  //    key), so a scheduler outage no longer loses the announcement.
  let nextDrop=null;
  await section("drop",async()=>{
    const settings=siteSettings;
    if(!settings)return; // settings unreadable: retry next tick (catch-up window)
    // Round-2 120: maintenance pauses drop reminder/live pushes too —
    // subscribers must not be told "download now" into a paused site.
    // The dedupe keys are not claimed, so ending maintenance inside the
    // catch-up window still announces the drop.
    if(settings.maintenance){
      const {next}=dropTimesFrom(settings,now);
      nextDrop=next?next.toISOString():null;
      return;
    }
    const {last,next}=dropTimesFrom(settings,now);
    nextDrop=next?next.toISOString():null;
    if(!auto)return;
    const soon=auto["drop-soon"],live=auto["drop-live"];
    if(soon.on&&next&&next-now>0&&next-now<=soon.before*60e3)
      fired.push({event:"drop-reminder",...(await notifyBroadcast(env,{
        key:`drop-reminder:${next.toISOString()}`,audience:soon.audience,
        body:fill(soon.body,{time:untilWords(next-now)}),url:"/#download"}))});
    // A drop that never was (the days were changed after it) is not told.
    const changed=settings.dropChangedAt?new Date(settings.dropChangedAt):null;
    const switched=live.since?parseSql(live.since):null; // switched on after the drop: the next one
    if(live.on&&!(switched&&switched>last)&&last&&now-last>=0&&now-last<=24*3600e3&&!(changed&&changed>last))
      fired.push({event:"drop-live",...(await notifyBroadcast(env,{
        key:`drop-live:${last.toISOString()}`,audience:live.audience,
        body:live.body,url:"/#download"}))});
  });
  // 5) Premium new-contacts COUNT — drop days only (Diana 2026-12-26:
  //    no push for every new joiner, no hourly digest spam). Once on
  //    each drop day from midday Lagos until the drop, Premium members
  //    get ONE count of contacts joined since the last drop; they can
  //    download anytime.
  await section("premium-drop-digest",async()=>{
    const settings=siteSettings;
    if(!settings||settings.maintenance)return;
    const digest=auto?.digest;if(!digest?.on)return;
    // Before a drop on the same day it may still go out until the drop.
    const today=isDropDay(settings,now),dropHour=Number(settings.dropHourLagos??20);
    const room=today?(dropHour-Number(digest.time.slice(0,2)))*3600e3-Number(digest.time.slice(3))*60e3:0;
    const slot=dueSlot(digest,now,room>0?room:LATE_MS);if(!slot)return;
    const {last}=dropTimesFrom(settings,now);
    if(!last)return;
    const nc=await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM contacts WHERE created_at>=? AND city<>'Unknown'") // a list put in by the owner is not new people
      .bind(sql(releasedAt(last))).first();
    const n=nc?.n||0;
    const dayKey=slot.key.slice(0,10);
    if(!n){await claimEvent(env,`premium-drop-digest:${dayKey}`,"premium","","/");return;}
    fired.push({event:"premium-drop-digest",...(await notifyBroadcast(env,{
      key:`premium-drop-digest:${dayKey}`,audience:digest.audience,
      body:fill(digest.body,{n,drop:today?hourWords(dropHour):"the next drop"}),
      url:"/#download"}))});
  });
  // 6) "Save it to your phone": who downloaded and did not say it is saved.
  await section("save-reminder",async()=>{
    if(!siteSettings||siteSettings.maintenance)return;
    await ensureDownloadEvents(env.DB);
    if(!auto)return;
    const due=await claimSaveReminders(env.DB,now,auto.save);if(!due)return;
    fired.push({event:"save-reminder",...(await notifyBroadcast(env,{key:due.key,audience:due.audience,
      body:auto.save.body,url:"/?saved=ask"}))});
  });
  // The 24-hour check of the free task: open, warn, pause.
  await section("task-checks",async()=>{if(siteSettings&&!siteSettings.maintenance)fired.push(...await sweepChecks(env));});
  // 7) The owner's own messages. Two in one run at most: the server may only
  //    ask the database so often; the next run takes the rest.
  await section("own-messages",async()=>{
    if(!siteSettings||siteSettings.maintenance||!auto)return;
    const due=auto.own.filter(m=>m.on).map(m=>({m,slot:dueSlot(m,now)})).filter(x=>x.slot)
      .map(x=>({...x,key:"auto:"+x.m.id+":"+x.slot.key}));
    if(!due.length)return;
    const done=new Set((await env.DB.prepare("SELECT event_key FROM notify_events WHERE event_key IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(due.map(x=>x.key))).all()).results.map(r=>r.event_key));
    for(const x of due.filter(x=>!done.has(x.key)).slice(0,2))
      fired.push({event:"own-message",...(await notifyBroadcast(env,{key:x.key,audience:x.m.audience,body:x.m.body,url:"/"}))});
  });
  await section("clean",async()=>{ // once a day
    if(await claimEvent(env,"clean:"+now.toISOString().slice(0,10),"system","","/"))await cleanNotifyRecords(env);});
  return {fired:fired.filter(f=>!f.deduped),more:fired.some(f=>f.more),errors,checkedAt:now.toISOString(),
    slots:{live:ads.length,maxSlots:cfg.maxSlots,full,nextSlotAt},
    nextDrop};
}
// Traffic piggyback: at most one tick per 10 minutes, claimed in D1.
let lastTickBucket=0;
export async function maybeNotifyTick(env,ctx){
  try{
    const bucket=Math.floor(Date.now()/600e3);
    // D1 emergency: same 10-min bucket in this isolate = no D1 claim at all.
    if(bucket===lastTickBucket)return;
    lastTickBucket=bucket;
    if(!(await claimEvent(env,`tick:${bucket}`,"system","","/")))return;
    const p=notifyTick(env).catch(()=>{});
    if(ctx&&ctx.waitUntil)ctx.waitUntil(p);else await p;
  }catch(e){}
}
const redact=s=>String(s||"").replace(/\+?\d{10,}/g,"[phone]");
export async function onRequest({request,env}){
  // Round-2 135: every branch answers JSON, even on DB failure.
  try{
    if(!env.DB)return json({error:"database not bound yet"},503);
    if(request.method==="GET"){ // status only, sends nothing
      await ensureNotifyTables(env.DB);
      const configured=Boolean(env.VAPID_PUBLIC_KEY&&env.VAPID_PRIVATE_KEY&&env.SEND_SECRET);
      const givenSecret=request.headers.get("x-send-secret");
      // Issue 126: public status carries NO events/audiences/phones.
      if(!(await secretMatches(givenSecret,env.SEND_SECRET))){
        // Round-2 121: a presented-but-wrong secret on GET counts toward
        // the shared 10/hour/IP budget — no unthrottled guessing oracle.
        if(givenSecret&&env.SEND_SECRET&&await secretGuessLimited(env,request))
          return json({error:"too many attempts"},429);
        return json({ok:true,configured});
      }
      const subs=await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first().catch(()=>({n:0}));
      const events=await env.DB.prepare(
        "SELECT event_key,audience,sent,status,attempts,created_at FROM notify_events ORDER BY created_at DESC LIMIT 20").all().catch(()=>({results:[]}));
      return json({ok:true,configured,subscriptions:subs?.n??0,
        recentEvents:(events.results||[]).map(e=>({...e,
          event_key:redact(e.event_key),
          audience:String(e.audience||"").startsWith("phone:")?"phone":e.audience}))});
    }
    if(request.method!=="POST")return json({error:"method not allowed"},405);
    // Issue 137 + round-2 121/132: constant-time compare + the shared
    // atomic failed-guess throttle.
    if(!(await secretMatches(request.headers.get("x-send-secret"),env.SEND_SECRET))){
      if(env.SEND_SECRET&&await secretGuessLimited(env,request))
        return json({error:"too many attempts"},429);
      return json({error:"unauthorized"},401);
    }
    return json({ok:true,...(await notifyTick(env))});
  }catch(e){
    console.error("notify-cron error",String(e).slice(0,200));
    return json({error:"server error"},500);
  }
}
