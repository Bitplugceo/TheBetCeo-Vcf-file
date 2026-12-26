// 24/7 notification tick. Called every 15 minutes by the GitHub Actions
// workflow (x-send-secret) AND piggybacked (throttled, deduped) on public
// page API reads, so events fire even if the scheduler is delayed.
// Every event is claimed once in notify_events — ticks can race safely.
import {notifyBroadcast,notifyPhone,claimEvent,ensureNotifyTables} from "./notify.js";
import {getSettings,dropTimesFrom} from "./settings.js";
import {ensureSponsoredTables,sponsoredSettings,sweepExpired} from "./sponsored.js";
import {ensureTables} from "./contacts.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const sql=d=>d.toISOString().slice(0,19).replace("T"," ");
const parseSql=s=>new Date(String(s).replace(" ","T")+"Z");

export async function notifyTick(env,now=new Date()){
  const fired=[];
  if(!env.DB)return {fired};
  await ensureTables(env.DB);await ensureSponsoredTables(env.DB);await ensureNotifyTables(env.DB);
  // 1) Sponsored expiry sweep -> advertiser push + slot-free broadcast.
  await sweepExpired(env);
  const cfg=await sponsoredSettings(env.DB);
  const live=await env.DB.prepare(
    "SELECT id,business,phone,ends_at FROM sponsored_ads WHERE status='live' ORDER BY ends_at ASC").all();
  const ads=live.results||[];
  const preview=cfg.previewFull&&ads.length===0&&cfg.showExample;
  const full=preview||ads.length>=cfg.maxSlots;
  const nextSlotAt=preview?cfg.previewEndsAt:(ads[0]?.ends_at||null);
  // 2) Countdown ending: full slots, next opening within 24h / 1h.
  if(full&&nextSlotAt){
    const ms=parseSql(nextSlotAt)-now;
    if(ms>0&&ms<=3600e3)
      fired.push({event:"slot-countdown-1h",...(await notifyBroadcast(env,{
        key:`slot-countdown-1h:${nextSlotAt}`,audience:"all",
        body:"Sponsored ⭐ slot opens in under 1 hour ⏳\nVerified members — get ready to secure it for a week!",url:"/#sponsored"}))});
    else if(ms>3600e3&&ms<=24*3600e3)
      fired.push({event:"slot-countdown-24h",...(await notifyBroadcast(env,{
        key:`slot-countdown-24h:${nextSlotAt}`,audience:"all",
        body:"Sponsored ⭐ countdown is ending ⏳\nA top slot opens within 24 hours — verified members, get ready!",url:"/#sponsored"}))});
  }
  // 3) Advertiser expiry warnings (24h / 1h before their ad leaves).
  for(const ad of ads){
    if(!ad.ends_at)continue;
    const ms=parseSql(ad.ends_at)-now;
    if(ms>0&&ms<=3600e3)
      fired.push({event:"ad-expiry-1h",...(await notifyPhone(env,{
        key:`ad-expiry-1h:${ad.id}:${ad.ends_at}`,phone:ad.phone,
        body:`Sponsored ⭐ ending soon ⏳\nYour ad “${ad.business}” leaves the top in under 1 hour. Apply again to stay.`,url:"/#sponsored"}))});
    else if(ms>3600e3&&ms<=24*3600e3)
      fired.push({event:"ad-expiry-24h",...(await notifyPhone(env,{
        key:`ad-expiry-24h:${ad.id}:${ad.ends_at}`,phone:ad.phone,
        body:`Sponsored ⭐ ends tomorrow ⏳\nYour ad “${ad.business}” has under 24 hours left at the top.`,url:"/#sponsored"}))});
  }
  // 4) Contact drop: reminder 1h before, live at drop time.
  const settings=await getSettings(env.DB);
  const {last,next}=dropTimesFrom(settings,now);
  if(next&&next-now>0&&next-now<=3600e3)
    fired.push({event:"drop-reminder",...(await notifyBroadcast(env,{
      key:`drop-reminder:${next.toISOString()}`,audience:"all",
      body:"New contacts drop in 1 hour ⏰\nSave your contact now so you are inside the file when it opens!",url:"/#download"}))});
  if(last&&now-last>=0&&now-last<=2*3600e3){
    const waiting=await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM contacts WHERE created_at>?").bind(sql(new Date(last-7*864e5))).first().catch(()=>({n:0}));
    fired.push({event:"drop-live",...(await notifyBroadcast(env,{
      key:`drop-live:${last.toISOString()}`,audience:"all",
      body:"New contacts are ready\nDownload is now available for everyone",url:"/#download"}))});
    void waiting;
  }
  // 5) Hourly digest: new contacts + new Premium since the last digest
  //    hour — steady updates without spamming per registration.
  const hourKey=now.toISOString().slice(0,13);
  const hourStart=new Date(now);hourStart.setUTCMinutes(0,0,0);
  const prevStart=new Date(hourStart-3600e3);
  if(await claimEvent(env,`digest-check:${hourKey}`,"all","","/")){
    const nc=await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts WHERE created_at>=? AND created_at<?")
      .bind(sql(prevStart),sql(hourStart)).first().catch(()=>({n:0}));
    const np=await env.DB.prepare("SELECT COUNT(*) AS n FROM premium WHERE activated_at>=? AND activated_at<?")
      .bind(sql(prevStart),sql(hourStart)).first().catch(()=>({n:0}));
    if((nc?.n||0)>0||(np?.n||0)>0){
      const parts=[];
      if(nc.n)parts.push(`${nc.n} new contact${nc.n===1?"":"s"} joined 🔥`);
      if(np.n)parts.push(`${np.n} new Premium ⭐ member${np.n===1?"":"s"}`);
      fired.push({event:"digest",...(await notifyBroadcast(env,{
        key:`digest:${hourKey}`,audience:"all",
        body:parts.join("\n")+"\nOpen the app — download the newest file!",url:"/#download"}))});
    }
  }
  return {fired:fired.filter(f=>!f.deduped),checkedAt:now.toISOString(),
    slots:{live:ads.length,maxSlots:cfg.maxSlots,full,preview:!!preview,nextSlotAt},
    nextDrop:next?next.toISOString():null};
}
// Traffic piggyback: at most one tick per 10 minutes, claimed in D1.
export async function maybeNotifyTick(env,ctx){
  try{
    const bucket=Math.floor(Date.now()/600e3);
    if(!(await claimEvent(env,`tick:${bucket}`,"system","","/")))return;
    const p=notifyTick(env).catch(()=>{});
    if(ctx&&ctx.waitUntil)ctx.waitUntil(p);else await p;
  }catch(e){}
}
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  if(request.method==="GET"){ // status only, sends nothing
    await ensureNotifyTables(env.DB);
    const subs=await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first().catch(()=>({n:0}));
    const events=await env.DB.prepare(
      "SELECT event_key,audience,sent,created_at FROM notify_events ORDER BY created_at DESC LIMIT 20").all().catch(()=>({results:[]}));
    return json({ok:true,configured:Boolean(env.VAPID_PUBLIC_KEY&&env.VAPID_PRIVATE_KEY&&env.SEND_SECRET),
      subscriptions:subs?.n??0,recentEvents:events.results||[]});
  }
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  if(!env.SEND_SECRET||request.headers.get("x-send-secret")!==env.SEND_SECRET)
    return json({error:"unauthorized"},401);
  return json({ok:true,...(await notifyTick(env))});
}
