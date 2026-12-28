// Notification engine core: every push event is claimed ONCE in D1
// (notify_events.event_key PRIMARY KEY) so retries, double-taps, cron +
// traffic ticks racing, and re-approvals can never double-notify.
// Issue 124: a claim is NOT permanent success — events move
// sending -> sent | failed(next_retry_at, attempts) and failed events are
// retried with backoff by retryFailedEvents() on later ticks, so a push
// outage / unconfigured keys / dead worker never silently loses an event.
// Audiences: all / premium / free / save:<time> / owner / one phone.
import {getSettings} from "./settings.js";
import {sponsoredSettings} from "./sponsored.js";
import {sendBroadcastPush,sendUserPushDetailed,sendOwnerPushDetailed} from "./send-push.js";
import {ensureOnce} from "./ensure-cache.js";
import {autoMessages} from "./auto-messages.js";
export const NOTIFY_TITLE=""; // body-only push (Diana 2026-12-26)
const sqlTime=d=>d.toISOString().slice(0,19).replace("T"," ");
const MAX_ATTEMPTS=6;
const backoffMs=attempts=>Math.min(2*3600e3,60e3*Math.pow(4,Math.max(0,attempts-1))); // 1m,4m,16m,64m,2h
const ensureNotifyTablesCache=new WeakMap();
export function ensureNotifyTables(db){
  return ensureOnce(ensureNotifyTablesCache,db,ensureNotifyTablesOnce);
}
async function ensureNotifyTablesOnce(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS notify_events (
    event_key TEXT PRIMARY KEY, audience TEXT NOT NULL, title TEXT, body TEXT,
    url TEXT, sent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
  // Additive retry columns. Existing rows default to 'done' so old events
  // are never re-sent after this upgrade.
  for(const col of ["status TEXT NOT NULL DEFAULT 'done'","attempts INTEGER NOT NULL DEFAULT 0",
                    "last_attempt_at TEXT","next_retry_at TEXT"])
    try{await db.prepare("ALTER TABLE notify_events ADD COLUMN "+col).run();}catch(e){}
}
// Issue 125: long keys are hashed into their stored form, and that stored
// form is used EVERYWHERE (claim, record, retry) — distinct long keys can
// no longer collide on a 200-char truncation.
export async function storedEventKey(key){
  const k=String(key);
  if(k.length<=200)return k;
  const hash=[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(k)))]
    .map(x=>x.toString(16).padStart(2,"0")).join("");
  return k.slice(0,120)+":"+hash;
}
// Claim an event key for a one-off marker (tick buckets, digest watermark);
// true only for the first caller, forever. Markers are born 'done'.
export async function claimEvent(env,key,audience,body,url){
  if(!env.DB||!key)return false;
  await ensureNotifyTables(env.DB);
  const r=await env.DB.prepare(
    "INSERT OR IGNORE INTO notify_events (event_key,audience,title,body,url,status) VALUES (?,?,?,?,?,'done')")
    .bind(await storedEventKey(key),audience,NOTIFY_TITLE,String(body||"").slice(0,300),url||"/").run();
  return !!(r.meta&&r.meta.changes>0);
}
// Claim for SENDING: first caller, or a retry whose backoff has elapsed,
// or a stale 'sending' row whose worker died (>10 min). Atomic UPDATEs
// mean racing ticks still send only once per attempt.
async function claimForSend(env,key,audience,title,body,url){
  await ensureNotifyTables(env.DB);
  const stored=await storedEventKey(key);
  const now=sqlTime(new Date());
  // Round-2 117: the REAL title/body/url/audience are stored, and every
  // re-claim refreshes them — a retry never resends stale first text.
  const cleanTitle=String(title||NOTIFY_TITLE).slice(0,300);
  const cleanBody=String(body||"").slice(0,1000);
  const cleanUrl=url||"/";
  const ins=await env.DB.prepare(
    `INSERT OR IGNORE INTO notify_events (event_key,audience,title,body,url,status,attempts,last_attempt_at)
     VALUES (?,?,?,?,?,'sending',1,?)`)
    .bind(stored,audience,cleanTitle,cleanBody,cleanUrl,now).run();
  if(ins.meta&&ins.meta.changes>0)return{claimed:true,stored,attempts:1};
  const staleBefore=sqlTime(new Date(Date.now()-10*60e3));
  // RETURNING gives THIS claim's attempt number atomically (round-2 118:
  // finishSend is guarded by it, so a stale worker cannot overwrite a
  // newer attempt's result).
  const upd=await env.DB.prepare(
    `UPDATE notify_events SET status='sending',attempts=attempts+1,last_attempt_at=?,next_retry_at=NULL,
       audience=?,title=?,body=?,url=?
     WHERE event_key=? AND attempts<? AND (
       (status='failed' AND (next_retry_at IS NULL OR next_retry_at<=?)) OR
       (status='sending' AND (last_attempt_at IS NULL OR last_attempt_at<=?)))
     RETURNING attempts`)
    .bind(now,audience,cleanTitle,cleanBody,cleanUrl,stored,MAX_ATTEMPTS,now,staleBefore).first();
  if(upd)return{claimed:true,stored,attempts:upd.attempts};
  // Not due yet (or another worker is sending): still refresh the stored
  // text on a failed/sending row so the eventual retry delivers the
  // corrected announcement, not the first attempt's. A done row is never
  // touched — dedupe stays forever.
  await env.DB.prepare(
    `UPDATE notify_events SET audience=?,title=?,body=?,url=?
     WHERE event_key=? AND status='failed'`) // never under a message that is going out
    .bind(audience,cleanTitle,cleanBody,cleanUrl,stored).run().catch(()=>{});
  return{claimed:false,stored};
}
async function finishSend(env,stored,attempts,result,audience){
  // Failure = threw, push unconfigured, nobody received it (including
  // zero subscribers right now — a retry may reach people who subscribe
  // within the backoff window), OR any device failed (round-2 116: one
  // success out of many 500s is NOT done; dead 404/410 and invalid-key
  // endpoints are pruned in send-push and count as removed, not failed,
  // so they cannot force retries forever). Retries reuse the same
  // notification tag, so a re-send replaces rather than stacks.
  // An owner alert that reached no phone is never "done": it tries again.
  const nobody=audience==="owner"&&!!result&&!(result.sent||0)&&!result.already;
  const failed=!result||result.error||nobody||result.configured===false||
    ((result.sent||0)===0&&!result.already&&(result.subscriptions||0)>0)||(result.failed||0)>0||(result.left||0)>0;
  try{
    // Not a fault, only too many phones for one run: go on at once with the
    // rest, and do not use up a try.
    if(result&&!result.error&&(result.left||0)>0&&(result.sent||0)>0){
      const upd=await env.DB.prepare(
        "UPDATE notify_events SET sent=sent+?,status='failed',attempts=0,next_retry_at=? WHERE event_key=? AND attempts=? AND status='sending'")
        .bind(result.sent,sqlTime(new Date()),stored,attempts).run();
      if(!(upd.meta?.changes))return{failed:false,superseded:true};
      return{failed:false,more:true};
    }
    // Round-2 118: only the worker that owns this attempt may finish it.
    if(!failed||attempts>=MAX_ATTEMPTS){
      const upd=await env.DB.prepare(
        "UPDATE notify_events SET sent=sent+?,status='done',next_retry_at=NULL WHERE event_key=? AND attempts=? AND status='sending'")
        .bind(result?.sent||0,stored,attempts).run();
      if(!(upd.meta?.changes))return{failed:false,superseded:true};
      return{failed:!!failed,exhausted:!!failed};
    }
    const retryAt=sqlTime(new Date(Date.now()+backoffMs(attempts)));
    const upd=await env.DB.prepare(
      "UPDATE notify_events SET sent=sent+?,status='failed',next_retry_at=? WHERE event_key=? AND attempts=? AND status='sending'")
      .bind(result?.sent||0,retryAt,stored,attempts).run();
    if(!(upd.meta?.changes))return{failed:false,superseded:true};
    return{failed:true,retryAt};
  }catch(e){return{failed:true};}
}
// Issue 136: urgent events expire fast instead of landing a day late.
function ttlForKey(key,audience){
  const k=String(key||"");
  if(/^save-file:/.test(k))return 43200;
  if(/^(slot-free|slot-countdown-1h|drop-reminder|ad-expiry-1h)(:|$)/.test(k))return 3600;
  if(/^(drop-live|premium-drop-digest|ad-live|slots-full|slot-countdown-24h|ad-expiry-24h)(:|$)/.test(k))return 7200;
  return audience==="owner"||String(audience).startsWith("phone:")?86400:7200;
}
async function runNotify(env,{key,audience,body,url,title,send}){
  try{
    if(!key){ // intentional one-off (admin broadcast uses a unique key too)
      const r=await send(ttlForKey(key,audience));
      return{...r,deduped:false};
    }
    const claim=await claimForSend(env,key,audience,title,body,url);
    if(!claim.claimed)return{sent:0,deduped:true};
    let result;
    try{result=await send(ttlForKey(key,audience),claim.stored);}
    catch(e){result={sent:0,subscriptions:0,configured:true,error:String(e).slice(0,120)};}
    const fin=await finishSend(env,claim.stored,claim.attempts,result,audience);
    return{...result,deduped:false,
      ...(fin.superseded?{superseded:true}:{}),...(fin.more?{more:true}:{}),...(fin.exhausted?{exhausted:true}:{}),
      ...(fin.failed?{failed:true,failedCount:result.failed||0,retryAt:fin.retryAt||null}:{})};
  }catch(e){return{sent:0,error:String(e).slice(0,120)};}
}
// Deduped broadcast. key=null means intentional one-off (admin broadcast).
export async function notifyBroadcast(env,{key,audience="all",body,url="/",title,ttlSeconds}={}){
  return runNotify(env,{key,audience,body,url,title,
    send:(ttl,eventKey)=>sendBroadcastPush(env,{audience,title:title||NOTIFY_TITLE,body,url,eventKey,
      tag:key||undefined,ttlSeconds:ttlSeconds??ttl})});
}
export async function notifyPhone(env,{key,phone,body,url="/profile",ttlSeconds}={}){
  return runNotify(env,{key,audience:"phone:"+phone,title:NOTIFY_TITLE,body,url,
    send:(ttl,eventKey)=>sendUserPushDetailed(env,phone,{title:NOTIFY_TITLE,body,url,eventKey,
      tag:key||undefined,ttlSeconds:ttlSeconds??ttl})});
}
export async function notifyOwner(env,{key,body,url="/owner",ttlSeconds}={}){
  return runNotify(env,{key,audience:"owner",title:NOTIFY_TITLE,body,url,
    send:(ttl,eventKey)=>sendOwnerPushDetailed(env,{title:NOTIFY_TITLE,body,url,eventKey,tag:key||undefined,ttlSeconds:ttlSeconds??ttl})});
}
// Issue 124: resend due failed events from their stored audience/body/url.
// Called by the 24/7 tick; each event is re-claimed atomically first.
export async function retryFailedEvents(env,limit=20){
  const out=[];
  if(!env.DB)return out;
  await ensureNotifyTables(env.DB);
  const now=sqlTime(new Date());
  const staleBefore=sqlTime(new Date(Date.now()-10*60e3));
  const {results}=await env.DB.prepare(
    // Round-2 117: empty-body events retry too (title-only announcements).
    `SELECT event_key,audience,title,body,url,created_at FROM notify_events
     WHERE attempts<?
       AND ((status='failed' AND (next_retry_at IS NULL OR next_retry_at<=?))
         OR (status='sending' AND (last_attempt_at IS NULL OR last_attempt_at<=?)))
     ORDER BY created_at ASC LIMIT ?`)
    .bind(MAX_ATTEMPTS,now,staleBefore,limit).all();
  // Public ad words wait while the section is hidden or closed, and every
  // public message waits while the site is paused.
  const pub=(results||[]).some(e=>!/^(owner|system|phone:)/.test(e.audience||"all"));
  const can=pub?await canAnnounce(env):{};
  for(const ev of results||[]){
    const aud=ev.audience||"all";
    if(aud==="system")continue;
    if(!/^(owner|phone:)/.test(aud)&&!/^admin-broadcast:/.test(ev.event_key)&&
       (/^(ad-live|slots-full|slot-)/.test(ev.event_key)?!can.sponsored:!can.site))continue;
    // Old news is not sent: "1 hour left" must not arrive hours later.
    const age=(Date.now()-new Date(String(ev.created_at).replace(" ","T")+"Z").getTime())/1000;
    const life=ttlForKey(ev.event_key,aud);
    if(age>life){
      await env.DB.prepare("UPDATE notify_events SET status='done',next_retry_at=NULL WHERE event_key=?").bind(ev.event_key).run();
      continue;
    }
    let r;
    if(aud==="owner")r=await notifyOwner(env,{key:ev.event_key,body:ev.body||"",url:ev.url||"/owner"});
    else if(aud.startsWith("phone:"))
      r=await notifyPhone(env,{key:ev.event_key,phone:aud.slice(6),body:ev.body||"",url:ev.url||"/profile"});
    else r=await notifyBroadcast(env,{key:ev.event_key,ttlSeconds:Math.max(60,Math.round(life-age)),audience:aud,body:ev.body||"",url:ev.url||"/",title:ev.title||undefined});
    if(!r.deduped)out.push({event:"retry:"+ev.event_key.slice(0,60),...r});
  }
  return out;
}
// One rule for every public message: no ad words while the Sponsored section
// is hidden or closed, nothing public while the site is paused. Settings that
// can not be read count as "wait".
export async function canAnnounce(env){
  try{
    const [s,cfg]=await Promise.all([getSettings(env.DB),sponsoredSettings(env.DB)]);
    const site=!s.maintenance,ads=(await autoMessages(env.DB,s)).ads.on; // the owner can switch the ad news off
    return {site,sponsored:site&&ads&&s.sponsoredOpen!==false&&cfg.sectionVisible!==false};
  }catch(e){return {site:false,sponsored:false};}
}
// Old records go away: ticks after 7 days, everything finished after 90.
export async function cleanNotifyRecords(env){
  await ensureNotifyTables(env.DB);
  await env.DB.prepare("DELETE FROM notify_events WHERE (event_key LIKE 'tick:%' AND created_at<datetime('now','-7 days')) OR (status='done' AND created_at<datetime('now','-90 days'))").run();
  await env.DB.prepare("DELETE FROM notify_deliveries WHERE at<datetime('now','-3 days')").run().catch(()=>{});
}
// ---- Sponsored slot events (shared by admin actions + expiry sweep) ----
export async function notifyNewAdLive(env,ad,{liveCount,maxSlots}={}){
  const out={};
  if(!(await canAnnounce(env)).sponsored)return {skipped:"hidden"};
  out.newAd=await notifyBroadcast(env,{key:`ad-live:${ad.id}:${ad.ends_at||""}`,audience:"all",
    body:`New Sponsored ⭐ just posted 🔥\n“${ad.business}” is at the very top — open the app and check it out!`,url:"/#sponsored"});
  if(maxSlots&&liveCount>=maxSlots)
    out.full=await notifyBroadcast(env,{key:`slots-full:${ad.id}:${ad.ends_at||""}`,audience:"all",
      body:`Sponsored ⭐ Slots Full ⛔\nTop ${maxSlots} taken for a week — check back next week. We will notify you the moment a slot opens.`,url:"/#sponsored"});
  return out;
}
export async function notifySlotFree(env,{key,slotsLeft,maxSlots}={}){
  if(!(slotsLeft>0))return {sent:0,skipped:true};
  if(!(await canAnnounce(env)).sponsored)return {sent:0,skipped:true};
  return notifyBroadcast(env,{key,audience:"all",
    body:`Sponsored ⭐ slot is FREE 🔥\n${slotsLeft}/${maxSlots} left hurry — verified members, secure your slot for a week before it is taken!`,url:"/#sponsored"});
}
