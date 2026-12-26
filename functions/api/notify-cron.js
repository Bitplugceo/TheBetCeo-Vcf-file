// 24/7 notification tick. Called every 15 minutes by the GitHub Actions
// workflow (x-send-secret) AND piggybacked (throttled, deduped) on public
// page API reads, so events fire even if the scheduler is delayed.
// Every event is claimed once in notify_events — ticks can race safely.
// Issue 128: each section runs in its own try/catch; one failing section
// can never silence the drop/digest/slot events behind it.
import {notifyBroadcast,notifyPhone,claimEvent,ensureNotifyTables,retryFailedEvents} from "./notify.js";
import {getSettings,dropTimesFrom} from "./settings.js";
import {ensureSponsoredTables,sponsoredSettings,sweepExpired} from "./sponsored.js";
import {ensureTables} from "./contacts.js";
import {secretMatches,secretGuessLimited} from "./send-push.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const sql=d=>d.toISOString().slice(0,19).replace("T"," ");
const parseSql=s=>new Date(String(s).replace(" ","T")+"Z");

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
  // 2) Countdown ending: full slots, next opening within 24h / 1h.
  //    Suppressed while Diana has hidden the section (issue 108 spirit).
  await section("slot-countdown",async()=>{
    // Round-2 120: no countdown invitations while hidden, Sponsored is
    // closed, or the site is in maintenance. (Advertiser expiry
    // warnings below are private to the ad owner and still go out.)
    if(!full||!nextSlotAt||cfg.sectionVisible===false||!siteSettings||
       siteSettings.maintenance||siteSettings.sponsoredOpen===false)return;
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
    if(next&&next-now>0&&next-now<=3600e3)
      fired.push({event:"drop-reminder",...(await notifyBroadcast(env,{
        key:`drop-reminder:${next.toISOString()}`,audience:"all",
        body:"New contacts drop in 1 hour ⏰\nSave your contact now so you are inside the file when it opens!",url:"/#download"}))});
    if(last&&now-last>=0&&now-last<=24*3600e3)
      fired.push({event:"drop-live",...(await notifyBroadcast(env,{
        key:`drop-live:${last.toISOString()}`,audience:"all",
        body:"New contacts are ready\nDownload is now available for everyone",url:"/#download"}))});
  });
  // 5) Hourly digest with a watermark (issue 127): counts everything since
  //    the last processed hour (bounded to 24h catch-up, aggregated into
  //    ONE digest), and the watermark is claimed only AFTER the counts
  //    succeed — a DB failure retries next tick instead of losing the hour.
  await section("digest",async()=>{
    const hourStart=new Date(now);hourStart.setUTCMinutes(0,0,0);
    // Round-2 119: validate watermark keys — malformed or future keys are
    // deleted instead of sorting first and breaking catch-up forever
    // (a real watermark is only ever claimed for the current hour).
    const {results:marks}=await env.DB.prepare(
      "SELECT event_key FROM notify_events WHERE event_key LIKE 'digest-check:%' ORDER BY event_key DESC LIMIT 100").all();
    let start=null;
    for(const m of marks||[]){
      const key=m.event_key;
      const parsed=/^digest-check:\d{4}-\d{2}-\d{2}T\d{2}$/.test(key)
        ?new Date(key.slice("digest-check:".length)+":00:00Z"):null;
      if(!parsed||isNaN(parsed)||parsed>hourStart){
        await env.DB.prepare("DELETE FROM notify_events WHERE event_key=?")
          .bind(key).run().catch(()=>{});
        continue;
      }
      if(!start)start=parsed; // latest valid watermark wins
    }
    if(!start)start=new Date(hourStart-3600e3); // first run: previous hour only
    start=new Date(Math.max(start.getTime(),hourStart-24*3600e3));
    if(start>=hourStart)return;
    const nc=await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts WHERE created_at>=? AND created_at<?")
      .bind(sql(start),sql(hourStart)).first();
    const np=await env.DB.prepare("SELECT COUNT(*) AS n FROM premium WHERE activated_at>=? AND activated_at<?")
      .bind(sql(start),sql(hourStart)).first();
    const hourKey=hourStart.toISOString().slice(0,13);
    if((nc?.n||0)>0||(np?.n||0)>0){
      const parts=[];
      if(nc.n)parts.push(`${nc.n} new contact${nc.n===1?"":"s"} joined 🔥`);
      if(np.n)parts.push(`${np.n} new Premium ⭐ member${np.n===1?"":"s"}`);
      // Round-2 119: send/claim the digest event FIRST (its digest:hour
      // key dedupes and notify_events retries failures), THEN advance
      // the watermark — dying in between re-counts next tick and the
      // dedupe key stops a double digest, instead of losing it.
      const r=await notifyBroadcast(env,{
        key:`digest:${hourKey}`,audience:"all",
        body:parts.join("\n")+"\nOpen the app — download the newest file!",url:"/#download"});
      if(r?.error&&!r?.deduped)return; // claim failed: watermark stays, retry next tick
      fired.push({event:"digest",...r});
    }
    await claimEvent(env,`digest-check:${hourKey}`,"all","","/");
  });
  return {fired:fired.filter(f=>!f.deduped),errors,checkedAt:now.toISOString(),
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
