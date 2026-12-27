// Secure device token (Diana, 2026-12-26): picture upload is AUTOMATIC —
// no proof-code prompt ever, for owner or users. The server issues a
// 32-byte random device token automatically at every moment ownership is
// already proven on that device (registration, task upload, code/Paystack
// activation, manual premium request, admin login for the owner, or
// presenting an existing proof/claim/photo token). The phone stores it
// silently (localStorage + cookie); only its SHA-256 hash is kept in D1.
// Knowing a number alone never mints a token for an existing account.
import {sha256} from "./security.js";
import {ensureOnce} from "./ensure-cache.js";
const deviceEnsured=new WeakMap();
export function ensureDeviceTokens(db){
  return ensureOnce(deviceEnsured,db,async()=>{
      await db.prepare(`CREATE TABLE IF NOT EXISTS device_tokens (
        token_hash TEXT PRIMARY KEY, phone TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_seen_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
      await db.prepare("CREATE INDEX IF NOT EXISTS idx_device_tokens_phone ON device_tokens(phone)").run();
  });
}
export async function issueDeviceToken(db,phone){
  if(!phone)return null;
  await ensureDeviceTokens(db);
  const token=[...crypto.getRandomValues(new Uint8Array(32))]
    .map(x=>x.toString(16).padStart(2,"0")).join("");
  await db.prepare("INSERT INTO device_tokens (token_hash,phone) VALUES (?,?)")
    .bind(await sha256(token),phone).run();
  // Bound growth: keep the newest 50 devices per number. (10 was too
  // few: repeated Admin logins in test browsers pruned Diana's own
  // phone token, so her owner download lost its identity.)
  // Never prune the token just issued (same-second timestamps tie).
  const hash=await sha256(token);
  await db.prepare(`DELETE FROM device_tokens WHERE phone=? AND token_hash<>? AND token_hash NOT IN
    (SELECT token_hash FROM device_tokens WHERE phone=?
     ORDER BY last_seen_at DESC,created_at DESC LIMIT 49)`)
    .bind(phone,hash,phone).run().catch(()=>{});
  return token;
}
// A browser can hold several identity tokens at once (user header +
// user cookie + Diana owner cookie after Admin login in the same
// browser). ANY token valid for THIS phone proves identity — a stale
// or other-number token presented first must never block the valid
// one (the premium-only amount download "Couldn't load contacts"
// failure, Diana 2026-12-27).
export async function hasAnyDeviceToken(db,phone,tokens){
  for(const t of [...new Set((tokens||[]).filter(Boolean))])
    if(await hasDeviceToken(db,phone,t))return t;
  return "";
}
export async function hasDeviceToken(db,phone,token){
  const t=String(token||"").trim();
  if(!phone||!/^[0-9a-f]{64}$/.test(t))return false;
  try{
    await ensureDeviceTokens(db);
    const row=await db.prepare(
      "SELECT token_hash FROM device_tokens WHERE phone=? AND token_hash=?")
      .bind(phone,await sha256(t)).first();
    if(!row)return false;
    // D1 emergency: touch last_seen at most hourly, not on every poll.
    await db.prepare("UPDATE device_tokens SET last_seen_at=datetime('now') WHERE token_hash=? AND last_seen_at<datetime('now','-1 hour')")
      .bind(row.token_hash).run().catch(()=>{});
    return true;
  }catch(e){return false;}
}
// One phone per Verify: when Diana verifies a number in Admin she opens
// ONE place, for 7 days. The first phone that opens the site with that
// number takes it and gets its own key. Every later phone needs a new
// Verify. Typing a number never works without an open place.
const passEnsured=new WeakMap();
const ensurePass=db=>ensureOnce(passEnsured,db,()=>db.prepare(
  "CREATE TABLE IF NOT EXISTS verify_pass (phone TEXT PRIMARY KEY, expires_at TEXT NOT NULL, used_at TEXT)").run());
export async function openVerifyPass(db,phone,owner){
  if(!phone||phone===owner)return false;
  await ensurePass(db);
  await db.prepare("INSERT INTO verify_pass (phone,expires_at,used_at) VALUES (?,datetime('now','+7 days'),NULL) ON CONFLICT(phone) DO UPDATE SET expires_at=excluded.expires_at,used_at=NULL")
    .bind(phone).run();
  return true;
}
export async function takeVerifyPass(db,phone){
  if(!phone)return null;
  try{
    await ensurePass(db);
    const got=await db.prepare("UPDATE verify_pass SET used_at=datetime('now') WHERE phone=? AND used_at IS NULL AND expires_at>datetime('now') AND EXISTS(SELECT 1 FROM premium p WHERE p.phone=verify_pass.phone) RETURNING phone")
      .bind(phone).first();
    if(!got)return null;
    try{return await issueDeviceToken(db,phone);}
    catch(e){await db.prepare("UPDATE verify_pass SET used_at=NULL WHERE phone=?").bind(phone).run().catch(()=>{});return null;}
  }catch(e){return null;}
}
export async function revokeDeviceTokens(db,phone){
  try{await ensurePass(db);await db.prepare("DELETE FROM verify_pass WHERE phone=?").bind(phone).run();}catch(e){}
  try{await ensureDeviceTokens(db);
    await db.prepare("DELETE FROM device_tokens WHERE phone=?").bind(phone).run();
  }catch(e){}
}
// Cookie mirror so the token survives a localStorage partition wipe on
// the same origin/app. HttpOnly: page JS never needs to read it back —
// the server reads it directly; localStorage holds the header copy.
export const deviceCookie=(token,name="tbc-device-token")=>
  `${name}=${token}; Max-Age=31536000; Path=/; SameSite=Lax; Secure; HttpOnly`;
// Admin login uses its OWN cookie name so Diana's owner token never
// overwrites a normal user's identity cookie in the same browser.
export const ownerDeviceCookie=token=>deviceCookie(token,"tbc-owner-device-token");
export function deviceTokensFromCookie(request){
  const c=String(request.headers.get("cookie")||"");
  const out=[];
  for(const name of ["tbc-device-token","tbc-owner-device-token"]){
    const m=c.match(new RegExp("(?:^|;\\s*)"+name+"=([0-9a-f]{64})(?:;|$)"));
    if(m)out.push(m[1]);
  }
  return out;
}
export function deviceTokenFromCookie(request){
  return deviceTokensFromCookie(request)[0]||"";
}
