// Notification engine core: every push event is claimed ONCE in D1
// (notify_events.event_key PRIMARY KEY) before sending, so retries,
// double-taps, cron + traffic ticks racing, and re-approvals can never
// double-notify. Audiences: all / premium / owner / one phone.
import {sendBroadcastPush,sendUserPush,sendOwnerPush} from "./send-push.js";
export const NOTIFY_TITLE="TheBetCeo 📲";
export async function ensureNotifyTables(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS notify_events (
    event_key TEXT PRIMARY KEY, audience TEXT NOT NULL, title TEXT, body TEXT,
    url TEXT, sent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
}
// Claim an event key; true only for the first caller, forever.
export async function claimEvent(env,key,audience,body,url){
  if(!env.DB||!key)return false;
  await ensureNotifyTables(env.DB);
  const r=await env.DB.prepare(
    "INSERT OR IGNORE INTO notify_events (event_key,audience,title,body,url) VALUES (?,?,?,?,?)")
    .bind(String(key).slice(0,200),audience,NOTIFY_TITLE,String(body||"").slice(0,300),url||"/").run();
  return !!(r.meta&&r.meta.changes>0);
}
async function recordSent(env,key,sent){
  try{await env.DB.prepare("UPDATE notify_events SET sent=? WHERE event_key=?").bind(sent||0,key).run();}catch(e){}
}
// Deduped broadcast. key=null means intentional one-off (admin broadcast).
export async function notifyBroadcast(env,{key,audience="all",body,url="/",title}={}){
  try{
    if(key&&!(await claimEvent(env,key,audience,body,url)))return {sent:0,deduped:true};
    const r=await sendBroadcastPush(env,{audience,title:title||NOTIFY_TITLE,body,url,tag:key||undefined});
    if(key)await recordSent(env,key,r.sent);
    return {...r,deduped:false};
  }catch(e){return {sent:0,error:String(e).slice(0,120)};}
}
export async function notifyPhone(env,{key,phone,body,url="/profile"}={}){
  try{
    if(key&&!(await claimEvent(env,key,"phone:"+phone,body,url)))return {sent:0,deduped:true};
    const sent=await sendUserPush(env,phone,{title:NOTIFY_TITLE,body,url,tag:key||undefined});
    if(key)await recordSent(env,key,sent);
    return {sent,deduped:false};
  }catch(e){return {sent:0,error:String(e).slice(0,120)};}
}
export async function notifyOwner(env,{key,body,url="/owner"}={}){
  try{
    if(key&&!(await claimEvent(env,key,"owner",body,url)))return {sent:0,deduped:true};
    const sent=await sendOwnerPush(env,{title:NOTIFY_TITLE,body,url});
    if(key)await recordSent(env,key,sent);
    return {sent,deduped:false};
  }catch(e){return {sent:0,error:String(e).slice(0,120)};}
}
// ---- Sponsored slot events (shared by admin actions + expiry sweep) ----
export async function notifyNewAdLive(env,ad,{liveCount,maxSlots}={}){
  const out={};
  out.newAd=await notifyBroadcast(env,{key:`ad-live:${ad.id}:${ad.ends_at||""}`,audience:"all",
    body:`New Sponsored ⭐ just posted 🔥\n“${ad.business}” is at the very top — open the app and check it out!`,url:"/#sponsored"});
  if(maxSlots&&liveCount>=maxSlots)
    out.full=await notifyBroadcast(env,{key:`slots-full:${ad.id}:${ad.ends_at||""}`,audience:"all",
      body:`Sponsored ⭐ Slots Full ⛔\nTop ${maxSlots} taken for a week — check back next week. We will notify you the moment a slot opens.`,url:"/#sponsored"});
  return out;
}
export async function notifySlotFree(env,{key,slotsLeft,maxSlots}={}){
  if(!(slotsLeft>0))return {sent:0,skipped:true};
  return notifyBroadcast(env,{key,audience:"all",
    body:`Sponsored ⭐ slot is FREE 🔥\n${slotsLeft}/${maxSlots} left hurry — verified members, secure your slot for a week before it is taken!`,url:"/#sponsored"});
}
