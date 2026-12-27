// Shared brute-force protection: admin password + security proofs.
// 3 wrong trials (owner 2026-12-27, was 2) -> 24h ban for that device (and IP when no device id).
// Diana lifts via secure email/push unlock link, or Security section in
// admin (other device).
// Audit fixes: counters are single atomic SQL upserts (no read-then-write
// race); rate-limit windows are FIXED from window_started_at (blocked
// attempts never refresh the window); an expired ban resets before the
// next attempt so the owner always gets fresh trials; a shared/carrier
// IP alone does not lock out a different, clean device (IP escalates to a
// hard lock only after many failures across devices); owner alert fires
// once per ban transition, never per attempt while banned.
import {sendOwnerPush} from "./send-push.js";
import {getSettings} from "./settings.js";
import {ensureOnce,ensureCodes} from "./ensure-cache.js";
const enc=new TextEncoder();
export const sha256=async s=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(String(s))))].map(x=>x.toString(16).padStart(2,"0")).join("");
const OWNER_EMAIL="ridwantunde636@gmail.com";
const fmt=d=>d.toISOString().slice(0,19).replace("T"," ");
const parse=s=>s?new Date(String(s).replace(" ","T")+"Z"):null;
export const TRIALS=3; // LOCKED (owner 2026-12-27)
const IP_HARD_FAILS=10; // shared-IP hard lock threshold when a device id is present
// Round-2 Issue 97: global admin-guessing budget. Per-device (3/24h) and
// per-IP (10/24h) limits alone allow 10N guesses/day across N IPs against
// a short PIN, so ALL admin failures also count into one global hourly
// window; at the cap, admin login cools down until the window ends
// (Diana's unlock link / Security lift clears it). Alerts are capped at
// one per kind per hour so a distributed attack cannot flood her.
const GLOBAL_ADMIN_FAILS=20, GLOBAL_WINDOW_SEC=3600, ALERT_GAP_SEC=3600;
const globalKeyHash=()=>sha256("global:admin");
// Round-2 Issue 95: only cf-connecting-ip (set by Cloudflare, not the
// client) identifies a client. x-forwarded-for is client-spoofable, so
// without the Cloudflare header everyone shares one "unknown" bucket
// instead of minting a fresh bucket per rotated header. Exported so
// sibling endpoints (contacts download dedupe, send-push) can share it.
export function clientIp(request){
  return request.headers.get("cf-connecting-ip")||"unknown";
}

// Signed admin-session fallback (Diana, 2026-12-27: correct PIN showed
// "server error" when a D1 write in the login chain failed). Login
// normally stores a random session row in D1; only if that insert
// fails does it issue this token instead: a SHA-256 of the server-only
// ADMIN_KEY/ADMIN_CODE secret + a 6-hour bucket, so it is 64 hex chars
// like a normal session token, cannot be forged without the secret,
// and dies on its own (current + previous two buckets = 12-18h, the
// same lifetime as a stored session). Changing the PIN secret kills
// every fallback token at once.
const ADMIN_SESSION_BUCKET_MS=6*3600000;
// The PIN is only 6 digits, so a session made from the PIN alone could be
// guessed by trying a million tokens. It needs the long server secret too;
// without that secret there is no fallback session at all.
const adminSecret=env=>{const pin=String(env?.ADMIN_KEY||env?.ADMIN_CODE||"").trim().toUpperCase();
  return pin&&env?.SEND_SECRET?pin+":"+String(env.SEND_SECRET):"";};
export async function signedAdminSessionToken(env,now=Date.now()){
  const secret=adminSecret(env);if(!secret)return "";
  return sha256("tbc-admin-session:"+secret+":"+Math.floor(now/ADMIN_SESSION_BUCKET_MS));
}
export async function isSignedAdminSessionToken(env,token,now=Date.now()){
  const t=String(token||"").trim();
  if(!/^[0-9a-f]{64}$/.test(t)||!adminSecret(env))return false;
  for(let back=0;back<=2;back++)
    if(t===await signedAdminSessionToken(env,now-back*ADMIN_SESSION_BUCKET_MS))return true;
  return false;
}

// Round-2 Issue 100: schema DDL runs once per DB object (per isolate in
// production; keyed by the binding so a different DB still gets its
// schema), not on every request. The one-time pass also prunes rows
// older than 90 days so attempts/events/unlocks cannot grow forever;
// live bans and unexpired unlock links are never pruned.
const securityEnsured=new WeakMap();
export function ensureSecurity(db){
  return ensureOnce(securityEnsured,db,ensureSecurityOnce);
}
async function ensureSecurityOnce(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS security_attempts (kind TEXT NOT NULL, key_hash TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0, locked_until TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(kind,key_hash))").run();
  // Additive columns only (safe on the live DB, no migration needed).
  try{await db.prepare("ALTER TABLE security_attempts ADD COLUMN window_started_at TEXT").run();}catch(e){}
  try{await db.prepare("ALTER TABLE security_attempts ADD COLUMN alerted INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  await db.prepare("CREATE TABLE IF NOT EXISTS security_events (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, detail TEXT, phone TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS security_unlocks (token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, keys TEXT NOT NULL, expires_at TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS security_alert_claims (kind TEXT PRIMARY KEY, last_alert_at TEXT NOT NULL)").run();
  const cutoff=fmt(new Date(Date.now()-90*86400000));
  await db.prepare("DELETE FROM security_events WHERE created_at<?").bind(cutoff).run().catch(()=>{});
  await db.prepare("DELETE FROM security_unlocks WHERE expires_at<?").bind(cutoff).run().catch(()=>{});
  await db.prepare("DELETE FROM security_attempts WHERE updated_at<? AND (locked_until IS NULL OR locked_until<?)")
    .bind(cutoff,fmt(new Date())).run().catch(()=>{});
}
async function keysFor(request,deviceId){
  const keys=[{hash:await sha256("ip:"+clientIp(request)),type:"ip"}];
  const dev=String(deviceId||"").slice(0,128);
  if(dev)keys.push({hash:await sha256("dev:"+dev),type:"device"});
  return keys;
}
export async function securityStatus(env,request,kind,deviceId,trusted){
  await ensureSecurity(env.DB);
  const keys=await keysFor(request,deviceId);
  if(kind==="admin"&&!trusted){
    // Global cooldown (Issue 97): checked before device/IP so a fresh
    // device/IP cannot keep guessing once the hourly budget is spent.
    const gk=await globalKeyHash();
    const g=await env.DB.prepare("SELECT fails,locked_until FROM security_attempts WHERE kind='admin' AND key_hash=?")
      .bind(gk).first();
    if(g?.locked_until){
      if(parse(g.locked_until)>new Date())
        return {locked:true,global:true,until:g.locked_until,keys:keys.map(x=>x.hash),lockedBy:"global"};
      await env.DB.prepare("DELETE FROM security_attempts WHERE kind='admin' AND key_hash=? AND locked_until<=?")
        .bind(gk,fmt(new Date())).run();
    }
  }
  const hasDevice=keys.length>1;
  const now=new Date();
  for(const k of keys){
    if(trusted&&hasDevice&&k.type==="ip")continue;
    const r=await env.DB.prepare("SELECT fails,locked_until,updated_at FROM security_attempts WHERE kind=? AND key_hash=?").bind(kind,k.hash).first();
    if(!r?.locked_until)continue;
    if(parse(r.locked_until)<=now){
      // Ban expired: reset the counter so the next attempts are 3 FRESH
      // trials, not one trial that instantly re-bans (Issue 97).
      await env.DB.prepare("DELETE FROM security_attempts WHERE kind=? AND key_hash=? AND locked_until<=?")
        .bind(kind,k.hash,fmt(now)).run();
      continue;
    }
    // Shared IP (carrier NAT): an IP-only ban must not lock Diana out on
    // her own clean device; it hard-locks only after IP_HARD_FAILS
    // failures, or when no device id is supplied at all (Issue 98).
    if(k.type==="ip"&&hasDevice&&(r.fails||0)<IP_HARD_FAILS)continue;
    return {locked:true,until:r.locked_until,keys:keys.map(x=>x.hash),lockedBy:k.type};
  }
  return {locked:false,keys:keys.map(x=>x.hash)};
}
async function alertOwner(env,kind,detail,unlockUrl){
  const title="🚨 TheBetCeo security alert";
  const body="🚨 Security alert\n"+(kind==="admin"?"Someone is guessing your ADMIN password.":"Someone is guessing a security proof.")
    +" They are banned for 24 hours."+(unlockUrl?" Tap to lift every Admin ban if it was you.":"");
  let email="not-configured",push=0;
  if(env.RESEND_API_KEY){
    try{
      const r=await fetch("https://api.resend.com/emails",{method:"POST",
        headers:{authorization:"Bearer "+env.RESEND_API_KEY,"content-type":"application/json"},
        body:JSON.stringify({from:env.ALERT_FROM_EMAIL||"TheBetCeo <onboarding@resend.dev>",
          to:[OWNER_EMAIL],subject:title,
          text:body+"\n\n"+(detail||"")+(unlockUrl?"\n\nLift every Admin ban now (link works once, 24h):\n"+unlockUrl:"")}),
        // Round-2 Issue 101: a hanging Resend must not hang the
        // wrong-PIN reply that awaits this alert.
        signal:AbortSignal.timeout(5000)});
      email=r.ok?"sent":"failed:"+r.status;
    }catch(e){email="failed";}
  }
  try{push=await sendOwnerPush(env,{body,url:unlockUrl||"/admin"});}catch(e){} // body-only push
  return {email,push};
}
// Record a wrong trial. One atomic upsert per key: concurrent guesses
// cannot all read fails=0 and write fails=1 (Issue 85). Returns
// {locked, triesLeft, until}. Alert + unlock link fire once, claimed
// atomically via the alerted flag, only on the ban transition (Issue 79).
export async function recordFail(env,request,kind,deviceId,phone,trusted){
  await ensureSecurity(env.DB);
  const keys=await keysFor(request,deviceId);
  const hasDevice=keys.length>1;
  const now=new Date(),nowS=fmt(now);
  const lockS=fmt(new Date(now.getTime()+24*3600000));
  const staleS=fmt(new Date(now.getTime()-24*3600000));
  let locked=false,triesLeft=TRIALS,until=null,newBan=false,ipLock=null;
  for(const k of keys){
    const thr=k.type==="device"||!hasDevice?TRIALS:IP_HARD_FAILS;
    // fails expression: expired ban or >24h-old trial resets to 1;
    // otherwise increments (even while banned, so a shared IP can still
    // escalate to the hard lock across rotated device ids).
    const nf=`CASE WHEN locked_until IS NOT NULL AND locked_until<=? THEN 1
                   WHEN locked_until IS NULL AND updated_at<? THEN 1
                   ELSE fails+1 END`;
    const row=await env.DB.prepare(
      `INSERT INTO security_attempts (kind,key_hash,fails,locked_until,updated_at,window_started_at,alerted)
       VALUES (?,?,1,CASE WHEN 1>=? THEN ? END,?,?,0)
       ON CONFLICT(kind,key_hash) DO UPDATE SET
         fails=${nf},
         locked_until=CASE WHEN locked_until IS NOT NULL AND locked_until>? THEN locked_until
                           WHEN (${nf})>=? THEN ?
                           ELSE NULL END,
         alerted=CASE WHEN locked_until IS NOT NULL AND locked_until>? THEN alerted ELSE 0 END,
         window_started_at=CASE WHEN locked_until IS NOT NULL AND locked_until<=? THEN ?
                                WHEN locked_until IS NULL AND updated_at<? THEN ?
                                ELSE COALESCE(window_started_at,updated_at) END,
         updated_at=?
       RETURNING fails,locked_until,alerted`)
      .bind(kind,k.hash,thr,lockS,nowS,nowS,
            nowS,staleS,               // fails=
            nowS,nowS,staleS,thr,lockS,// locked_until= (a running lock keeps its end)
            nowS,                      // alerted=
            nowS,nowS,staleS,nowS,     // window_started_at=
            nowS)                      // updated_at=
      .first();
    const fails=row?.fails||0;
    const isLocked=fails>=thr&&row?.locked_until&&parse(row.locked_until)>now;
    if(k.type==="device"||!hasDevice)triesLeft=Math.max(0,TRIALS-fails);
    if(isLocked){
      if(!(trusted&&hasDevice&&k.type==="ip")){locked=true;until=row.locked_until;}
      // Claim the one-time alert atomically; only the winner alerts.
      // IP hard-lock escalation does not alert again (the device ban
      // already did) — parallel guesses must not double-alert Diana.
      if(k.type==="ip"&&hasDevice){ipLock=k.hash;continue;}
      const claim=await env.DB.prepare(
        "UPDATE security_attempts SET alerted=1 WHERE kind=? AND key_hash=? AND alerted=0 AND locked_until>? RETURNING key_hash")
        .bind(kind,k.hash,nowS).first();
      if(claim)newBan=true;
    }
  }
  // Somebody who changes phones all the time locks only the connection:
  // the owner hears about that too, once.
  if(ipLock&&!newBan&&triesLeft>0){
    const claim=await env.DB.prepare(
      "UPDATE security_attempts SET alerted=1 WHERE kind=? AND key_hash=? AND alerted=0 AND locked_until>? RETURNING key_hash")
      .bind(kind,ipLock,nowS).first();
    if(claim)newBan=true;
  }
  // Global admin budget (Issue 97): one atomic fixed-window counter for
  // every admin failure, whatever device/IP it came from. At the cap the
  // global row locks until the window ends; securityStatus then refuses
  // every admin login (correct PIN included) until Diana lifts it with
  // her unlock link / Security section, or the window expires.
  let globalFails=0,globalLocked=false,globalUntil=null;
  if(kind==="admin"){
    const gk=await globalKeyHash();
    const windowCutoff=fmt(new Date(now.getTime()-GLOBAL_WINDOW_SEC*1000));
    const grow=await env.DB.prepare(
      `INSERT INTO security_attempts (kind,key_hash,fails,locked_until,updated_at,window_started_at,alerted)
       VALUES ('admin',?,1,NULL,?,?,0)
       ON CONFLICT(kind,key_hash) DO UPDATE SET
         fails=CASE WHEN COALESCE(window_started_at,updated_at)<=? THEN 1 ELSE fails+1 END,
         window_started_at=CASE WHEN COALESCE(window_started_at,updated_at)<=? THEN ?
                                ELSE COALESCE(window_started_at,updated_at) END,
         locked_until=CASE WHEN COALESCE(window_started_at,updated_at)<=? THEN NULL ELSE locked_until END,
         alerted=CASE WHEN COALESCE(window_started_at,updated_at)<=? THEN 0 ELSE alerted END,
         updated_at=?
       RETURNING fails,window_started_at,locked_until`)
      .bind(gk,nowS,nowS,windowCutoff,windowCutoff,nowS,windowCutoff,windowCutoff,nowS).first();
    globalFails=grow?.fails||0;
    if(globalFails>=GLOBAL_ADMIN_FAILS){
      const wStart=parse(grow.window_started_at)||now;
      globalUntil=fmt(new Date(wStart.getTime()+GLOBAL_WINDOW_SEC*1000));
      if(parse(globalUntil)<=now)globalUntil=fmt(new Date(now.getTime()+GLOBAL_WINDOW_SEC*1000));
      await env.DB.prepare("UPDATE security_attempts SET locked_until=? WHERE kind='admin' AND key_hash=?")
        .bind(globalUntil,gk).run();
      globalLocked=true;if(!trusted){locked=true;until=globalUntil;}
      // The global lock is the escalation Diana must hear about even if
      // a device-ban alert already went out this hour (claimed once via
      // the row's alerted flag, reset with each new window).
      const claim=await env.DB.prepare(
        "UPDATE security_attempts SET alerted=1 WHERE kind='admin' AND key_hash=? AND alerted=0 RETURNING key_hash")
        .bind(gk).first();
      if(claim)newBan=true;
    }
  }
  await env.DB.prepare("INSERT INTO security_events (kind,detail,phone) VALUES (?,?,?)")
    .bind(kind,(locked?"BANNED 24h after wrong trials":"wrong trial, "+triesLeft+" left")
      +(kind==="admin"?" (global fails this hour: "+globalFails+")":""),phone||null).run();
  if(newBan){
    // Alert cap (Issue 97): at most one alert per kind per hour, claimed
    // atomically. A global-lock escalation always alerts (it is the
    // summary that matters and carries the lift link for the cooldown).
    let mayAlert=globalLocked;
    if(!mayAlert){
      const gapCutoff=fmt(new Date(now.getTime()-ALERT_GAP_SEC*1000));
      const claim=await env.DB.prepare(
        `INSERT INTO security_alert_claims (kind,last_alert_at) VALUES (?,?)
         ON CONFLICT(kind) DO UPDATE SET last_alert_at=excluded.last_alert_at
           WHERE security_alert_claims.last_alert_at<=?
         RETURNING kind`).bind(kind,nowS,gapCutoff).first();
      mayAlert=!!claim;
    }else{
      await env.DB.prepare(
        `INSERT INTO security_alert_claims (kind,last_alert_at) VALUES (?,?)
         ON CONFLICT(kind) DO UPDATE SET last_alert_at=excluded.last_alert_at`)
        .bind(kind,nowS).run().catch(()=>{});
    }
    if(!mayAlert){
      await env.DB.prepare("INSERT INTO security_events (kind,detail,phone) VALUES (?,?,?)")
        .bind(kind,"alert suppressed (one per hour cap)",phone||null).run();
    }else{
      // one-time unlock link for Diana only (email + her push). For admin
      // it also clears the global counter, so one tap fully reopens her.
      const token=[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,"0")).join("");
      const unlockKeys=keys.map(x=>x.hash);
      if(kind==="admin")unlockKeys.push(await globalKeyHash());
      await env.DB.prepare("INSERT INTO security_unlocks (token_hash,kind,keys,expires_at) VALUES (?,?,?,?)")
        .bind(await sha256(token),kind,JSON.stringify(unlockKeys),lockS).run();
      const unlockUrl="https://thebetceo-vcf-file.pages.dev/admin?unlock="+token;
      const a=await alertOwner(env,kind,"Time (UTC): "+new Date().toISOString()
        +(kind==="admin"?"\nAdmin wrong trials this hour (all devices/IPs): "+globalFails
          +(globalLocked?"\nAdmin login is cooling down globally until "+globalUntil+" UTC.":""):""),unlockUrl);
      await env.DB.prepare("INSERT INTO security_events (kind,detail,phone) VALUES (?,?,?)")
        .bind(kind,"alert email:"+a.email+" push:"+a.push,phone||null).run();
    }
  }
  return {locked,triesLeft:locked?0:triesLeft,until,globalFails,globalLocked:globalLocked&&!trusted};
}
export async function clearFails(env,request,kind,deviceId){
  await ensureSecurity(env.DB);
  const keys=await keysFor(request,deviceId);
  // Issue 97: Diana's success clears HER device trials only. Clearing
  // the shared IP counter (or the global admin counter) would hand a
  // guesser on the same carrier IP a fresh budget every time she logs
  // in; those counters decay by their own windows instead. With no
  // device id the IP row is her only identity, so that one clears.
  const own=keys.length>1?keys.filter(k=>k.type==="device"):keys;
  for(const k of own)
    await env.DB.prepare("DELETE FROM security_attempts WHERE kind=? AND key_hash=?").bind(kind,k.hash).run();
}
export async function useUnlockToken(env,token,expectedKind){
  await ensureSecurity(env.DB);
  // Atomic single-use claim FIRST: one UPDATE flips used 0->1 only while
  // unexpired, so two parallel uses of the same link cannot both lift
  // the ban — exactly one wins the RETURNING row, the rest get ok:false.
  // Issue 96: when the endpoint expects a kind (admin), a token for a
  // different ban (activation) is refused WITHOUT being consumed, so
  // Diana is never told "you can log in now" while admin stays locked.
  const row=expectedKind
    ?await env.DB.prepare(
      "UPDATE security_unlocks SET used=1 WHERE token_hash=? AND kind=? AND used=0 AND expires_at>? RETURNING kind,keys")
      .bind(await sha256(String(token||"")),expectedKind,fmt(new Date())).first()
    :await env.DB.prepare(
      "UPDATE security_unlocks SET used=1 WHERE token_hash=? AND used=0 AND expires_at>? RETURNING kind,keys")
      .bind(await sha256(String(token||"")),fmt(new Date())).first();
  if(!row)return {ok:false};
  let keys=[];try{keys=JSON.parse(row.keys)||[];}catch(e){}
  for(const k of keys)
    await env.DB.prepare("DELETE FROM security_attempts WHERE kind=? AND key_hash=?").bind(row.kind,k).run();
  if(row.kind==="admin"){
    // LOCKED (owner 2026-12-27): one link lifts EVERY admin ban that is
    // running now. Alerts are capped at one per hour, so a second banned
    // device gets no link of its own; the link the owner holds must open it.
    await env.DB.prepare("DELETE FROM security_attempts WHERE kind='admin' AND locked_until IS NOT NULL").run();
    // The link is now spent, so the next ban must send a new one at once
    // instead of waiting for the rest of the hour.
    await env.DB.prepare("DELETE FROM security_alert_claims WHERE kind='admin'").run();
  }
  await env.DB.prepare("INSERT INTO security_events (kind,detail) VALUES (?,?)").bind(row.kind,row.kind==="admin"?"all admin bans lifted by Diana via secure link":"ban lifted by Diana via secure link").run();
  return {ok:true,kind:row.kind};
}
export async function securityOverview(db){
  try{await ensureSecurity(db);}catch(e){console.error("securityOverview ensure failed (continuing)",e);}
  const gk=await globalKeyHash();
  const bans=(await db.prepare("SELECT kind,key_hash,locked_until FROM security_attempts WHERE locked_until IS NOT NULL AND locked_until>datetime('now') ORDER BY locked_until DESC").all()).results
    .map(b=>({...b,scope:b.kind==="admin"&&b.key_hash===gk?"global":"device/ip"}));
  const events=(await db.prepare("SELECT kind,detail,phone,created_at FROM security_events ORDER BY id DESC LIMIT 30").all()).results;
  return {bans,events};
}
export async function liftBan(db,kind,keyHash){
  await ensureSecurity(db);
  const r=await db.prepare("DELETE FROM security_attempts WHERE kind=? AND key_hash=?").bind(kind,keyHash).run();
  const applied=!!(r.meta&&r.meta.changes>0);
  // Only log a lift that actually happened (Issue 79).
  if(applied)
    await db.prepare("INSERT INTO security_events (kind,detail) VALUES (?,?)").bind(kind,"ban lifted by Diana in admin Security").run();
  return applied;
}

// Simple per-IP rate limit for public writes (registration, premium
// requests). FIXED window from window_started_at: attempts inside the
// window (allowed or blocked) never move the window start, so the limit
// always expires windowSec after the FIRST attempt (Issue 84). One
// atomic upsert, so parallel requests cannot slip past (Issue 85).
export async function rateLimited(env,request,kind,limit,windowSec){
  await ensureSecurity(env.DB);
  const key=await sha256("ip:"+clientIp(request));
  const now=new Date(),nowS=fmt(now);
  const windowStartS=fmt(new Date(now.getTime()-windowSec*1000));
  const row=await env.DB.prepare(
    `INSERT INTO security_attempts (kind,key_hash,fails,locked_until,updated_at,window_started_at,alerted)
     VALUES (?,?,1,NULL,?,?,0)
     ON CONFLICT(kind,key_hash) DO UPDATE SET
       fails=CASE WHEN COALESCE(window_started_at,updated_at)<=? THEN 1 ELSE fails+1 END,
       window_started_at=CASE WHEN COALESCE(window_started_at,updated_at)<=? THEN ?
                              ELSE COALESCE(window_started_at,updated_at) END,
       updated_at=CASE WHEN COALESCE(window_started_at,updated_at)<=? THEN ? ELSE updated_at END,
       locked_until=NULL
     RETURNING fails`)
    .bind(kind,key,nowS,nowS,windowStartS,windowStartS,nowS,windowStartS,nowS)
    .first();
  return (row?.fails||0)>limit;
}

// Owner-device proof for a phone: activation/proof code issued to that
// phone, earn-by-task claim token, or profile-photo token. Knowing the
// number alone is never proof. Revoked codes (deactivate/remove) fail.
export async function hasPhoneProof(env,phone,body={}){
  // Strict (round2 66/102/103): bound to this phone + live Premium row;
  // shared env code never proves ownership; task claim approved only for
  // current episode; revoked codes dead. Mirrors contacts.strictPhoneProof
  // (kept here to avoid a circular import).
  if(!phone||!body||typeof body!=="object")return false;
  const prem=await env.DB.prepare("SELECT activated_at FROM premium WHERE phone=?").bind(phone).first().catch(()=>null);
  if(!prem)return false;
  const code=String(body.code||body.proofCode||body.proof||"").trim().toUpperCase();
  if(code){try{
    await ensureCodes(env.DB);
    const row=await env.DB.prepare("SELECT used_by,revoked FROM premium_codes WHERE code=?").bind(code).first();
    if(row&&row.used_by===phone&&!row.revoked)return true;
  }catch(e){}}
  if(typeof body.claim==="string"&&body.claim){try{
    const row=await env.DB.prepare("SELECT claim_hash FROM task_submissions WHERE phone=? AND status='approved' AND (decided_at IS NULL OR decided_at>=datetime(?,'-1 day')) ORDER BY id DESC LIMIT 1").bind(phone,prem.activated_at).first();
    if(row?.claim_hash&&await sha256(body.claim)===row.claim_hash)return true;
  }catch(e){}}
  if(typeof body.photoToken==="string"&&body.photoToken){try{
    const row=await env.DB.prepare("SELECT token_hash FROM profile_photos WHERE phone=? AND updated_at>=datetime(?,'-1 day')").bind(phone,prem.activated_at).first();
    if(row?.token_hash&&await sha256(body.photoToken)===row.token_hash)return true;
  }catch(e){}}
  return false;
}

// Shared maintenance/settings guard for public writes (Issue 107), so
// every endpoint enforces the same switches the same way. Returns an
// error message when the write is paused, else null. Already-paid
// fulfilment (webhook/verify/code redemption), hide/show privacy, and
// contact downloads deliberately do NOT use this guard: maintenance
// pauses new sales/registrations, it must not strand paid members or
// break the free Mon/Wed/Fri drop promise.
export async function writeGuard(env,feature){
  const ss=await getSettings(env.DB);
  if(ss.maintenance)return "Paused for maintenance right now ⏸️ Please check back soon.";
  if(feature==="registration"&&!ss.registrationOpen)return "Registration is paused right now ⏸️ Please check back soon.";
  if(feature==="premium"&&!ss.premiumSalesOpen)return "Premium sales are paused right now ⏸️";
  if(feature==="task"&&!ss.taskOpen)return "Earn-by-task is paused right now ⏸️";
  if(feature==="sponsored"&&!ss.sponsoredOpen)return "Sponsored ads are paused right now ⏸️";
  return null;
}
