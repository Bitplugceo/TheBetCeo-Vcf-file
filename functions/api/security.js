// Shared brute-force protection: admin password + activation keys.
// 2 wrong trials -> 24h ban for that IP and device. Diana lifts via
// secure email/push unlock link, or Security section in admin (other device).
import {sendOwnerPush} from "./send-push.js";
const enc=new TextEncoder();
export const sha256=async s=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(String(s))))].map(x=>x.toString(16).padStart(2,"0")).join("");
const OWNER_EMAIL="ridwantunde636@gmail.com";
const fmt=d=>d.toISOString().slice(0,19).replace("T"," ");
const parse=s=>s?new Date(String(s).replace(" ","T")+"Z"):null;

export async function ensureSecurity(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS security_attempts (kind TEXT NOT NULL, key_hash TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0, locked_until TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(kind,key_hash))").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS security_events (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, detail TEXT, phone TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS security_unlocks (token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, keys TEXT NOT NULL, expires_at TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0)").run();
}
async function keysFor(request,deviceId){
  const ip=request.headers.get("cf-connecting-ip")||request.headers.get("x-forwarded-for")||"unknown";
  const keys=[await sha256("ip:"+ip)];
  const dev=String(deviceId||"").slice(0,128);
  if(dev)keys.push(await sha256("dev:"+dev));
  return keys;
}
export async function securityStatus(env,request,kind,deviceId){
  await ensureSecurity(env.DB);
  const keys=await keysFor(request,deviceId);
  for(const k of keys){
    const r=await env.DB.prepare("SELECT fails,locked_until,updated_at FROM security_attempts WHERE kind=? AND key_hash=?").bind(kind,k).first();
    if(r?.locked_until&&parse(r.locked_until)>new Date())
      return {locked:true,until:r.locked_until,keys};
  }
  return {locked:false,keys};
}
async function alertOwner(env,kind,detail,unlockUrl){
  const title="🚨 TheBetCeo security alert";
  const body=(kind==="admin"?"Someone is guessing your ADMIN password.":"Someone is guessing an ACTIVATION key.")
    +" They are banned for 24 hours."+(unlockUrl?" Tap to lift the ban if it was you.":"");
  let email="not-configured",push=0;
  if(env.RESEND_API_KEY){
    try{
      const r=await fetch("https://api.resend.com/emails",{method:"POST",
        headers:{authorization:"Bearer "+env.RESEND_API_KEY,"content-type":"application/json"},
        body:JSON.stringify({from:env.ALERT_FROM_EMAIL||"TheBetCeo <onboarding@resend.dev>",
          to:[OWNER_EMAIL],subject:title,
          text:body+"\n\n"+(detail||"")+(unlockUrl?"\n\nLift this ban immediately (link works once, 24h):\n"+unlockUrl:"")})});
      email=r.ok?"sent":"failed:"+r.status;
    }catch(e){email="failed";}
  }
  try{push=await sendOwnerPush(env,{title,body,url:unlockUrl||"/admin"});}catch(e){}
  return {email,push};
}
// Record a wrong trial. Returns {locked, triesLeft, until}
export async function recordFail(env,request,kind,deviceId,phone){
  await ensureSecurity(env.DB);
  const keys=await keysFor(request,deviceId);
  let maxFails=0,until=null;
  for(const k of keys){
    const r=await env.DB.prepare("SELECT fails,locked_until,updated_at FROM security_attempts WHERE kind=? AND key_hash=?").bind(kind,k).first();
    if(r?.locked_until&&parse(r.locked_until)>new Date()){until=r.locked_until;maxFails=2;continue;}
    // trials decay after 24h so one typo today + one next month is not a ban
    const stale=r&&r.updated_at&&parse(r.updated_at)<new Date(Date.now()-24*3600000);
    const fails=(stale?0:(r?.fails||0))+1;maxFails=Math.max(maxFails,fails);
    const lock=fails>=2?fmt(new Date(Date.now()+24*3600000)):null;
    if(lock)until=lock;
    await env.DB.prepare("INSERT INTO security_attempts (kind,key_hash,fails,locked_until,updated_at) VALUES (?,?,?,?,datetime('now')) ON CONFLICT(kind,key_hash) DO UPDATE SET fails=excluded.fails,locked_until=excluded.locked_until,updated_at=datetime('now')")
      .bind(kind,k,fails,lock).run();
  }
  const locked=maxFails>=2;
  await env.DB.prepare("INSERT INTO security_events (kind,detail,phone) VALUES (?,?,?)")
    .bind(kind,(locked?"BANNED 24h after 2 wrong trials":"wrong trial "+maxFails+" of 2"),phone||null).run();
  if(locked){
    // one-time unlock link for Diana only (email + her push)
    const token=[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,"0")).join("");
    await env.DB.prepare("INSERT INTO security_unlocks (token_hash,kind,keys,expires_at) VALUES (?,?,?,?)")
      .bind(await sha256(token),kind,JSON.stringify(keys),fmt(new Date(Date.now()+24*3600000))).run();
    const unlockUrl="https://thebetceo-vcf-file.pages.dev/admin?unlock="+token;
    const a=await alertOwner(env,kind,"Time (UTC): "+new Date().toISOString(),unlockUrl);
    await env.DB.prepare("INSERT INTO security_events (kind,detail,phone) VALUES (?,?,?)")
      .bind(kind,"alert email:"+a.email+" push:"+a.push,phone||null).run();
  }
  return {locked,triesLeft:Math.max(0,2-maxFails),until};
}
export async function clearFails(env,request,kind,deviceId){
  await ensureSecurity(env.DB);
  for(const k of await keysFor(request,deviceId))
    await env.DB.prepare("DELETE FROM security_attempts WHERE kind=? AND key_hash=?").bind(kind,k).run();
}
export async function useUnlockToken(env,token){
  await ensureSecurity(env.DB);
  const row=await env.DB.prepare("SELECT kind,keys,expires_at,used FROM security_unlocks WHERE token_hash=?").bind(await sha256(String(token||""))).first();
  if(!row||row.used||parse(row.expires_at)<=new Date())return {ok:false};
  for(const k of JSON.parse(row.keys))
    await env.DB.prepare("DELETE FROM security_attempts WHERE kind=? AND key_hash=?").bind(row.kind,k).run();
  await env.DB.prepare("UPDATE security_unlocks SET used=1 WHERE token_hash=?").bind(await sha256(String(token))).run();
  await env.DB.prepare("INSERT INTO security_events (kind,detail) VALUES (?,?)").bind(row.kind,"ban lifted by Diana via secure link").run();
  return {ok:true,kind:row.kind};
}
export async function securityOverview(db){
  await ensureSecurity(db);
  const bans=(await db.prepare("SELECT kind,key_hash,locked_until FROM security_attempts WHERE locked_until IS NOT NULL AND locked_until>datetime('now') ORDER BY locked_until DESC").all()).results;
  const events=(await db.prepare("SELECT kind,detail,phone,created_at FROM security_events ORDER BY id DESC LIMIT 30").all()).results;
  return {bans,events};
}
export async function liftBan(db,kind,keyHash){
  await ensureSecurity(db);
  await db.prepare("DELETE FROM security_attempts WHERE kind=? AND key_hash=?").bind(kind,keyHash).run();
  await db.prepare("INSERT INTO security_events (kind,detail) VALUES (?,?)").bind(kind,"ban lifted by Diana in admin Security").run();
}

// Simple per-IP rate limit for public writes (registration, premium requests).
export async function rateLimited(env,request,kind,limit,windowSec){
  await ensureSecurity(env.DB);
  const ip=request.headers.get("cf-connecting-ip")||request.headers.get("x-forwarded-for")||"unknown";
  const key=await sha256("ip:"+ip);
  const r=await env.DB.prepare("SELECT fails,updated_at FROM security_attempts WHERE kind=? AND key_hash=?").bind(kind,key).first();
  const fresh=r&&r.updated_at&&parse(r.updated_at)>new Date(Date.now()-windowSec*1000);
  const n=fresh?(r.fails||0)+1:1;
  await env.DB.prepare("INSERT INTO security_attempts (kind,key_hash,fails,locked_until,updated_at) VALUES (?,?,?,NULL,datetime('now')) ON CONFLICT(kind,key_hash) DO UPDATE SET fails=excluded.fails,updated_at=datetime('now')").bind(kind,key,n).run();
  return n>limit;
}
