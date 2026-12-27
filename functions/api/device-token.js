// The key of a logged-in phone (owner 2026-12-27). ONLY the login gives one:
// /api/account with number + PIN, and the Admin login for the owner. The phone
// keeps it (localStorage + HttpOnly cookie); D1 keeps only its SHA-256 hash.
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
// A database fault is an error here, never "not logged in": otherwise a
// short hiccup would put people out of their account.
export async function hasDeviceToken(db,phone,token){
  const t=String(token||"").trim();
  if(!phone||!/^[0-9a-f]{64}$/.test(t))return false;
  await ensureDeviceTokens(db);
  const row=await db.prepare(
    "SELECT token_hash FROM device_tokens WHERE phone=? AND token_hash=?")
    .bind(phone,await sha256(t)).first();
  if(!row)return false;
  // D1 emergency: touch last_seen at most hourly, not on every poll.
  await db.prepare("UPDATE device_tokens SET last_seen_at=datetime('now') WHERE token_hash=? AND last_seen_at<datetime('now','-1 hour')")
    .bind(row.token_hash).run().catch(()=>{});
  return true;
}
// Every key this request carries: header, form or JSON, cookies.
export const presentedTokens=(request,src={})=>[...new Set([request.headers.get("x-device-token"),src?.deviceToken,
  ...deviceTokensFromCookie(request)].map(t=>String(t||"").trim()).filter(t=>/^[0-9a-f]{64}$/.test(t)))];
// The one question every private place asks: is this phone logged in as this
// number? A typed number alone is never enough.
export async function loggedIn(db,request,phone,src={}){
  return !!phone&&!!(await hasAnyDeviceToken(db,phone,presentedTokens(request,src)));
}
export async function phoneOfToken(db,tokens){
  await ensureDeviceTokens(db);
  for(const t of tokens){
    const r=await db.prepare("SELECT phone FROM device_tokens WHERE token_hash=?").bind(await sha256(t)).first();
    if(r)return r.phone;
  }
  return "";
}
export const NEED_LOGIN={error:"login first",needLogin:true,message:"Log in with your number and PIN first. If you do not see the login, close the app and open it again."};
export async function revokeDeviceTokens(db,phone){
  await ensureDeviceTokens(db);
  await db.prepare("DELETE FROM device_tokens WHERE phone=?").bind(phone).run();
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
