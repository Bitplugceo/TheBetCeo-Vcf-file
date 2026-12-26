// Shared brute-force protection: admin password + activation keys.
// 2 wrong trials -> 24h ban for that device (and IP when no device id).
// Diana lifts via secure email/push unlock link, or Security section in
// admin (other device).
// Audit fixes: counters are single atomic SQL upserts (no read-then-write
// race); rate-limit windows are FIXED from window_started_at (blocked
// attempts never refresh the window); an expired ban resets before the
// next attempt so the owner always gets 2 fresh trials; a shared/carrier
// IP alone does not lock out a different, clean device (IP escalates to a
// hard lock only after many failures across devices); owner alert fires
// once per ban transition, never per attempt while banned.
import {sendOwnerPush} from "./send-push.js";
import {getSettings} from "./settings.js";
const enc=new TextEncoder();
export const sha256=async s=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(String(s))))].map(x=>x.toString(16).padStart(2,"0")).join("");
const OWNER_EMAIL="ridwantunde636@gmail.com";
const fmt=d=>d.toISOString().slice(0,19).replace("T"," ");
const parse=s=>s?new Date(String(s).replace(" ","T")+"Z"):null;
const IP_HARD_FAILS=10; // shared-IP hard lock threshold when a device id is present

export async function ensureSecurity(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS security_attempts (kind TEXT NOT NULL, key_hash TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0, locked_until TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(kind,key_hash))").run();
  // Additive columns only (safe on the live DB, no migration needed).
  try{await db.prepare("ALTER TABLE security_attempts ADD COLUMN window_started_at TEXT").run();}catch(e){}
  try{await db.prepare("ALTER TABLE security_attempts ADD COLUMN alerted INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  await db.prepare("CREATE TABLE IF NOT EXISTS security_events (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, detail TEXT, phone TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS security_unlocks (token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, keys TEXT NOT NULL, expires_at TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0)").run();
}
async function keysFor(request,deviceId){
  const ip=request.headers.get("cf-connecting-ip")||request.headers.get("x-forwarded-for")||"unknown";
  const keys=[{hash:await sha256("ip:"+ip),type:"ip"}];
  const dev=String(deviceId||"").slice(0,128);
  if(dev)keys.push({hash:await sha256("dev:"+dev),type:"device"});
  return keys;
}
export async function securityStatus(env,request,kind,deviceId){
  await ensureSecurity(env.DB);
  const keys=await keysFor(request,deviceId);
  const hasDevice=keys.length>1;
  const now=new Date();
  for(const k of keys){
    const r=await env.DB.prepare("SELECT fails,locked_until,updated_at FROM security_attempts WHERE kind=? AND key_hash=?").bind(kind,k.hash).first();
    if(!r?.locked_until)continue;
    if(parse(r.locked_until)<=now){
      // Ban expired: reset the counter so the next attempts are 2 FRESH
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
// Record a wrong trial. One atomic upsert per key: concurrent guesses
// cannot all read fails=0 and write fails=1 (Issue 85). Returns
// {locked, triesLeft, until}. Alert + unlock link fire once, claimed
// atomically via the alerted flag, only on the ban transition (Issue 79).
export async function recordFail(env,request,kind,deviceId,phone){
  await ensureSecurity(env.DB);
  const keys=await keysFor(request,deviceId);
  const hasDevice=keys.length>1;
  const now=new Date(),nowS=fmt(now);
  const lockS=fmt(new Date(now.getTime()+24*3600000));
  const staleS=fmt(new Date(now.getTime()-24*3600000));
  let locked=false,triesLeft=2,until=null,newBan=false;
  for(const k of keys){
    const thr=k.type==="device"||!hasDevice?2:IP_HARD_FAILS;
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
         locked_until=CASE WHEN (${nf})>=? THEN ?
                           WHEN locked_until IS NOT NULL AND locked_until>? THEN locked_until
                           ELSE NULL END,
         alerted=CASE WHEN locked_until IS NOT NULL AND locked_until>? THEN alerted ELSE 0 END,
         window_started_at=CASE WHEN locked_until IS NOT NULL AND locked_until<=? THEN ?
                                WHEN locked_until IS NULL AND updated_at<? THEN ?
                                ELSE COALESCE(window_started_at,updated_at) END,
         updated_at=?
       RETURNING fails,locked_until,alerted`)
      .bind(kind,k.hash,thr,lockS,nowS,nowS,
            nowS,staleS,               // fails=
            nowS,staleS,thr,lockS,nowS,// locked_until=
            nowS,                      // alerted=
            nowS,nowS,staleS,nowS,     // window_started_at=
            nowS)                      // updated_at=
      .first();
    const fails=row?.fails||0;
    const isLocked=fails>=thr&&row?.locked_until&&parse(row.locked_until)>now;
    if(k.type==="device"||!hasDevice)triesLeft=Math.max(0,2-fails);
    if(isLocked){
      locked=true;until=row.locked_until;
      // Claim the one-time alert atomically; only the winner alerts.
      // IP hard-lock escalation does not alert again (the device ban
      // already did) — parallel guesses must not double-alert Diana.
      if(k.type==="ip"&&hasDevice)continue;
      const claim=await env.DB.prepare(
        "UPDATE security_attempts SET alerted=1 WHERE kind=? AND key_hash=? AND alerted=0 AND locked_until>? RETURNING key_hash")
        .bind(kind,k.hash,nowS).first();
      if(claim)newBan=true;
    }
  }
  await env.DB.prepare("INSERT INTO security_events (kind,detail,phone) VALUES (?,?,?)")
    .bind(kind,(locked?"BANNED 24h after wrong trials":"wrong trial, "+triesLeft+" left"),phone||null).run();
  if(newBan){
    // one-time unlock link for Diana only (email + her push)
    const token=[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,"0")).join("");
    await env.DB.prepare("INSERT INTO security_unlocks (token_hash,kind,keys,expires_at) VALUES (?,?,?,?)")
      .bind(await sha256(token),kind,JSON.stringify(keys.map(x=>x.hash)),lockS).run();
    const unlockUrl="https://thebetceo-vcf-file.pages.dev/admin?unlock="+token;
    const a=await alertOwner(env,kind,"Time (UTC): "+new Date().toISOString(),unlockUrl);
    await env.DB.prepare("INSERT INTO security_events (kind,detail,phone) VALUES (?,?,?)")
      .bind(kind,"alert email:"+a.email+" push:"+a.push,phone||null).run();
  }
  return {locked,triesLeft:locked?0:triesLeft,until};
}
export async function clearFails(env,request,kind,deviceId){
  await ensureSecurity(env.DB);
  for(const k of await keysFor(request,deviceId))
    await env.DB.prepare("DELETE FROM security_attempts WHERE kind=? AND key_hash=?").bind(kind,k.hash).run();
}
export async function useUnlockToken(env,token){
  await ensureSecurity(env.DB);
  // Atomic single-use claim FIRST: one UPDATE flips used 0->1 only while
  // unexpired, so two parallel uses of the same link cannot both lift
  // the ban — exactly one wins the RETURNING row, the rest get ok:false.
  const row=await env.DB.prepare(
    "UPDATE security_unlocks SET used=1 WHERE token_hash=? AND used=0 AND expires_at>? RETURNING kind,keys")
    .bind(await sha256(String(token||"")),fmt(new Date())).first();
  if(!row)return {ok:false};
  let keys=[];try{keys=JSON.parse(row.keys)||[];}catch(e){}
  for(const k of keys)
    await env.DB.prepare("DELETE FROM security_attempts WHERE kind=? AND key_hash=?").bind(row.kind,k).run();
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

// Simple per-IP rate limit for public writes (registration, premium
// requests). FIXED window from window_started_at: attempts inside the
// window (allowed or blocked) never move the window start, so the limit
// always expires windowSec after the FIRST attempt (Issue 84). One
// atomic upsert, so parallel requests cannot slip past (Issue 85).
export async function rateLimited(env,request,kind,limit,windowSec){
  await ensureSecurity(env.DB);
  const ip=request.headers.get("cf-connecting-ip")||request.headers.get("x-forwarded-for")||"unknown";
  const key=await sha256("ip:"+ip);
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
  const code=String(body.code||"").trim().toUpperCase();
  if(code){
    if(env.PREMIUM_CODE&&code===String(env.PREMIUM_CODE).toUpperCase())return true;
    try{
      try{await env.DB.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
      const row=await env.DB.prepare("SELECT used_by,revoked FROM premium_codes WHERE code=?").bind(code).first();
      if(row&&row.used_by===phone&&!row.revoked)return true;
    }catch(e){}
  }
  if(body.claim){
    try{const row=await env.DB.prepare("SELECT claim_hash FROM task_submissions WHERE phone=? ORDER BY id DESC LIMIT 1").bind(phone).first();
      if(row?.claim_hash&&await sha256(String(body.claim))===row.claim_hash)return true;}catch(e){}
  }
  if(body.photoToken){
    try{const row=await env.DB.prepare("SELECT token_hash FROM profile_photos WHERE phone=?").bind(phone).first();
      if(row?.token_hash&&await sha256(String(body.photoToken))===row.token_hash)return true;}catch(e){}
  }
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
