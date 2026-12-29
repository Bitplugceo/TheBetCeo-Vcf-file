// /api/admin — owner-only Premium admin for Diana.
// Login with owner code: env.ADMIN_CODE (Cloudflare secret, optional override)
// or a salted SHA-256 hash stored in D1 (set via bootstrap below, changeable in admin page).
// Bootstrap/reset: POST {action:"setup",newCode} + header x-send-secret=SEND_SECRET.
// After login returns a 12h session token; send it as header x-admin-token.
import {skipToday,spotlightAdmin,chooseMember} from "./member.js";
import {normalizePhone,ensureTables,ensureDownloadEvents,contactName,isPremium} from "./contacts.js";
import {ensureSaveReminders,SAVED_SQL} from "./save-reminder.js";
import {autoMessages,saveAuto,deleteAuto,lastSent} from "./auto-messages.js";
import {sha256 as sha256Hex,TRIALS,securityStatus,recordFail,clearFails,useUnlockToken,securityOverview,liftBan,signedAdminSessionToken,isSignedAdminSessionToken} from "./security.js";
import {ensureTaskTables,deleteProof,readProof,PROOF_MIME,unpackScreenshots} from "./task.js";
import {needsCheck,startCheck,closeCheck,decideCheck} from "./task-check.js";
import {activatePremiumAndNotify,notifyUserEvent} from "./verified.js";
import {ensureSponsoredTables,sponsoredSettings,sweepExpired,invalidateSponsoredSettings} from "./sponsored.js";
import {getSettings,saveSettings} from "./settings.js";
import {ensureNotifyTables,notifyBroadcast,notifyNewAdLive,notifySlotFree} from "./notify.js";
import {PUSH_GROUPS,ensurePushTable,sendOwnerPushDetailed} from "./send-push.js";
import {COUNTED,countApproved,ensureRevenueTables,recordRevenue,paymentFrom} from "./revenue.js";
import {ensureReviewTables} from "./reviews.js";
import {storedBytes} from "./profile-photo.js";
import {hasLogin,resetPin,letInWithoutApp,ensureAccounts} from "./account.js";
import {issueDeviceToken,ownerDeviceCookie,ensureDeviceTokens,hasAnyDeviceToken,deviceTokensFromCookie} from "./device-token.js";
import {parseJsonCapped} from "./paystack-init.js";
import {looksReal,cleanNameBase,STATES} from "./contacts.js";
import {ensureOnce,cacheGet,cacheSet,ensureCodes} from "./ensure-cache.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const enc=new TextEncoder();
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function sha(s){return hex(await crypto.subtle.digest("SHA-256",enc.encode(s)));}
function timingSafe(a,b){if(a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
const plainObject=v=>!!v&&typeof v==="object"&&!Array.isArray(v);
// LIKE search (Issue 71): escape wildcards so "%"/"_" search literally,
// and add a phone-normalised pattern so the local format people send
// Diana (0803...) finds the stored +234803... number.
const likeEscape=q=>q.replace(/[\\%_]/g,c=>"\\"+c);
function searchPatterns(raw){
  const q=String(raw||"").trim().slice(0,60);
  const pats=["%"+likeEscape(q)+"%"];
  const digits=q.replace(/\D/g,"");
  if(digits.length>=4){
    let d=digits;
    if(d.startsWith("00"))d=d.slice(2);
    if(d.startsWith("2340"))d="234"+d.slice(4);
    else if(d.startsWith("0"))d="234"+d.slice(1);
    else if(!d.startsWith("234")&&/^[789]/.test(d))d="234"+d;
    for(const v of [digits,d]){const pat="%"+v+"%";if(!pats.includes(pat))pats.push(pat);}
  }
  return pats;
}
const pageOf=(body,def,max)=>({
  limit:Math.min(max,Math.max(1,Math.round(+body.limit)||def)),
  offset:Math.max(0,Math.round(+body.offset)||0)});
// Displayed-name base (Issues 73/74): strip badge/suffix to a fixed
// point, exactly as contactName builds them, lower-cased for matching.
function baseName(n){let b=String(n||"").trim(),prev;
  do{prev=b;b=b.replace(/[✅⭐]\ufe0f?/gu," ").replace(/\s+/g," ")
    .replace(/(?:\s*\.TBC)+$/i,"").trim();}while(b!==prev);
  return b.toLowerCase();}
const chunks=(arr,n)=>{const out=[];for(let i=0;i<arr.length;i+=n)out.push(arr.slice(i,i+n));return out;};
const inList=arr=>arr.map(()=>"?").join(",");
// Round-2 Issue 100: DDL once per DB object, not per request (keyed by
// the binding so a fresh DB still gets its schema). Tables analytics /
// list / push-tagging read are created here once instead of on every
// analytics call; expired admin sessions are pruned in the same pass.
const adminEnsured=new WeakMap();
// Login fast path (Diana, 2026-12-27: correct PIN -> "server error"):
// unlock must never wait on, or die with, the task/sponsored/review/
// contacts schema chain. It needs only the two auth tables; every
// other table is ensured by the panel actions that actually use it.
const adminAuthEnsured=new WeakMap();
function ensureAdminAuth(db){
  return ensureOnce(adminAuthEnsured,db,async()=>{
    await db.prepare("CREATE TABLE IF NOT EXISTS admin_auth (id INTEGER PRIMARY KEY CHECK(id=1), salt TEXT NOT NULL, hash TEXT NOT NULL)").run();
    await db.prepare("CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL)").run();
  });
}
function ensureAdmin(db){
  return ensureOnce(adminEnsured,db,ensureAdminOnce);
}
// Panel schema: parallel + best-effort (2026-12-27 Members tab
// "server error"). Tables already exist live; a DDL hiccup in one
// chain must not kill the whole panel — the action's own queries
// surface any real missing-table error. Auth runs BEFORE this, so
// unauthenticated probes never trigger DDL at all.
async function ensurePanelSchema(db){
  const r=await Promise.allSettled([ensureTables(db),ensureAdmin(db),
    ensureTaskTables(db),ensureSponsoredTables(db),ensureReviewTables(db),ensureAccounts(db)]);
  for(const x of r)if(x.status==="rejected")
    console.error("admin panel schema ensure failed (continuing)",x.reason);
}
async function ensureAdminOnce(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_auth (id INTEGER PRIMARY KEY CHECK(id=1), salt TEXT NOT NULL, hash TEXT NOT NULL)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_attempts (ip_hash TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, locked_until TEXT)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS premium_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
  try{await db.prepare("ALTER TABLE premium_requests ADD COLUMN proof_mime TEXT").run();}catch(e){}
  try{await db.prepare("ALTER TABLE premium_requests ADD COLUMN proof_data BLOB").run();}catch(e){}
  try{await db.prepare("ALTER TABLE premium_requests ADD COLUMN reason TEXT").run();}catch(e){}
  await ensureCodes(db);
  // premium_codes now holds only internal ownership proof codes
    // (never shown/typed); activation keys were removed 2026-12-26.
  // Additive: per-activation id so ticked revenue is keyed to THIS
  // activation and a retry after a mid-step failure records it once
  // (Issue 80). Premium table is created by ensureTables before this.
  try{await db.prepare("ALTER TABLE premium ADD COLUMN activation_id TEXT").run();}catch(e){}
  await ensureDownloadEvents(db);await ensureSaveReminders(db);await ensureNotifyTables(db);
  await db.prepare("CREATE TABLE IF NOT EXISTS paystack_payments (reference TEXT PRIMARY KEY, phone TEXT NOT NULL, amount INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await ensurePushTable(db);
  await db.prepare("DELETE FROM admin_sessions WHERE expires_at<datetime('now')").run().catch(()=>{});
  // D1 rows_read emergency: analytics/badge slices via indexes.
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_download_events_created ON download_events(created_at)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_premium_codes_used ON premium_codes(used_by,revoked)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_premium_requests_status ON premium_requests(status)").run();
}
// Revoke every internal proof code for a phone (deactivate/remove,
// Issue 80): old proof must never reactivate Premium for free.
async function revokeCodes(db,phone){
  // Columns ensured once by ensureAdmin (Issue 100).
  // Used proof codes AND still-unused codes bound to this buyer die too.
  await db.prepare("UPDATE premium_codes SET revoked=1 WHERE used_by=? OR bound_phone=?")
    .bind(phone,phone).run().catch(()=>{});
}
async function setCode(db,code){code=String(code).trim().toUpperCase();
  const salt=hex(crypto.getRandomValues(new Uint8Array(16)));
  const hash=await sha(salt+":"+code);
  await db.prepare("INSERT INTO admin_auth (id,salt,hash) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET salt=excluded.salt,hash=excluded.hash").bind(salt,hash).run();
}
// LOCKED (owner 2026-12-27): the Admin PIN is exactly 6 digits, 3 trials.
// It is chosen in Admin itself and kept here as a salted hash made with the
// long server secret. The Cloudflare ADMIN_KEY stays the way back in: the
// day it is changed there, the newer Cloudflare value counts again.
const OWNER_NUMBER="+2347069260719";
export const PIN_RE=/^\d{6}$/;
const cfPin=env=>String(env.ADMIN_KEY||env.ADMIN_CODE||"").trim().toUpperCase();
const pinHash=(env,salt,code)=>sha("pin:"+salt+":"+String(env.SEND_SECRET||"")+":"+code);
const pinMark=(env,salt)=>sha("from:"+salt+":"+cfPin(env)+":"+String(env.SEND_SECRET||""));
async function ownPin(env){
  const row=await env.DB.prepare("SELECT salt,hash,mark FROM admin_pin WHERE id=1").first().catch(e=>{
    if(/no such table/i.test(String(e?.message||e)))return null;throw e;});
  return row&&row.mark===await pinMark(env,row.salt)?row:null;
}
async function setOwnPin(env,code){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_pin (id INTEGER PRIMARY KEY CHECK(id=1), salt TEXT NOT NULL, hash TEXT NOT NULL, mark TEXT NOT NULL, set_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  const salt=hex(crypto.getRandomValues(new Uint8Array(16)));
  await env.DB.prepare("INSERT INTO admin_pin (id,salt,hash,mark) VALUES (1,?,?,?) ON CONFLICT(id) DO UPDATE SET salt=excluded.salt,hash=excluded.hash,mark=excluded.mark,set_at=datetime('now')")
    .bind(salt,await pinHash(env,salt,code),await pinMark(env,salt)).run();
}
async function checkCode(env,code){code=String(code).trim().toUpperCase();
  const secret=cfPin(env);
  let own=null;
  try{own=await ownPin(env);}catch(e){if(!secret)throw e;console.error("own PIN read failed, Cloudflare PIN counts",e);}
  if(own)return timingSafe(await pinHash(env,own.salt,code),own.hash);
  if(secret)return timingSafe(code,String(secret).trim().toUpperCase());
  const row=await env.DB.prepare("SELECT salt,hash FROM admin_auth WHERE id=1").first();
  if(!row)return false;
  return timingSafe(await sha(row.salt+":"+code),row.hash);
}
// Tries being checked right now: "now" at once, "max" is what this copy
// of the server allows by itself while the database cannot count.
async function tryKeysFor(request,deviceId){
  const ip=request.headers.get("cf-connecting-ip")||"unknown",dev=String(deviceId||"").slice(0,128);
  return [{k:"global",now:10,max:20,sec:3600},{k:await sha("try-ip:"+ip),now:dev?5:1,max:dev?10:TRIALS,sec:86400},
    ...(dev?[{k:await sha("try-dev:"+dev),now:1,max:TRIALS,sec:86400}]:[])];
}
async function reserveTry(env,keys){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_tries (k TEXT PRIMARY KEY, n INTEGER NOT NULL, until TEXT NOT NULL)").run();
  let ok=true;
  for(const x of keys){
    const r=await env.DB.prepare(
      "INSERT INTO admin_tries (k,n,until) VALUES (?,1,datetime('now','+60 seconds')) ON CONFLICT(k) DO UPDATE SET n=CASE WHEN until<=datetime('now') THEN 1 ELSE n+1 END,until=CASE WHEN until<=datetime('now') THEN excluded.until ELSE until END RETURNING n")
      .bind(x.k).first();
    if((r?.n||0)>x.now)ok=false;
  }
  if(!ok)await releaseTry(env,keys);
  return ok;
}
async function releaseTry(env,keys){
  for(const x of keys)await env.DB.prepare("UPDATE admin_tries SET n=MAX(0,n-1) WHERE k=?").bind(x.k).run();
}
// While the database cannot count, this copy of the server counts itself.
const memTries=new Map();
const memoryBlocked=keys=>keys.some(x=>{const m=memTries.get(x.k);return !!m&&m.until>Date.now()&&m.n>=x.max;});
function memoryFail(keys){if(memTries.size>5000)memTries.clear();
  for(const x of keys){const m=memTries.get(x.k);
    if(m&&m.until>Date.now())m.n++;else memTries.set(x.k,{n:1,until:Date.now()+x.sec*1000});}}
const memoryClear=keys=>{for(const x of keys)memTries.delete(x.k);};
export async function ensureProofCode(db,phone){
  await ensureCodes(db);
  const now=()=>db.prepare("SELECT code FROM premium_codes WHERE used_by=? AND COALESCE(revoked,0)=0 ORDER BY rowid LIMIT 1").bind(phone).first();
  const ex=await now();
  if(ex)return ex.code;
  const code="TBC-"+[...crypto.getRandomValues(new Uint8Array(10))].map(b=>"ABCDEFGHJKMNPQRSTUVWXYZ23456789"[b%31]).join("");
  // Two actions at the same moment: the first one counts for both.
  await db.prepare("INSERT INTO premium_codes (code,used_by) VALUES (?,?) ON CONFLICT DO NOTHING").bind(code,phone).run();
  return (await now())?.code||code;
}
// LOCKED (owner 2026-12-27): only an account can be verified. Without a login
// a stranger could type the number later, choose the PIN and be verified.
async function noLoginYet(db,phone){
  return phone===OWNER_NUMBER||await isPremium(db,phone)||await hasLogin(db,phone)?null
    :json({error:"This number has no login yet. Ask them to open the site and create their account first, then verify them.",noLogin:true,phone},409);
}
async function authed(env,request){
  const token=request.headers.get("x-admin-token")||"";
  if(!token)return false;
  // Signed fallback session (issued only when the D1 session insert
  // failed at login): verifies from the server secret alone.
  if(await isSignedAdminSessionToken(env,token))return true;
  try{
    const row=await env.DB.prepare("SELECT expires_at FROM admin_sessions WHERE token_hash=?").bind(await sha(token)).first();
    return !!row&&new Date(row.expires_at.replace(" ","T")+"Z")>new Date();
  }catch(e){console.error("admin authed check failed",e);return false;}
}
// ---------- Analytics (Diana's money + growth, from real D1 records) ----------
// Revenue = revenue_events ledger ONLY: every transfer receipt the owner approved,
// Paystack payments, and ads ticked as collected. Premium given by hand or for a
// task is free and is not in the money (COUNTED, owner 2026-12-29).
const analyticsMemo=new WeakMap();
async function analytics(env,fresh=false){ // fresh: right after an Admin action or Refresh
  const hit=fresh||env.DB._db?null:cacheGet(analyticsMemo,env.DB); // mock DBs fresh
  if(hit&&Date.now()-hit.at<120000)return hit.value;
  const value=await analyticsFresh(env);
  if(!env.DB._db)cacheSet(analyticsMemo,env.DB,{at:Date.now(),value});
  return value;
}
async function analyticsFresh(env){
  const db=env.DB;const settings=await getSettings(db);
  const price=settings.premiumPriceNgn;
  const one=async(sql,...b)=>(await db.prepare(sql).bind(...b).first())||{};
  const all=async(sql,...b)=>(await db.prepare(sql).bind(...b).all()).results;
  // Period starts in Lagos time (UTC+1): today / this week (Mon) / month / year.
  const lagos=new Date(Date.now()+3600000);
  const startOf=(d)=>new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())-3600000);
  const today=startOf(lagos);
  const dow=(lagos.getUTCDay()+6)%7; // Mon=0
  const week=new Date(today.getTime()-dow*864e5);
  const month=new Date(Date.UTC(lagos.getUTCFullYear(),lagos.getUTCMonth(),1)-3600000);
  const year=new Date(Date.UTC(lagos.getUTCFullYear(),0,1)-3600000);
  const sqlT=d=>d.toISOString().slice(0,19).replace("T"," ");
  const periods={today:sqlT(today),week:sqlT(week),month:sqlT(month),year:sqlT(year),lifetime:"1970-01-01 00:00:00"};
  try{await ensureRevenueTables(db);await countApproved(db,price);}catch(e){console.error("revenue ensure failed (continuing)",e);}
  // Round-2 Issue 100: grouped aggregates instead of a query per period
  // cell / chart day (was ~136 statements; now ~20). Revenue semantics
  // unchanged: collected-only ledger, code sales split out.
  // Refunds (negative premium-refund/sponsored-refund rows) reduce the
  // money totals but are not sales: amount condition includes them,
  // count condition does not.
  const cats={
    prem:{n:"kind='premium' AND COALESCE(method,'')<>'code' AND "+COUNTED,t:"(kind='premium' AND COALESCE(method,'')<>'code' AND "+COUNTED+") OR kind='premium-refund'"},
    code:{n:"kind='premium' AND method='code'",t:"kind='premium' AND method='code'"},
    ads:{n:"kind='sponsored'",t:"kind IN ('sponsored','sponsored-refund')"}};
  const revCols=[],revBinds=[];
  for(const [k,from] of Object.entries(periods))
    for(const [c,cond] of Object.entries(cats)){
      revCols.push(`SUM(CASE WHEN (${cond.n}) AND created_at>=? THEN 1 ELSE 0 END) AS ${c}_n_${k}`,
                   `SUM(CASE WHEN (${cond.t}) AND created_at>=? THEN amount_ngn ELSE 0 END) AS ${c}_t_${k}`);
      revBinds.push(from,from);
    }
  const revRow=await one(`SELECT ${revCols.join(",")} FROM revenue_events`,...revBinds);
  const revenue={};
  for(const k of Object.keys(periods)){
    // Issue 70: task-earned history must survive deactivation, so count
    // distinct phones from current task-earned premium UNION approved
    // task submissions (excluding people whose premium came from a
    // paid method — a stale task approval for a payer is not "free").
    const task=await one(
      `SELECT COUNT(*) AS n FROM (
         SELECT phone FROM premium WHERE method='task-earned' AND activated_at>=?
         UNION
         SELECT t.phone FROM task_submissions t WHERE t.status='approved' AND t.kind<>'again'
           AND COALESCE(t.decided_at,t.created_at)>=?
           AND NOT EXISTS(SELECT 1 FROM premium p WHERE p.phone=t.phone
                          AND COALESCE(p.method,'')<>'task-earned'))`,
      periods[k],periods[k]);
    revenue[k]={premiumSales:revRow[`prem_n_${k}`]||0,premiumNgn:revRow[`prem_t_${k}`]||0,
      codeSales:revRow[`code_n_${k}`]||0,codeNgn:revRow[`code_t_${k}`]||0,
      taskFree:task.n||0,sponsoredSales:revRow[`ads_n_${k}`]||0,sponsoredNgn:revRow[`ads_t_${k}`]||0,
      totalNgn:(revRow[`prem_t_${k}`]||0)+(revRow[`code_t_${k}`]||0)+(revRow[`ads_t_${k}`]||0)};
  }
  // byMethod is CURRENT members by method (deactivated members leave
  // it); money history lives in the revenue ledger above. A durable
  // activation ledger would need verified.js/paystack to write it too.
  const byMethod=await all("SELECT COALESCE(method,'unknown') AS method,COUNT(*) AS n FROM premium GROUP BY method ORDER BY n DESC");
  // Money given back goes in the same line it came in by; it is no sale.
  const adByMethod=await all("SELECT CASE WHEN method='paystack-refund' THEN 'paystack' ELSE COALESCE(method,'collected') END AS method,SUM(CASE WHEN amount_ngn>0 THEN 1 ELSE 0 END) AS n,COALESCE(SUM(amount_ngn),0) AS total FROM revenue_events WHERE kind IN ('sponsored','sponsored-refund') GROUP BY 1");
  const paystack=await one("SELECT SUM(CASE WHEN amount_ngn>0 THEN 1 ELSE 0 END) AS n,COALESCE(SUM(amount_ngn),0) AS total FROM revenue_events WHERE method IN ('paystack','paystack-refund')");
  const cRow=await one(
    `SELECT COUNT(*) AS contacts,
       SUM(CASE WHEN created_at>=? THEN 1 ELSE 0 END) AS contactsToday,
       SUM(CASE WHEN created_at>=? THEN 1 ELSE 0 END) AS contactsWeek,
       SUM(CASE WHEN created_at>=? THEN 1 ELSE 0 END) AS contactsMonth,
       SUM(CASE WHEN gender='male' THEN 1 ELSE 0 END) AS male,
       SUM(CASE WHEN gender='female' THEN 1 ELSE 0 END) AS female,
       SUM(CASE WHEN gender IS NULL OR gender NOT IN ('male','female') THEN 1 ELSE 0 END) AS genderUnknown
     FROM contacts`,periods.today,periods.week,periods.month);
  const pRow=await one(
    `SELECT COUNT(*) AS premium,
       SUM(CASE WHEN activated_at>=? THEN 1 ELSE 0 END) AS premiumWeek,
       SUM(CASE WHEN activated_at>=? THEN 1 ELSE 0 END) AS premiumMonth,
       (SELECT COUNT(*) FROM premium p JOIN contacts c ON c.phone=p.phone) AS premiumContacts
     FROM premium`,periods.week,periods.month);
  // Issue 70: revoked unused codes are NOT sellable/usable codes.
  const xRow=await one(
    `SELECT (SELECT COUNT(*) FROM push_subscriptions) AS pushSubs,
       (SELECT COUNT(*) FROM push_subscriptions s ${PUSH_GROUPS.premium}) AS pushPremium,
       (SELECT COUNT(*) FROM push_subscriptions s ${PUSH_GROUPS.free}) AS pushFree,
       (SELECT COUNT(*) FROM login_accounts WHERE app_counted_at IS NOT NULL) AS apps,
       (SELECT COUNT(DISTINCT COALESCE(NULLIF(phone,''),'ip:'||ip_hash)) FROM download_events WHERE ${SAVED_SQL} IS NOT NULL) AS savedPeople,
       (SELECT COUNT(DISTINCT phone) FROM download_events WHERE saved_at IS NOT NULL) AS tappedPeople,
       (SELECT COUNT(*) FROM (SELECT MIN(saved_at) AS t FROM download_events GROUP BY phone) WHERE t>=?) AS tappedToday,
       (SELECT COUNT(*) FROM (SELECT MIN(saved_at) AS t FROM download_events GROUP BY phone) WHERE t>=?) AS tappedWeek,
       (SELECT COUNT(DISTINCT COALESCE(NULLIF(phone,''),'ip:'||ip_hash)) FROM download_events) AS downloadPeople,
       (SELECT COUNT(DISTINCT COALESCE(NULLIF(phone,''),'ip:'||ip_hash)) FROM download_events WHERE created_at>=?) AS downloadPeopleToday,
       (SELECT COUNT(DISTINCT COALESCE(NULLIF(phone,''),'ip:'||ip_hash)) FROM download_events WHERE created_at>=?) AS downloadPeopleWeek,
       (SELECT COUNT(*) FROM download_events) AS downloads,
       (SELECT COUNT(*) FROM download_events WHERE created_at>=?) AS downloadsToday,
       (SELECT COUNT(*) FROM download_events WHERE created_at>=?) AS downloadsWeek,
       (SELECT COUNT(*) FROM premium_codes WHERE used_by IS NULL AND COALESCE(revoked,0)=0) AS unusedCodes,
       (SELECT COUNT(*) FROM premium_codes WHERE used_by IS NOT NULL) AS usedCodes`,
    periods.today,periods.week,periods.today,periods.week,periods.today,periods.week);
  const counts={...cRow,...pRow,...xRow};
  for(const k of Object.keys(counts))counts[k]=counts[k]||0;
  // Join-based populations (Issue 101): premium may include numbers
  // with no contact row; they must not inflate conversion past 100%.
  counts.premiumUnregistered=Math.max(0,counts.premium-counts.premiumContacts);
  counts.free=Math.max(0,counts.contacts-counts.premiumContacts);
  counts.conversionPct=counts.contacts?Math.round(counts.premiumContacts/counts.contacts*1000)/10:0;
  const states=await all("SELECT city,COUNT(*) AS n FROM contacts GROUP BY city ORDER BY n DESC LIMIT 10");
  const tasks=await all("SELECT status,COUNT(*) AS n FROM task_submissions WHERE kind<>'again' GROUP BY status");
  const ads=await all("SELECT status,COUNT(*) AS n FROM sponsored_ads GROUP BY status");
  const requests=await all("SELECT status,COUNT(*) AS n FROM premium_requests GROUP BY status");
  // Charts: last 14 days (Lagos) revenue + new contacts + downloads;
  // last 12 months revenue. One grouped query each (Issue 100).
  const dayKey=d=>new Date(d.getTime()+3600000).toISOString().slice(0,10);
  const from14=sqlT(new Date(today.getTime()-13*864e5));
  const grouped=async(table)=>{
    const rows=await all(
      `SELECT date(created_at,'+1 hour') AS d,COUNT(*) AS n,
              COALESCE(SUM(${table==="revenue_events"?"amount_ngn":"0"}),0) AS total
       FROM ${table} WHERE created_at>=?${table==="revenue_events"?" AND "+COUNTED:""} GROUP BY d`,from14);
    return new Map(rows.map(r=>[r.d,r]));
  };
  const revDays=await grouped("revenue_events");
  const regDays=await grouped("contacts");
  const dlDays=await grouped("download_events");
  const daily=[];
  for(let i=13;i>=0;i--){
    const d=new Date(today.getTime()-i*864e5),key=dayKey(d);
    daily.push({date:key,revenueNgn:revDays.get(key)?.total||0,
      newContacts:regDays.get(key)?.n||0,downloads:dlDays.get(key)?.n||0});
  }
  const from12=sqlT(new Date(Date.UTC(lagos.getUTCFullYear(),lagos.getUTCMonth()-11,1)-3600000));
  const revMonths=new Map((await all(
    `SELECT strftime('%Y-%m',created_at,'+1 hour') AS m,
            COALESCE(SUM(amount_ngn),0) AS total
     FROM revenue_events WHERE created_at>=? AND ${COUNTED} GROUP BY m`,from12)).map(r=>[r.m,r.total]));
  const monthly=[];
  for(let i=11;i>=0;i--){
    const m=new Date(Date.UTC(lagos.getUTCFullYear(),lagos.getUTCMonth()-i,1)-3600000);
    const key=new Date(m.getTime()+3600000).toISOString().slice(0,7);
    monthly.push({month:key,revenueNgn:revMonths.get(key)||0});
  }
  const recentPremium=await all(`SELECT p.phone,p.method,p.activated_at,c.name,c.city FROM premium p LEFT JOIN contacts c ON c.phone=p.phone ORDER BY p.activated_at DESC LIMIT 10`);
  const recentContacts=await all("SELECT name,phone,city,gender,created_at FROM contacts ORDER BY id DESC LIMIT 10");
  // Every phone with notifications on, in five groups that add up to all of them.
  Object.assign(counts,{pushOwner:0,pushWithApp:0,pushNoAppApple:0,pushNoApp:0,pushNobody:0});
  for(const r of await all(`SELECT CASE WHEN s.owner=1 OR s.phone=? THEN 'pushOwner' WHEN s.phone IS NULL THEN 'pushNobody'
      WHEN EXISTS (SELECT 1 FROM login_accounts a WHERE a.phone=s.phone AND a.app_counted_at IS NOT NULL) THEN 'pushWithApp'
      WHEN s.endpoint LIKE 'https://web.push.apple.com/%' THEN 'pushNoAppApple' ELSE 'pushNoApp' END AS k,COUNT(*) AS n
      FROM push_subscriptions s GROUP BY k`,OWNER_NUMBER))counts[r.k]=r.n;
  return {settings,premiumPriceNgn:price,revenue,byMethod,adByMethod,
    paystack:{payments:paystack.n||0,totalNgn:paystack.total||0},
    counts,states,tasks,ads,requests,daily,monthly,recentPremium,recentContacts,
    generatedAt:new Date().toISOString()};
}

// ---- Collected-revenue recording that survives mid-step failure ----
// Round-2 Issue 80: activation/approval commits first, revenue second;
// if revenue (or a later step) failed, the old code made the retry
// record nothing ("alreadyRecorded") and the collected money vanished
// from the ledger. Revenue is now keyed deterministically to the
// activation itself (premium.activation_id, assigned once), so a
// ticked retry inserts the row if absent and INSERT OR IGNORE makes
// a second success a no-op — exactly one row, whenever it lands.
// Only for an approved receipt (owner 2026-12-29): it always counts, at the price.
async function recordActivationRevenue(db,phone,amountNgn){
  try{await ensureRevenueTables(db);}catch(e){console.error("revenue ensure failed (continuing)",e);}
  let row=null;
  try{row=await db.prepare("SELECT method,activated_at,activation_id FROM premium WHERE phone=?")
    .bind(phone).first();}
  catch(e){row=await db.prepare("SELECT method,activated_at FROM premium WHERE phone=?")
    .bind(phone).first();}
  if(!row)return {recorded:false,skipped:"not-premium"};
  // Already-paid activations must never gain a second manual row:
  // Paystack/code sales recorded their own revenue (Issue 91 family),
  // and any premium revenue already tied to this activation window
  // (manual/request/task refs from before) means it is recorded.
  if(row.method==="paystack"||row.method==="code")
    return {recorded:false,skipped:row.method,alreadyRecorded:true};
  const existing=await db.prepare(
    // Money that came by Paystack at any later day is the same payment,
    // unless it was given back.
    `SELECT ref FROM revenue_events r WHERE kind='premium' AND ${COUNTED} AND phone=?
       AND created_at>=datetime(?,'-10 minutes')
       AND (created_at<=datetime(?,'+7 days') OR (method='paystack' AND NOT EXISTS(
         SELECT 1 FROM revenue_events x WHERE x.kind='premium-refund' AND x.phone=r.phone AND x.created_at>=r.created_at))) LIMIT 1`)
    .bind(phone,row.activated_at,row.activated_at).first();
  if(existing)return {recorded:false,alreadyRecorded:true,ref:existing.ref};
  let activationId=row.activation_id||null;
  if(!activationId){
    try{await db.prepare("ALTER TABLE premium ADD COLUMN activation_id TEXT").run();}catch(e){}
    activationId=hex(crypto.getRandomValues(new Uint8Array(12)));
    try{await db.prepare(
      "UPDATE premium SET activation_id=? WHERE phone=? AND (activation_id IS NULL OR activation_id='')")
      .bind(activationId,phone).run();
      const again=await db.prepare("SELECT activation_id FROM premium WHERE phone=?")
        .bind(phone).first();
      if(again?.activation_id)activationId=again.activation_id;
    }catch(e){activationId=null;}
  }
  const ref=`premium-approved:${phone}:${activationId||row.activated_at}`;
  const recorded=await recordRevenue(db,{ref,kind:"premium",method:"owner-approved",phone,amountNgn});
  return {recorded,alreadyRecorded:!recorded,ref};
}
// Sponsored approve tick (Issue 91): if Paystack already recorded this
// ad's payment, Diana's tick is the same money — record nothing.
// Extend ticks are new money for a new period and always record.
async function recordSponsoredApproveRevenue(db,ad,pay){
  if(!pay.collected)return {recorded:false};
  try{await ensureRevenueTables(db);}catch(e){console.error("revenue ensure failed (continuing)",e);}
  if(ad.paid&&ad.payment_method==="paystack")
    return {recorded:false,skipped:"paystack",alreadyRecorded:true};
  const existing=await db.prepare(
    "SELECT ref FROM revenue_events WHERE kind='sponsored' AND ad_id=? AND method='paystack' LIMIT 1")
    .bind(ad.id).first();
  if(existing)return {recorded:false,skipped:"paystack",alreadyRecorded:true,ref:existing.ref};
  const recorded=await recordRevenue(db,{ref:`sponsored:${ad.id}`,kind:"sponsored",
    method:ad.payment_method||"collected",phone:ad.phone,adId:ad.id,amountNgn:pay.amountNgn});
  return {recorded,alreadyRecorded:!recorded};
}
// Issue 92 (admin side): a task proof is decidable only once its bytes
// are actually stored. The upload inserts the pending row before the
// R2 put / D1 chunk batch finishes, so approving on sight of the row
// could grant Premium for a video Diana never saw, and the finishing
// upload would then orphan the private recording after "deletion".
async function proofStored(env,sub){
  if(sub.proof_deleted)return false;
  try{
    if(sub.storage==="r2"){
      if(!env.PROOFS||!sub.r2_key)return false;
      if(typeof env.PROOFS.head==="function")return !!(await env.PROOFS.head(sub.r2_key));
      return !!(await env.PROOFS.get(sub.r2_key));
    }
    const r=await env.DB.prepare(
      "SELECT COUNT(*) AS n,COALESCE(SUM(length(data)),0) AS bytes FROM task_chunks WHERE sub_id=?")
      .bind(sub.id).first();
    return (r?.n||0)>0&&(!sub.size||(r?.bytes||0)>=sub.size);
  }catch(e){return false;}
}
// What the owner types when something is rejected: one line for that one member.
export const REASON_MAX=200;
export function rejectReason(raw){
  const text=String(raw??"").replace(/[\u0000-\u001f\u007f\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g," ").replace(/\s+/g," ").trim();
  return [...text].length>REASON_MAX?{error:"Make the reason shorter: "+REASON_MAX+" letters or less."}:{text};
}
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  // Issue 101 (admin side): reject oversized bodies before parsing.
  // 1MB still fits a 500-contact import / 5,000-number removal list.
  const got=await parseJsonCapped(request,1000000);
  if(got.error)return json({error:got.error},got.status);
  const body=got.body;
  if(!plainObject(body))return json({error:"bad json"},400);
  try{
    // Login/setup/unlock-link take the fast path (auth tables only).
    // Panel actions authenticate FIRST, then ensure schema in
    // parallel best-effort (ensurePanelSchema below).
    if(body.action==="setup"){
      await ensureAdminAuth(env.DB);
      if(!env.SEND_SECRET||request.headers.get("x-send-secret")!==env.SEND_SECRET)return json({error:"unauthorized"},401);
      // Issue 68: when the Cloudflare secret PIN is set it wins at
      // login, so setup must refuse exactly like change-code instead
      // of reporting success for a D1 code that will never work (and
      // burning one of Diana's 2 trials when she tries it).
      if(env.ADMIN_KEY||env.ADMIN_CODE)return json({error:"Admin PIN is set in Cloudflare secret ADMIN_KEY. Change it there (Pages > Settings > Variables and secrets), then redeploy."},400);
      const code=String(body.newCode||"").trim();
      if(!PIN_RE.test(code))return json({error:"The PIN must be exactly 6 digits."},400);
      await setCode(env.DB,code);
      await env.DB.prepare("DELETE FROM admin_sessions").run();
      return json({ok:true});
    }
    if(body.action==="logout"){
      // "Log out" ends this session on the server too, and this phone is no
      // longer the owner's phone until the PIN is typed again.
      const t=request.headers.get("x-admin-token")||"";
      if(!t||!(await authed(env,request)))return json({error:"login first"},401);
      await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash=?").bind(await sha(t)).run();
      for(const k of new Set([body.deviceToken,...deviceTokensFromCookie(request)].filter(k=>/^[0-9a-f]{64}$/.test(String(k||"")))))
        await env.DB.prepare("DELETE FROM device_tokens WHERE phone=? AND token_hash=?").bind(OWNER_NUMBER,await sha256Hex(k)).run().catch(()=>{});
      const resp=json({ok:true});
      for(const c of ["tbc-admin-session","tbc-owner-device-token"])
        resp.headers.append("set-cookie",`${c}=; Max-Age=0; Path=/; SameSite=Lax; Secure; HttpOnly`);
      return resp;
    }
    if(body.action==="unlock-link"){ // Diana only: secure link from email/push alert
      // Issue 96: only an ADMIN ban token works here; an activation
      // token is refused unconsumed, never "you can log in now".
      const r=await useUnlockToken(env,body.token,"admin");
      return r.ok?json({ok:true,kind:r.kind,message:"All Admin bans lifted ✅ You can log in now."})
        :json({error:"link expired, already used, or not an admin unlock link"},403);
    }
    if(body.action==="pin-length"){ // only tells the box how many digits to take
      let six=/^\d{6}$/.test(cfPin(env));
      try{if(await ownPin(env))six=true;}catch(e){}
      return json({ok:true,length:six?6:8});
    }
    if(body.action==="login"){
      // Auth tables only, and even that is best-effort when the PIN
      // secret is set: checkCode then needs no D1 read, and a failed
      // session insert falls back to the signed session below. A D1
      // hiccup must never turn Diana's correct PIN into "server error"
      // (2026-12-27). Without a secret the D1 hash is the PIN check,
      // so a failure there still surfaces as a clear retry message.
      try{await ensureAdminAuth(env.DB);}
      catch(e){console.error("admin login ensureAuth failed",e);
        if(!(env.ADMIN_KEY||env.ADMIN_CODE))throw e;}
      // Ban check is anti-guessing, not the credential: if D1 cannot
      // answer it, the PIN itself is still checked exactly as before
      // and a wrong PIN still tries to record the fail below.
      // One try at a time per phone: the count is taken BEFORE the PIN is
      // looked at, so 50 tries sent together are still counted one by one.
      const tryKeys=await tryKeysFor(request,body.deviceId);let dbDown=false;
      try{if(!(await reserveTry(env,tryKeys)))
        return json({error:"One moment — another try is still being checked. No trial was used."},429);}
      catch(e){dbDown=true;console.error("admin login reserve failed",e);}
      const done=async r=>{await releaseTry(env,tryKeys).catch(()=>{});return r;};
      let st={locked:false};
      // The owner's own phone (it holds the owner key) keeps its own trials
      // when strangers have closed the connection or the whole Admin login.
      const trusted=!!(await hasAnyDeviceToken(env.DB,OWNER_NUMBER,[request.headers.get("x-device-token"),...deviceTokensFromCookie(request)]).catch(()=>""));
      try{st=await securityStatus(env,request,"admin",body.deviceId,trusted);}
      catch(e){dbDown=true;console.error("admin login securityStatus failed",e);}
      if(st.locked)return done(json({error:st.global
        ?"Admin login is closed for a while after too many wrong trials from many devices. Owner: open the unlock link sent to your email or notifications."
        :"Admin locked for 24 hours after 3 wrong trials. Owner: open the unlock link sent to your email or notifications.",
        lockedUntil:st.until,global:!!st.global},429));
      const code=String(body.code||"").trim();
      if(!code)return done(json({error:"Enter your PIN first"},400)); // empty = no trial used
      if(dbDown&&memoryBlocked(tryKeys))
        return json({error:"Too many wrong tries. Wait and try again."},429);
      if(!(await checkCode(env,code))){
        memoryFail(tryKeys);
        let f={triesLeft:TRIALS-1,locked:false,globalLocked:false};
        try{f=await recordFail(env,request,"admin",body.deviceId,undefined,trusted);}
        catch(e){console.error("admin login recordFail failed",e);}
        return done(json({error:f.globalLocked
          ?"Wrong PIN. Too many wrong trials from many devices — Admin is closed for a while. The owner has been sent an unlock link."
          :f.locked?"Wrong PIN. Admin is now locked for 24 hours. The owner has been sent an unlock link."
          :f.triesLeft===1?"Wrong PIN. 1 trial left — one more wrong trial locks Admin for 24 hours."
          :"Wrong PIN. "+f.triesLeft+" trials left.",
          triesLeft:f.triesLeft,locked:f.locked,global:!!f.globalLocked},401));
      }
      // PIN is correct from here: cleanup writes are best-effort and
      // the session insert retries once, then falls back to the
      // signed session — unlock itself must not fail on D1 writes.
      memoryClear(tryKeys);
      try{await clearFails(env,request,"admin",body.deviceId);}catch(e){console.error("admin login clearFails failed",e);}
      try{await env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at<datetime('now')").run();}catch(e){}
      let token=hex(crypto.getRandomValues(new Uint8Array(32)));
      const exp=new Date(Date.now()+12*3600000).toISOString().slice(0,19).replace("T"," ");
      try{
        await env.DB.prepare("INSERT INTO admin_sessions (token_hash,expires_at) VALUES (?,?)").bind(await sha(token),exp).run();
      }catch(e){
        console.error("admin login session insert failed, retrying",e);
        try{
          await new Promise(r=>setTimeout(r,300));
          await env.DB.prepare("INSERT INTO admin_sessions (token_hash,expires_at) VALUES (?,?)").bind(await sha(token),exp).run();
        }catch(e2){
          console.error("admin login session insert failed twice",e2);
          const signed=await signedAdminSessionToken(env);
          if(!signed)throw e2;
          token=signed;
        }
      }
      // Diana's own phone: admin unlock silently issues her secure
      // device token (+ proof code if missing) so her profile picture
      // upload is automatic — never a proof prompt (2026-12-26).
      const OWNER="+2347069260719";
      let ownerProof=null,deviceToken=null;
      try{if(await isPremium(env.DB,OWNER))ownerProof=await ensureProofCode(env.DB,OWNER);}catch(e){}
      try{deviceToken=await issueDeviceToken(env.DB,OWNER);}catch(e){}
      const resp=json({ok:true,token,ownerPhone:OWNER,ownerProof,deviceToken});
      // Admin-session cookie: owner download proof even if the device
      // token was pruned/partitioned (generic download error fix).
      const cookies=[`tbc-admin-session=${token}; Max-Age=43200; Path=/; SameSite=Lax; Secure; HttpOnly`];
      if(deviceToken)cookies.push(ownerDeviceCookie(deviceToken));
      for(const c of cookies)resp.headers.append("set-cookie",c);
      return done(resp);
    }
    if(body.action==="import-contacts"){ // owner bulk import (Diana's VCF): send-secret or admin session only
      const okSecret=env.SEND_SECRET&&request.headers.get("x-send-secret")===env.SEND_SECRET;
      if(!okSecret&&!(await authed(env,request)))return json({error:"unauthorized"},401);
      await ensurePanelSchema(env.DB);
      // Issue 69: never silently slice. Report total sent vs processed
      // and flag truncation so the caller re-sends the rest in chunks.
      const sent=Array.isArray(body.contacts)?body.contacts:[];
      const list=sent.slice(0,500);
      if(!list.length)return json({error:"no contacts"},400);
      // Release time is explicit or now — never a hard-coded past date
      // that bypasses the free-drop wait and vanishes from analytics.
      // Diana can pass releaseAt (past) when an import must be
      // downloadable immediately; the receipt states what was used.
      let releaseAt=null;
      if(body.releaseAt!=null&&body.releaseAt!==""){
        const d=new Date(String(body.releaseAt).replace(" ","T")+
          (/(Z|[+-]\d\d:?\d\d)$/.test(String(body.releaseAt))?"":"Z"));
        if(isNaN(d))return json({error:"bad releaseAt"},400);
        releaseAt=d.toISOString().slice(0,19).replace("T"," ");
      }
      // State/gender unknown for imported file: city 'Unknown', gender NULL.
      // All-download includes them; Premium state/gender filters honestly exclude unknown.
      const valid=[];let invalid=0;const seen=new Set();let duplicateInList=0;
      for(const c of list){
        const phone=normalizePhone(c&&c.phone);
        let name=String((c&&c.name)||"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,80);
        if(!phone||!looksReal(phone)||!name){invalid++;continue;}
        if(seen.has(phone)){duplicateInList++;continue;}
        seen.add(phone);
        valid.push({phone,name:contactName(name,phone,false)});
      }
      // Classify existing rows first so the receipt can say inserted /
      // updated / ignored honestly. A name correction updates only a
      // previous import placeholder (Unknown city, no gender); a
      // self-registered member's own name is never overwritten.
      const existing=new Map();
      for(const part of chunks(valid.map(v=>v.phone),100)){
        if(!part.length)continue;
        const {results}=await env.DB.prepare(
          `SELECT phone,name,city,gender FROM contacts WHERE phone IN (${inList(part)})`)
          .bind(...part).all();
        for(const r of results)existing.set(r.phone,r);
      }
      const stmts=[];let inserted=0,updated=0,ignored=0;
      for(const v of valid){
        const ex=existing.get(v.phone);
        if(!ex){inserted++;
          stmts.push(releaseAt
            ?env.DB.prepare("INSERT OR IGNORE INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,NULL,?)").bind(v.name,v.phone,"Unknown",releaseAt)
            :env.DB.prepare("INSERT OR IGNORE INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,NULL,datetime('now'))").bind(v.name,v.phone,"Unknown"));
        }else if(ex.city==="Unknown"&&!ex.gender&&ex.name!==v.name){updated++;
          stmts.push(env.DB.prepare("UPDATE contacts SET name=? WHERE phone=? AND city='Unknown' AND gender IS NULL").bind(v.name,v.phone));
        }else ignored++;
      }
      if(stmts.length)await env.DB.batch(stmts);
      return json({ok:true,received:sent.length,totalSent:sent.length,
        processed:list.length,truncated:sent.length>list.length,
        inserted,updated,ignored,duplicates:updated+ignored,
        duplicateInList,invalid,releaseAt:releaseAt||"now"});
    }
    const ownerSecret=env.SEND_SECRET&&request.headers.get("x-send-secret")===env.SEND_SECRET;
    if(!(await authed(env,request))&&!(ownerSecret&&["remove-contacts","search-contacts"].includes(body.action)))
      return json({error:"login first"},401);
    await ensurePanelSchema(env.DB);

    if(body.action==="analytics"){
      return json({ok:true,analytics:await analytics(env,body.fresh===true)});}
    if(body.action==="settings-get"){return json({ok:true,settings:await getSettings(env.DB),states:STATES,
      sponsoredCfg:await sponsoredSettings(env.DB),
      // Issue 68 improvement: where the PIN lives (never its value), so
      // the panel can point Diana at Cloudflare vs the change form.
      pinSource:await ownPin(env).catch(()=>null)?"admin":cfPin(env)?"cloudflare-secret":"database",
      pinOk:!!(await ownPin(env).catch(()=>null))||PIN_RE.test(cfPin(env))});}
    if(body.action==="settings-save"){
      // Issue 79: a string/array patch must 400, not silently rewrite
      // current settings and report ok.
      if(!plainObject(body.settings))return json({error:"settings must be an object"},400);
      try{const settings=await saveSettings(env.DB,body.settings);
        return json({ok:true,settings});}catch(e){return json({error:e.message},400);}
    }
    if(body.action==="members"){
      // Issue 71: escaped LIKE, local-format phone search, total +
      // truncated + offset paging instead of a silent 200 cap.
      const pats=searchPatterns(body.query);
      const FILTERS={premium:"AND p.phone IS NOT NULL",free:"AND p.phone IS NULL",
        login:"AND a.phone IS NOT NULL AND p.phone IS NULL",before:"AND b.phone IS NOT NULL AND p.phone IS NULL",
        noapp:"AND a.no_app_at IS NOT NULL",app:"AND a.app_counted_at IS NOT NULL"};
      const where=Object.hasOwn(FILTERS,body.filter)?FILTERS[body.filter]:"";
      const from="FROM contacts c LEFT JOIN premium p ON p.phone=c.phone LEFT JOIN login_accounts a ON a.phone=c.phone LEFT JOIN premium_before_login b ON b.phone=c.phone";
      const like=pats.map(()=>
        "(c.name LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\' OR c.city LIKE ? ESCAPE '\\')").join(" OR ");
      const binds=pats.flatMap(q=>[q,q,q]);
      const {limit,offset}=pageOf(body,200,500);
      const [totalRow,{results}]=await Promise.all([
        env.DB.prepare(
          `SELECT COUNT(*) AS n ${from}
           WHERE (${like}) ${where}`).bind(...binds).first(),
        env.DB.prepare(
          `SELECT c.name,c.phone,c.city,c.gender,c.created_at,p.method,p.activated_at,
             (a.phone IS NOT NULL) AS has_login,(b.phone IS NOT NULL) AS was_verified,
             (a.locked_until>datetime('now')) AS pin_locked,
             (a.app_counted_at IS NOT NULL) AS has_app,(a.no_app_at IS NOT NULL) AS let_in,
             CASE WHEN a.old_name<>c.name THEN a.old_name END AS old_name
           ${from}
           WHERE (${like}) ${where}
           ORDER BY c.id DESC LIMIT ? OFFSET ?`).bind(...binds,limit,offset).all()]);
      const total=totalRow?.n||0;
      // The same name without its emoji is not another person.
      for(const m of results)if(m.old_name&&contactName(m.old_name,m.phone,false)===contactName(m.name,m.phone,false))m.old_name=null;
      return json({ok:true,members:results,total,limit,offset,
        truncated:offset+results.length<total});
    }
    if(body.action==="reset-pin"){
      // Somebody forgot the PIN, or a stranger took the number. The owner
      // gets a new PIN once and sends it to that number on WhatsApp; every
      // phone that was logged in with it is out.
      const phone=normalizePhone(body.phone);
      const pin=phone&&phone!==OWNER_NUMBER?await resetPin(env.DB,phone):null;
      return pin?json({ok:true,phone,pin}):json({error:"This number has no login yet."},404);
    }
    if(body.action==="let-in"){
      // Only the owner, one person at a time: this phone can not add the app.
      const phone=normalizePhone(body.phone);
      if(typeof body.on!=="boolean")return json({error:"on must be true or false"},400);
      return phone&&await letInWithoutApp(env.DB,phone,body.on)?json({ok:true,phone,letIn:body.on}):json({error:"This number has no login yet."},404);
    }
    if(body.action==="spotlight"||body.action==="spotlight-next"||body.action==="spotlight-choose"){
      // Premium of the day: who it is, the next one in the line instead, or
      // the one the owner chose, now or for the next turn (phone "" = nobody).
      if(body.action==="spotlight-next")await skipToday(env);
      if(body.action==="spotlight-choose"){
        const phone=normalizePhone(body.phone);
        if((body.when!=="now"&&body.when!=="next")||(!phone&&body.phone!=="")||!await chooseMember(env,phone,body.when))
          return json({error:"Choose a Premium member from the list."},400);
      }
      return json({ok:true,...await spotlightAdmin(env)});
    }
    if(body.action==="edit-contact"){
      // The owner corrects a saved name, state or gender. The number stays.
      const phone=normalizePhone(body.phone);
      if(!phone)return json({error:"bad phone"},400);
      const cur=await env.DB.prepare("SELECT name,city,gender FROM contacts WHERE phone=?").bind(phone).first();
      if(!cur)return json({error:"This number is not saved on the site."},404);
      const name=body.name===undefined?null:cleanNameBase(body.name);
      const city=body.city===undefined?null:String(body.city).trim();
      const gender=body.gender===undefined?null:String(body.gender).toLowerCase();
      if(name===""||(name!==null&&phone===OWNER_NUMBER))return json({error:"Write a name."},400);
      if(city!==null&&!STATES.includes(city))return json({error:"Choose a state."},400);
      if(gender!==null&&!["male","female"].includes(gender))return json({error:"Choose Male or Female."},400);
      await env.DB.prepare("UPDATE contacts SET name=COALESCE(?,name),city=COALESCE(?,city),gender=COALESCE(?,gender) WHERE phone=?")
        .bind(name===null?null:contactName(name,phone,false),city,gender,phone).run();
      return json({ok:true,contact:await env.DB.prepare("SELECT name,phone,city,gender FROM contacts WHERE phone=?").bind(phone).first()});
    }
    if(body.action==="push-diagnostics"){
      // Table/columns ensured once by ensureAdmin (Issue 100).
      const {results}=await env.DB.prepare("SELECT endpoint,phone,owner,created_at,last_seen FROM push_subscriptions ORDER BY created_at").all();
      return json({ok:true,configured:!!(env.VAPID_PUBLIC_KEY&&env.VAPID_PRIVATE_KEY),
        subscriptions:results.map(r=>({host:(()=>{try{return new URL(r.endpoint).host}catch{return "bad"}})(),
          tagged:!!r.phone,owner:!!r.owner||r.phone==="+2347069260719",createdAt:r.created_at,lastSeen:r.last_seen||null}))});
    }
    // The Notifications tab: the owner's last messages and what goes out by itself.
    if(["notes","broadcast-delete","auto-save","auto-delete"].includes(body.action)){
      const settings=await getSettings(env.DB);let id=null;
      if(body.action==="broadcast-delete"){ // out of the list; nothing more goes out of it either
        if(!/^admin-broadcast:/.test(String(body.key||"")))return json({error:"This message is not there any more."},400);
        await env.DB.prepare("DELETE FROM notify_events WHERE event_key=?").bind(body.key).run();
      }
      if(body.action==="auto-delete"&&!(await deleteAuto(env.DB,body.id)))return json({error:"This message is not there any more."},404);
      if(body.action==="auto-save"){
        if(!plainObject(body.item))return json({error:"Nothing to save"},400);
        try{id=await saveAuto(env.DB,settings,body.item);}catch(e){if(!e.user)throw e;return json({error:e.message},400);}
      }
      const [{results:messages},auto,last]=await Promise.all([
        env.DB.prepare("SELECT event_key AS key,body,audience,sent,created_at FROM notify_events WHERE event_key LIKE 'admin-broadcast:%' ORDER BY created_at DESC LIMIT 20").all(),
        autoMessages(env.DB,settings),lastSent(env.DB)]);
      const {own,...built}=auto;
      return json({ok:true,id,messages,auto:[...Object.values(built),...own].map(m=>({...m,last:last[m.id]||null})),
        drop:{days:settings.dropDays,hour:settings.dropHourLagos}});
    }
    if(body.action==="broadcast-push"){
      const text=String(body.text||"").trim().slice(0,180);
      if(!text)return json({error:"Write the notification first"},400);
      // LOCKED (owner 2026-12-28): to everybody, only Premium, or only who is not
      // Premium. A group this server does not know is never "everybody".
      const audience=body.audience===undefined?(body.premiumOnly?"premium":"all"):body.audience;
      if(!["all","premium","free"].includes(audience))return json({error:"Choose who gets it"},400);
      const j=await notifyBroadcast(env,{key:`admin-broadcast:${Date.now()}:${Math.random().toString(36).slice(2,8)}`,
        audience,body:text,url:"/"});
      if(j.error)return json({error:j.error},502);
      if(j.configured===false)return json({error:"Notifications are not set up: the push keys are missing in Cloudflare.",configured:false},503);
      return json({ok:true,sent:j.sent||0,failed:j.failedCount||0,left:j.left||0,queuedRetry:!!((j.failed||j.more)&&!j.exhausted),removed:j.removed||0,subscriptions:j.subscriptions||0,statuses:j.statuses||[]});
    }
    if(body.action==="list"){
      // Issue 72: badge counts come from COUNT(*) queries, every list
      // is capped with its true total reported — the badge must not
      // undercount exactly when Diana is busiest, and the response
      // must not grow without bound. proof_code is deterministic
      // (earliest live code), never an arbitrary LIMIT 1 pick.
      // "Show more" asks for the next 200 of one list (part + offset).
      const PARTS=["premium","pending","taskQueue","sponsoredQueue","sponsoredLive","reviews"];
      if(body.part!==undefined&&!PARTS.includes(body.part))return json({error:"bad part"},400);
      const from=k=>body.part===k?Math.max(0,Math.floor(+body.offset)||0):0;
      const CAP=200;
      await sweepExpired(env); // clean first, then count
      const count=async(sql,...b)=>(await env.DB.prepare(sql).bind(...b).first())?.n||0;
      // Parallel waves (2026-12-27): ~17 sequential D1 round-trips
      // made the panel crawl and any hiccup killed it. Same queries,
      // same order semantics (sweep still before sponsored lists).
      const all=async(sql,...b)=>(await env.DB.prepare(sql).bind(...b).all()).results;
      const [totPremium,totPending,totTask,totSponQ,totSponLive,totReviews,totNewReviews,
        results,codes,contacts,pending,taskQueue]=await Promise.all([
        count("SELECT COUNT(*) AS n FROM premium"),
        count("SELECT COUNT(*) AS n FROM premium_requests WHERE status='pending'"),
        count("SELECT COUNT(*) AS n FROM task_submissions WHERE status='pending'"),
        count("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='pending'"),
        count("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'"),
        count("SELECT COUNT(*) AS n FROM reviews"),
        count("SELECT COUNT(*) AS n FROM reviews WHERE status='new'"),
        all(`SELECT p.phone,p.method,p.activated_at,c.name,c.city,c.gender,
           (SELECT code FROM premium_codes WHERE used_by=p.phone AND COALESCE(revoked,0)=0
            ORDER BY created_at ASC,code ASC LIMIT 1) AS proof_code
         FROM premium p LEFT JOIN contacts c ON c.phone=p.phone
         ORDER BY p.activated_at DESC,p.phone LIMIT ? OFFSET ?`,CAP,from("premium")),
        // Issue 70: revoked unused codes are not usable codes.
        count("SELECT COUNT(*) AS n FROM premium_codes WHERE used_by IS NULL AND COALESCE(revoked,0)=0"),
        count("SELECT COUNT(*) AS n FROM contacts"),
        all(`SELECT r.id,r.phone,r.created_at,c.name,c.city,c.gender,(r.proof_data IS NOT NULL) AS has_proof FROM premium_requests r
         LEFT JOIN contacts c ON c.phone=r.phone WHERE r.status='pending'
         ORDER BY r.created_at ASC,r.id LIMIT ? OFFSET ?`,CAP,from("pending")),
        all(`SELECT t.id,t.phone,t.kind,t.mime,t.size,t.proof_count,t.created_at,t.started_at,c.name,c.city,c.gender,
           CASE WHEN t.storage='r2' AND t.r2_key IS NOT NULL THEN 1
                WHEN EXISTS(SELECT 1 FROM task_chunks ch WHERE ch.sub_id=t.id) THEN 1
                ELSE 0 END AS proof_stored,f.id AS first_id,f.proof_count AS first_count,f.created_at AS first_at
         FROM task_submissions t LEFT JOIN task_checks k ON k.again_id=t.id AND k.state='sent' LEFT JOIN task_submissions f ON f.id=k.first_id AND f.proof_deleted=0
         LEFT JOIN contacts c ON c.phone=t.phone WHERE t.status='pending'
         ORDER BY t.created_at ASC,t.id LIMIT ? OFFSET ?`,CAP,from("taskQueue"))]);
      const totals={premium:totPremium,pending:totPending,taskQueue:totTask,
        sponsoredQueue:totSponQ,sponsoredLive:totSponLive,
        reviews:totReviews,newReviews:totNewReviews};
      const [sponsoredQueue,sponsoredLive,sponsoredCfg,reviews,security,proofDeleteFailed]=
        await Promise.all([
        all(`SELECT a.id,a.phone,a.business,a.ad_text,a.paid,a.payment_method,a.price_ngn,a.days,a.created_at,c.name,c.city,
           (a.image_data IS NOT NULL) AS has_image
         FROM sponsored_ads a LEFT JOIN contacts c ON c.phone=a.phone
         WHERE a.status='pending' ORDER BY a.created_at ASC,a.id LIMIT ? OFFSET ?`,CAP,from("sponsoredQueue")),
        all(`SELECT a.id,a.phone,a.business,a.ad_text,a.paid,a.payment_method,a.price_ngn,a.days,a.starts_at,a.ends_at,c.name,c.city,
           (a.image_data IS NOT NULL) AS has_image
         FROM sponsored_ads a LEFT JOIN contacts c ON c.phone=a.phone
         WHERE a.status='live' ORDER BY a.ends_at ASC,a.id LIMIT ? OFFSET ?`,CAP,from("sponsoredLive")),
        sponsoredSettings(env.DB),
        all(`SELECT r.id,r.rating,r.category,r.message,r.name,r.phone,r.status,r.created_at,c.city,
           EXISTS(SELECT 1 FROM premium p WHERE p.phone=r.phone) AS is_premium
         FROM reviews r LEFT JOIN contacts c ON c.phone=r.phone
         ORDER BY (r.status='new') DESC, (r.category='complaint' AND r.status<>'done') DESC, r.id DESC LIMIT ? OFFSET ?`,CAP,from("reviews")),
        securityOverview(env.DB),
        // Decided proofs whose private screenshots could not be deleted yet
        // (Issue 90): visible here with a retry action, never silent.
        all("SELECT id,phone,status,proof_delete_error,decided_at FROM task_submissions WHERE status NOT IN ('pending','uploading') AND COALESCE(proof_deleted,0)=0 AND proof_delete_error IS NOT NULL ORDER BY id DESC LIMIT 50")]);
      const truncated={
        premium:from("premium")+results.length<totals.premium,
        pending:from("pending")+pending.length<totals.pending,
        taskQueue:from("taskQueue")+taskQueue.length<totals.taskQueue,
        sponsoredQueue:from("sponsoredQueue")+sponsoredQueue.length<totals.sponsoredQueue,
        sponsoredLive:from("sponsoredLive")+sponsoredLive.length<totals.sponsoredLive,
        reviews:from("reviews")+reviews.length<totals.reviews};
      // Premium by task that still has to send the 24-hour screenshot.
      const taskChecks=await all(`SELECT k.phone,c.name,datetime(k.approved_at,'+24 hours') AS opens_at,datetime(k.opened_at,'+24 hours') AS ends_at FROM task_checks k
        LEFT JOIN contacts c ON c.phone=k.phone WHERE k.state='wait' ORDER BY k.approved_at LIMIT 100`);
      return json({premium:results,pending,taskQueue,taskChecks,sponsoredQueue,sponsoredLive,sponsoredCfg,sponsoredOpen:(await getSettings(env.DB)).sponsoredOpen,reviews,
        newReviews:totals.newReviews,totals,truncated,
        pendingCount:totals.pending+totals.taskQueue+totals.sponsoredQueue+totals.newReviews,
        pinOk:!!(await ownPin(env).catch(()=>null))||PIN_RE.test(cfPin(env)),
        unusedCodes:codes,totalContacts:contacts,security,proofDeleteFailed});
    }
    if(body.action==="activate"||body.action==="deactivate"){
      const phone=normalizePhone(body.phone);
      if(!phone)return json({error:"bad phone"},400);
      if(body.action==="activate"){
        // Given by hand: free, never in the money. Who paid is approved by the receipt.
        const refused=await noLoginYet(env.DB,phone);if(refused)return refused;
        const saved=await env.DB.prepare("SELECT name FROM contacts WHERE phone=?").bind(phone).first();
        const note=await activatePremiumAndNotify(env,phone,"owner-admin");
        await ensureProofCode(env.DB,phone);
        await env.DB.prepare("UPDATE premium_requests SET status='approved',decided_at=datetime('now'),proof_data=NULL WHERE phone=? AND status='pending'").bind(phone).run();
        return json({ok:true,phone,name:saved?.name||null,premium:true,revenueRecorded:false,...note});
      }
      const del=await env.DB.prepare("DELETE FROM premium WHERE phone=?").bind(phone).run();
      await ensureSponsoredTables(env.DB);
      const adsOff=await env.DB.prepare("UPDATE sponsored_ads SET status='removed',decided_at=datetime('now') WHERE phone=? AND status IN ('live','pending') RETURNING id").bind(phone).all().catch(()=>({results:[]}));
      await revokeCodes(env.DB,phone); // old proof cannot reactivate (Issue 80)
      await ensureTaskTables(env.DB);await closeCheck(env,phone,"ended");
      await env.DB.prepare("UPDATE premium_requests SET status='rejected',decided_at=datetime('now'),proof_data=NULL WHERE phone=? AND status='pending'").bind(phone).run().catch(()=>{});
      return json({ok:true,phone,premium:false,adsRemoved:adsOff.results.length,applied:!!(del.meta&&del.meta.changes>0)});
    }
    if(body.action==="approve"||body.action==="reject"){
      const phone=normalizePhone(body.phone);
      if(!phone)return json({error:"bad phone"},400);
      let note=null;
      const alreadyPremium=await isPremium(env.DB,phone);
      if(body.action==="reject"&&alreadyPremium){
        // Stale queue entry for a paying member (Issue 94): close it
        // quietly, never tell them they are not Premium.
        await env.DB.prepare("UPDATE premium_requests SET status='approved',decided_at=datetime('now'),proof_data=NULL WHERE phone=? AND status='pending'").bind(phone).run();
        const left0=await env.DB.prepare("SELECT COUNT(*) AS n FROM premium_requests WHERE status='pending'").first();
        return json({ok:true,phone,premium:true,alreadyPremium:true,pendingCount:left0?.n??0});
      }
      const why=rejectReason(body.reason);if(why.error)return json({error:why.error},400);
      let rev={recorded:false};
      if(body.action==="approve"){
        const refused=await noLoginYet(env.DB,phone);if(refused)return refused;
        note=await activatePremiumAndNotify(env,phone,"owner-approved");
        // Keyed to the activation (Issue 80): a retry after a mid-step failure
        // completes the ledger exactly once, a second tap counts nothing.
        const price=(await getSettings(env.DB)).premiumPriceNgn;
        rev={...await recordActivationRevenue(env.DB,phone,price),amountNgn:price};
        await ensureProofCode(env.DB,phone);}
      const reqId=(await env.DB.prepare("SELECT id FROM premium_requests WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(phone).first())?.id;
      if(body.action==="reject"&&!reqId)return json({error:"not waiting"},409); // already decided: no second message
      await env.DB.prepare("UPDATE premium_requests SET status=?,reason=?,decided_at=datetime('now'),proof_data=NULL WHERE phone=? AND status='pending'")
        .bind(body.action==="approve"?"approved":"rejected",body.action==="reject"&&why.text||null,phone).run();
      if(body.action==="reject")note={pushSent:await notifyUserEvent(env,phone,
        "Payment not approved yet ❌\n"+(why.text?"Reason: "+why.text+"\n":"")+"Upload a clear receipt screenshot on the site, or earn Premium free by task.","/#premium",`premium-reject:${reqId}`)};
      const left=await env.DB.prepare("SELECT COUNT(*) AS n FROM premium_requests WHERE status='pending'").first();
      return json({ok:true,phone,premium:body.action==="approve",pendingCount:left?.n??0,
        revenueRecorded:rev.recorded,...(rev.recorded?{amountNgn:rev.amountNgn}:{}),
        alreadyRecorded:!!rev.alreadyRecorded,
        ...(rev.skipped?{revenueSkipped:rev.skipped}:{}),...(note||{})});
    }
    if(body.action==="premium-proof"){ // Diana views the transfer receipt
      const r=await env.DB.prepare("SELECT status,proof_mime,proof_data FROM premium_requests WHERE id=?").bind(+body.id||0).first();
      if(!r||!r.proof_data)return json({error:"no receipt on this request"},404);
      if(r.status!=="pending")return json({error:"proof already decided"},409);
      const SAFE={"image/jpeg":"jpg","image/png":"png","image/webp":"webp"};
      const mime=String(r.proof_mime||"").toLowerCase();const ext=SAFE[mime];
      const bytes=r.proof_data instanceof Uint8Array?r.proof_data:new Uint8Array(r.proof_data);
      return new Response(bytes,{headers:{
        "content-type":ext?mime:"application/octet-stream",
        "cache-control":"no-store","x-content-type-options":"nosniff",
        "content-disposition":ext?`inline; filename="receipt.${ext}"`:'attachment; filename="receipt.bin"',
        "content-security-policy":"sandbox"}});
    }
    if(body.action==="task-proof"){ // Diana views the private screenshots (legacy: old video)
      const sub=await env.DB.prepare("SELECT * FROM task_submissions WHERE id=?").bind(+body.id||0).first();
      if(!sub)return json({error:"not found"},404);
      // The first screenshots stay to be seen until the 24-hour check is over.
      const kept=sub.status==="approved"&&await env.DB.prepare("SELECT 1 AS x FROM task_checks WHERE first_id=? AND state IN ('wait','sent')").bind(sub.id).first();
      if(sub.status!=="pending"&&!kept)return json({error:sub.status==="uploading"?"proof still uploading":"proof already decided"},409);
      const bytes=await readProof(env,sub);
      if(!bytes)return json({error:"proof file gone (already decided)"},410);
      // Whitelisted type only + nosniff (Issue 103): crafted bytes can
      // never be sniffed/rendered as markup on this origin.
      const mime=String(sub.mime||"").toLowerCase();
      if(mime===PROOF_MIME){
        const items=unpackScreenshots(bytes);
        if(!items)return json({error:"screenshot proof unreadable"},410);
        const idx=Number(body.index);
        if(!Number.isInteger(idx)||idx<0||idx>=items.length)
          return json({error:"choose a screenshot",proofCount:items.length},400);
        const it=items[idx];
        const ext=it.mime==="image/jpeg"?"jpg":it.mime.slice(6);
        return new Response(it.bytes,{headers:{
          "content-type":it.mime,"cache-control":"no-store",
          "x-content-type-options":"nosniff",
          "content-disposition":`inline; filename="task-screenshot-${idx+1}.${ext}"`,
          "content-security-policy":"sandbox"}});
      }
      // Legacy pending screen-record proof from before screenshots-only:
      // still viewable so Diana can decide it; deleted after decision.
      const SAFE={"video/mp4":"mp4","video/quicktime":"mov","video/webm":"webm","video/x-m4v":"m4v"};
      const ext=SAFE[mime];
      return new Response(bytes,{headers:{
        "content-type":ext?mime:"application/octet-stream",
        "cache-control":"no-store","x-content-type-options":"nosniff",
        "content-disposition":ext?`inline; filename="task-proof.${ext}"`:'attachment; filename="task-proof.bin"',
        "content-security-policy":"sandbox"}});
    }
    if(body.action==="task-proof-delete-retry"){ // Issue 90 retry
      const sub=await env.DB.prepare("SELECT * FROM task_submissions WHERE id=?").bind(+body.id||0).first();
      if(!sub)return json({error:"not found"},404);
      if(sub.status==="pending"||sub.status==="uploading")return json({error:"not decided yet"},409);
      const del=await deleteProof(env,sub);
      return json({ok:del.ok,id:sub.id,proofDeleted:del.ok,proofDeleteError:del.error},del.ok?200:502);
    }
    if(body.action==="task-approve"||body.action==="task-reject"){
      const peek=await env.DB.prepare("SELECT * FROM task_submissions WHERE id=?").bind(+body.id||0).first();
      // Removed members' tasks are gone/closed (Issue 73): a leftover
      // approve must 404, never resurrect Premium for a removed number.
      if(!peek||peek.status==="removed")return json({error:"not waiting"},404);
      const alreadyPremium=await isPremium(env.DB,peek.phone);
      const why=rejectReason(body.reason);if(why.error)return json({error:why.error},400);
      if(peek.kind==="again"){ // the 24-hour check
        if(peek.status!=="pending")return json({error:"already decided"},409);
        if(!(await proofStored(env,peek)))return json({error:"Proof screenshots are still uploading — wait a moment, view them, then decide.",proofReady:false},409);
        const yes=body.action==="task-approve",r=await decideCheck(env,peek,yes,why.text);
        if(!r)return json({error:"not waiting"},409);
        const left=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM premium_requests WHERE status='pending')+(SELECT COUNT(*) FROM task_submissions WHERE status='pending') AS n").first();
        return json({ok:true,again:true,phone:peek.phone,premium:!r.paused,paused:r.paused,pushSent:r.pushSent,revenueRecorded:false,proofDeleted:r.del.ok,proofDeleteError:r.del.error,pendingCount:left?.n??0});
      }
      const check=body.action==="task-approve"&&needsCheck(peek);
      if(body.action==="task-approve"){const refused=await noLoginYet(env.DB,peek.phone);if(refused)return refused;}
      if(peek.status!=="pending"){
        // Issue 80 completion retry: the decision committed but a later
        // step (activation/revenue/proof-delete) failed. Re-running the
        // SAME decision finishes it idempotently — revenue ref task:<id>
        // records once, proof deletion retries, nobody is re-notified.
        const matches=(body.action==="task-approve"&&peek.status==="approved")||
          (body.action==="task-reject"&&peek.status==="rejected")||
          (body.action==="task-reject"&&peek.status==="approved"&&alreadyPremium);
        if(!matches)return json({error:"already decided"},409);
        // Finishing a half-done approval is fine for 10 minutes. Later the
        // member may have been taken off on purpose.
        if(body.action==="task-approve"&&!alreadyPremium&&
           !(Date.now()-new Date(String(peek.decided_at||"").replace(" ","T")+"Z").getTime()<10*60e3))
          return json({error:"already decided — use Verify to give Premium again"},409);
        let note=null;
        if(body.action==="task-approve"){
          if(check&&!alreadyPremium)await startCheck(env.DB,peek);
          note=await activatePremiumAndNotify(env,peek.phone,"task-earned",check);
          await ensureProofCode(env.DB,peek.phone);
        }
        const waits=await env.DB.prepare("SELECT 1 AS x FROM task_checks WHERE first_id=? AND state IN ('wait','sent')").bind(peek.id).first();
        const del=peek.proof_deleted||waits?{ok:true,error:null}:await deleteProof(env,peek);
        const left=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM premium_requests WHERE status='pending')+(SELECT COUNT(*) FROM task_submissions WHERE status='pending') AS n").first();
        return json({ok:true,phone:peek.phone,premium:peek.status==="approved"||alreadyPremium,
          alreadyPremium,alreadyDecided:true,revenueRecorded:false,
          proofDeleted:del.ok,proofDeleteError:del.error,pendingCount:left?.n??0,...(note||{})});
      }
      // Issue 92: never decide a proof whose bytes are not stored yet.
      if(!(await proofStored(env,peek)))
        return json({error:"Proof screenshots are still uploading — wait a moment, view them, then decide.",
          proofReady:false},409);
      // Already Premium + reject = stale entry: close as approved,
      // no rejection notice to a paying member (Issue 94).
      const approve=body.action==="task-approve"||alreadyPremium;
      // Atomic claim (Issue 96): only one concurrent decision wins.
      const sub=await env.DB.prepare(
        "UPDATE task_submissions SET status=?,reason=?,decided_at=datetime('now') WHERE id=? AND status='pending' RETURNING *")
        .bind(approve?"approved":"rejected",approve?null:why.text||null,peek.id).first();
      if(!sub)return json({error:"not waiting"},409);
      let note=null;
      if(body.action==="task-approve"){
        // Premium by other ways already: nothing is checked again.
        if(check&&!alreadyPremium)await startCheck(env.DB,sub);
        note=await activatePremiumAndNotify(env,sub.phone,"task-earned",check&&!alreadyPremium);
        await ensureProofCode(env.DB,sub.phone);
      }
      // Private screenshots deleted once TheBetCeo has decided; failure is
      // recorded + returned, with admin retry (Issue 90).
      // With the 24-hour check they stay until that is decided.
      const del=note?.check?{ok:false,error:null}:await deleteProof(env,sub);
      // LOCKED (owner 2026-12-27): only this one person hears it, with the reason.
      if(!approve)note={pushSent:await notifyUserEvent(env,sub.phone,
        "Task not approved yet ❌\n"+(why.text?"Reason: "+why.text+"\n":"")+"Do it again: post the link in 2 groups, leave it there for 10 minutes, then take new screenshots and upload them.","/#earn-premium",`task-reject:${sub.id}`)};
      const left=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM premium_requests WHERE status='pending')+(SELECT COUNT(*) FROM task_submissions WHERE status='pending') AS n").first();
      return json({ok:true,phone:sub.phone,premium:approve||alreadyPremium,alreadyPremium,
        revenueRecorded:false,
        proofDeleted:del.ok,proofDeleteError:del.error,pendingCount:left?.n??0,...(note||{})});
    }
    if(body.action==="search-contacts"){
      // Issue 71: same escaped-LIKE + local-phone search as members,
      // with total/truncated instead of a silent 50 cap.
      const pats=searchPatterns(body.query);
      const like=pats.map(()=>
        "(name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')").join(" OR ");
      const binds=pats.flatMap(q=>[q,q]);
      const {limit,offset}=pageOf(body,50,500);
      const total=(await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM contacts WHERE ${like}`).bind(...binds).first())?.n||0;
      const {results}=await env.DB.prepare(
        `SELECT name,phone,city,gender,created_at FROM contacts WHERE ${like}
         ORDER BY id DESC LIMIT ? OFFSET ?`).bind(...binds,limit,offset).all();
      return json({contacts:results,total,limit,offset,
        truncated:offset+results.length<total});
    }
    if(body.action==="remove-contacts"){
      // Diana's removal list: phones array or pasted text, one per line,
      // and/or names exactly as displayed (badge/suffix included).
      const raw=Array.isArray(body.phones)?body.phones:String(body.text||"").split(/[\s,;]+/);
      let phones=[...new Set(raw.map(x=>normalizePhone(x)).filter(Boolean))];
      let nameMatched=0;
      if(Array.isArray(body.names)&&body.names.length){
        // Issue 74: normalise wanted names with the SAME base() as
        // stored names ("Ada ✅.TBC" must match Ada), and find them by
        // candidate exact names instead of loading every contact.
        const wanted=new Set(body.names.map(baseName).filter(Boolean));
        const candidates=[...wanted].flatMap(b=>
          [b,b+".TBC",b+" ✅.TBC",b+" ⭐✅.TBC",b+" ✅",b+" ⭐✅",b+" ⭐️",b+" ⭐","✅ "+b,"✅ "+b+".TBC","✅ "+b+" ✅.TBC","⭐✅ "+b,"⭐✅ "+b+".TBC"]);
        const matched=new Set();
        for(const part of chunks(candidates,90)){
          const {results}=await env.DB.prepare(
            `SELECT name,phone FROM contacts WHERE name COLLATE NOCASE IN (${inList(part)})`)
            .bind(...part).all();
          for(const c of results)if(wanted.has(baseName(c.name)))matched.add(c.phone);
        }
        nameMatched=matched.size;
        phones=[...new Set([...phones,...matched])];
      }
      if(!phones.length)return json({error:"no valid numbers"},400);
      if(phones.length>5000)return json({error:"too many numbers at once (max 5000)",matched:phones.length},400);
      // Mass deletion guard: a common name can match thousands. Above
      // 500 total, require explicit confirmation with the count first.
      if(phones.length>500&&body.confirm!==true)
        return json({error:`This matches ${phones.length} numbers. Confirm to remove them all.`,
          needConfirm:true,matched:phones.length,nameMatched,
          preview:phones.slice(0,20)},409);
      const OWNER="+2347069260719";
      const targets=phones.filter(ph=>ph!==OWNER);
      const existing=new Set();
      for(const part of chunks(targets,45)){
        const {results}=await env.DB.prepare(
          `SELECT phone FROM contacts WHERE phone IN (${inList(part)})`).bind(...part).all();
        for(const r of results)existing.add(r.phone);
      }
      const notFound=phones.flatMap(ph=>
        ph===OWNER?[ph+" (owner, kept)"]:existing.has(ph)?[]:[ph]);
      // Issue 73: removal erases the person's records everywhere, not
      // just the contact row — pending task + private proof, sponsored
      // ads (live ones leave the top), reviews, claim/photo tokens,
      // download events and push tags. The collected-money ledger
      // (revenue_events) and Paystack payment records are explicitly
      // RETAINED for accounting/idempotency and reported as such.
      // Issue 74: batched IN(...) deletes per table (atomic per chunk,
      // idempotent on retry) instead of ~11 queries per phone.
      const tableRows=(await env.DB.prepare(
        `SELECT name FROM sqlite_master WHERE type='table' AND name IN
         ('profile_photos','reviews','sponsored_ads','download_events','device_tokens',
          'paystack_inits','paystack_payments','push_subscriptions',
          'notify_events','revenue_events','task_submissions','download_seen',
          'download_watermark','profile_photos_backup','login_accounts','premium_before_login','task_starts','task_checks','save_reminders','names_before')`).all()).results;
      const has=new Set(tableRows.map(r=>r.name));
      const countIn=async(table,col,vals)=>{
        if(!has.has(table)||!vals.length)return 0;let n=0;
        for(const part of chunks(vals,90))
          n+=(await env.DB.prepare(
            `SELECT COUNT(*) AS n FROM ${table} WHERE ${col} IN (${inList(part)})`)
            .bind(...part).first())?.n||0;
        return n;};
      const retained={
        revenueEvents:await countIn("revenue_events","phone",targets),
        paystackPayments:await countIn("paystack_payments","phone",targets)};
      let liveAdsRemoved=0;
      if(has.has("sponsored_ads"))for(const part of chunks(targets,45))
        liveAdsRemoved+=(await env.DB.prepare(
          `SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live' AND phone IN (${inList(part)})`)
          .bind(...part).first())?.n||0;
      const taskRows=[];
      if(has.has("task_submissions"))for(const part of chunks(targets,45)){
        const {results}=await env.DB.prepare(
          `SELECT id,phone,storage,r2_key,status,proof_deleted FROM task_submissions
           WHERE phone IN (${inList(part)})`).bind(...part).all();
        taskRows.push(...results);
      }
      const cleanup={contacts:0,premium:0,codesRevoked:0,profilePhotos:0,
        premiumRequests:0,reviews:0,sponsoredAds:0,downloadEvents:0,
        paystackInits:0,pushUntagged:0,notifyEvents:0,taskSubmissions:0,
        proofsDeleted:0,proofDeleteFailed:0,liveAdsRemoved};
      for(const part of chunks(targets,45)){
        const ph=inList(part),stmts=[],labels=[];
        const add=(label,sql,binds=part)=>{labels.push(label);
          stmts.push(env.DB.prepare(sql).bind(...binds));};
        add("contacts",`DELETE FROM contacts WHERE phone IN (${ph})`);
        add("premium",`DELETE FROM premium WHERE phone IN (${ph})`);
        add("codesRevoked",
          `UPDATE premium_codes SET revoked=1 WHERE COALESCE(revoked,0)=0
             AND (used_by IN (${ph}) OR bound_phone IN (${ph}))`,[...part,...part]);
        if(has.has("profile_photos"))
          add("profilePhotos",`DELETE FROM profile_photos WHERE phone IN (${ph})`);
        if(has.has("device_tokens"))
          add("deviceTokens",`DELETE FROM device_tokens WHERE phone IN (${ph})`);
        add("premiumRequests",`DELETE FROM premium_requests WHERE phone IN (${ph})`);
        if(has.has("reviews"))
          add("reviews",`DELETE FROM reviews WHERE phone IN (${ph})`);
        if(has.has("sponsored_ads"))
          add("sponsoredAds",`DELETE FROM sponsored_ads WHERE phone IN (${ph})`);
        if(has.has("download_events"))
          add("downloadEvents",`DELETE FROM download_events WHERE phone IN (${ph})`);
        if(has.has("download_seen"))
          add("downloadSeen",`DELETE FROM download_seen WHERE phone IN (${ph}) OR contact_phone IN (${ph})`,[...part,...part]);
        if(has.has("download_watermark"))
          add("downloadWatermark",`DELETE FROM download_watermark WHERE phone IN (${ph})`);
        if(has.has("profile_photos_backup"))
          add("photoBackups",`DELETE FROM profile_photos_backup WHERE phone IN (${ph})`);
        if(has.has("login_accounts"))
          add("accounts",`DELETE FROM login_accounts WHERE phone IN (${ph})`);
        if(has.has("names_before"))
          add("namesBefore",`DELETE FROM names_before WHERE phone IN (${ph})`);
        if(has.has("save_reminders"))
          add("saveReminders",`DELETE FROM save_reminders WHERE phone IN (${ph})`);
        if(has.has("task_starts"))
          add("taskStarts",`DELETE FROM task_starts WHERE phone IN (${ph})`);
        if(has.has("task_checks"))
          add("taskChecks",`DELETE FROM task_checks WHERE phone IN (${ph})`);
        if(has.has("premium_before_login"))
          add("beforeLogin",`DELETE FROM premium_before_login WHERE phone IN (${ph})`);
        if(has.has("paystack_inits"))
          add("paystackInits",`DELETE FROM paystack_inits WHERE phone IN (${ph})`);
        if(has.has("push_subscriptions"))
          add("pushUntagged",`UPDATE push_subscriptions SET phone=NULL WHERE phone IN (${ph})`);
        if(has.has("notify_events"))
          add("notifyEvents",`DELETE FROM notify_events WHERE audience IN (${ph})`,
            part.map(x=>"phone:"+x));
        // Close pending tasks in the same batch: even if proof
        // deletion below fails, nothing pending can be approved.
        if(has.has("task_submissions"))
          add("taskClosed",
            `UPDATE task_submissions SET status='removed',decided_at=datetime('now')
             WHERE status IN ('pending','uploading') AND phone IN (${ph})`);
        const res=await env.DB.batch(stmts);
        res.forEach((r,i)=>{const label=labels[i];
          if(label in cleanup)cleanup[label]+=(r.meta&&r.meta.changes)||0;});
      }
      // Private proof screenshots: delete bytes, then the rows. A failed
      // delete keeps its row as status='removed' with the error
      // recorded (visible/retryable), never a silent R2 orphan and
      // never an approvable leftover.
      const failedTaskIds=[];
      for(const row of taskRows){
        if(row.proof_deleted){cleanup.proofsDeleted++;continue;}
        const del=await deleteProof(env,row);
        if(del.ok)cleanup.proofsDeleted++;else failedTaskIds.push(row.id);
      }
      cleanup.proofDeleteFailed=failedTaskIds.length;
      const deletableTaskIds=taskRows.map(r=>r.id).filter(id=>!failedTaskIds.includes(id));
      for(const part of chunks(deletableTaskIds,90)){
        const r=await env.DB.prepare(
          `DELETE FROM task_submissions WHERE id IN (${inList(part)})`).bind(...part).run();
        cleanup.taskSubmissions+=(r.meta&&r.meta.changes)||0;
      }
      for(const part of chunks(failedTaskIds,90))
        await env.DB.prepare(
          `UPDATE task_submissions SET status='removed',decided_at=datetime('now')
           WHERE id IN (${inList(part)})`).bind(...part).run();
      if(liveAdsRemoved>0){
        const cfg=await sponsoredSettings(env.DB);
        if(cfg.sectionVisible){
          const left=await env.DB.prepare(
            "SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first();
          await notifySlotFree(env,{key:`slot-free:removed-contacts:${Date.now()}`,
            slotsLeft:cfg.maxSlots-(left?.n||0),maxSlots:cfg.maxSlots}).catch(()=>{});
        }
      }
      const total=await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts").first();
      return json({ok:true,removed:cleanup.contacts,notFound,matched:phones.length,
        nameMatched,totalContacts:total?.n??0,cleanup,retained});
    }
    if(body.action==="sponsored-image"){ // Diana previews the ad picture
      const row=await env.DB.prepare("SELECT image_mime,image_data FROM sponsored_ads WHERE id=?").bind(+body.id||0).first();
      if(!row||!row.image_data)return json({error:"no picture"},404);
      // Issue 78: normalise legacy stored shapes (JSON-array text etc.)
      // to real bytes and serve only a magic-checked image type with
      // sandbox CSP — never the stored MIME (could be text/html) raw
      // from this origin into Diana's admin browser.
      const bytes=storedBytes(row.image_data);
      const mime=bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff?"image/jpeg"
        :bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47?"image/png"
        :String.fromCharCode(...bytes.slice(0,4))==="RIFF"&&
         String.fromCharCode(...bytes.slice(8,12))==="WEBP"?"image/webp":null;
      if(!bytes.length||!mime)return json({error:"picture unreadable"},410);
      const ext=mime==="image/jpeg"?"jpg":mime.slice(6);
      return new Response(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),
        {headers:{"content-type":mime,"cache-control":"no-store",
          "x-content-type-options":"nosniff",
          "content-disposition":`inline; filename="sponsored-ad.${ext}"`,
          "content-security-policy":"sandbox"}});
    }
    if(body.action==="sponsored-settings"){
      // Issue 77: slots are the locked top-5 — validate 1-5 and return
      // the EFFECTIVE config, never a stored 50 the readers clamp to 5.
      const whole=v=>(typeof v==="number"||(typeof v==="string"&&/^\d+$/.test(v.trim())))&&Number.isInteger(+v)?+v:NaN;
      const price=whole(body.priceNgn),days=whole(body.days),slots=whole(body.maxSlots);
      if(!(price>=100&&price<=1000000)||!(days>=1&&days<=365)||!(slots>=1&&slots<=5))
        return json({error:"Price ₦100+, days 1-365, slots 1-5 (top 5 only)."},400);
      await ensureSponsoredTables(env.DB);
      await env.DB.prepare("UPDATE sponsored_settings SET price_ngn=?,days=?,max_slots=? WHERE id=1").bind(price,days,slots).run();
      invalidateSponsoredSettings(env.DB);
      return json({ok:true,sponsoredCfg:await sponsoredSettings(env.DB)});
    }
    // Issue 77: sponsored-preview is deleted — it flipped a flag no
    // reader uses. It now falls through to "bad action" below.
    // Example visibility and section visibility are separate switches:
    // hiding EXAMPLE cards must not hide the whole section, and hiding
    // the section must not rewrite the example preference.
    if(body.action==="sponsored-example"||body.action==="sponsored-section"){
      const show=body.show?1:0;
      const col=body.action==="sponsored-section"?"section_hidden":"show_example";
      const val=body.action==="sponsored-section"?(show?0:1):show;
      const write=()=>env.DB.prepare(`INSERT INTO sponsored_settings (id,${col}) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET ${col}=excluded.${col}`).bind(val).run();
      // The tables are already there on the live site. Set them up only if
      // the save itself fails, then try once more.
      try{await write();}
      catch(e){console.error("sponsored switch failed, setting up and retrying",e);
        await ensureSponsoredTables(env.DB).catch(()=>{});await write();}
      invalidateSponsoredSettings(env.DB);
      const cfg=await sponsoredSettings(env.DB);
      return json({ok:true,showExample:cfg.showExample,
        sectionVisible:cfg.sectionVisible,sponsoredCfg:cfg});
    }
    if(["sponsored-approve","sponsored-reject","sponsored-extend","sponsored-remove"].includes(body.action)){
      await sweepExpired(env);
      const ad=await env.DB.prepare("SELECT * FROM sponsored_ads WHERE id=?").bind(+body.id||0).first();
      if(!ad)return json({error:"ad not found"},404);
      const cfg=await sponsoredSettings(env.DB);
      if(body.action==="sponsored-approve"){
        const pay=paymentFrom(body,ad.price_ngn||cfg.priceNgn);
        if(pay.error)return json({error:pay.error},400);
        if(ad.status==="live"){
          // Issue 80 completion retry: approval committed, a later step
          // failed. A ticked retry records the money once (Issue 91
          // Paystack dedupe inside); nobody is re-notified.
          const rev=await recordSponsoredApproveRevenue(env.DB,ad,pay);
          return json({ok:true,id:ad.id,status:"live",endsAt:ad.ends_at,
            alreadyLive:true,revenueRecorded:rev.recorded,alreadyRecorded:!!rev.alreadyRecorded,
            ...(rev.skipped?{revenueSkipped:rev.skipped}:{})});
        }
        if(ad.status!=="pending")return json({error:"not waiting"},409);
        if(!(await isPremium(env.DB,ad.phone)))return json({error:"Only verified members can post Sponsored ads ⭐ This advertiser is not verified yet."},403);
        // LOCKED (owner 2026-12-27): the owner confirms payment and ad
        // together. Paystack money is confirmed; anything else needs the
        // tick, or a clear yes to a free ad.
        if(!(ad.paid&&ad.payment_method==="paystack")&&!pay.collected&&body.allowUnpaid!==true&&
           (await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first()).n<cfg.maxSlots)
          return json({error:"Payment for this ad is not confirmed. Tick Payment collected after you see the money, or confirm a free ad.",needConfirm:true,unpaid:true},409);
        const days=ad.days||cfg.days;
        const ends=new Date(Date.now()+days*86400000).toISOString().slice(0,19).replace("T"," ");
        // Atomic slot claim (Issue 96): the live-count check and the
        // status flip are one statement, so two concurrent approvals
        // cannot both take the last slot.
        const claimed=await env.DB.prepare(
          `UPDATE sponsored_ads SET status='live',starts_at=datetime('now'),ends_at=?,decided_at=datetime('now'),expired_notified=0
           WHERE id=? AND status='pending'
             AND (SELECT COUNT(*) FROM sponsored_ads WHERE status='live')<?
           RETURNING id`).bind(ends,ad.id,cfg.maxSlots).first();
        if(!claimed){
          const now=await env.DB.prepare("SELECT status FROM sponsored_ads WHERE id=?").bind(ad.id).first();
          if(now&&now.status!=="pending")return json({error:"not waiting"},409);
          return json({error:`Top section is full (${cfg.maxSlots} slots). Wait for one to expire or remove one.`},409);
        }
        // Issue 91: tick revenue is skipped when Paystack already
        // recorded this ad's payment — one row per ad payment.
        const rev=await recordSponsoredApproveRevenue(env.DB,ad,pay);
        if(pay.collected&&!rev.skipped)
          await env.DB.prepare(
            "UPDATE sponsored_ads SET paid=1,payment_method=COALESCE(payment_method,'collected') WHERE id=?")
            .bind(ad.id).run();
        const pushSent=await notifyUserEvent(env,ad.phone,
          `Sponsored ⭐ is LIVE\nYour ad \u201c${ad.business}\u201d is now at the very top of TheBetCeo 📲 for ${days===7?"a week":days+" days"}.`,"/#sponsored",`ad-approved:${ad.id}`);
        const nowLive=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first();
        const broadcast=await notifyNewAdLive(env,{...ad,ends_at:ends},{liveCount:nowLive?.n||0,maxSlots:cfg.maxSlots});
        return json({ok:true,id:ad.id,status:"live",endsAt:ends,pushSent,broadcast,
          revenueRecorded:rev.recorded,alreadyRecorded:!!rev.alreadyRecorded,
          ...(rev.skipped?{revenueSkipped:rev.skipped}:{})});
      }
      if(body.action==="sponsored-reject"){
        // Issue 76: status-guarded claim — a stale reject can never
        // overwrite a concurrent approve (paid live ad stays live),
        // and only the winning transition notifies the advertiser.
        const claimed=await env.DB.prepare(
          "UPDATE sponsored_ads SET status='rejected',decided_at=datetime('now'),image_data=NULL WHERE id=? AND status='pending' RETURNING id")
          .bind(ad.id).first();
        if(!claimed)return json({error:"not waiting"},409);
        const pushSent=await notifyUserEvent(env,ad.phone,
          "Sponsored ⭐ not approved yet ❌\nCheck your payment proof / ad picture and message TheBetCeo on WhatsApp.","/#sponsored",`ad-reject:${ad.id}`);
        return json({ok:true,id:ad.id,status:"rejected",pushSent});
      }
      if(body.action==="sponsored-extend"){
        // Issue 75: extend only a live/expired PAID ad. Rejected,
        // pending or removed ads must go through approve — extend can
        // never resurrect an unapproved/unpaid ad straight to live.
        // Paying now (tick) or an explicit override satisfies "paid"
        // for a live/expired ad Diana approved without the flag.
        const pay=paymentFrom(body,ad.price_ngn||cfg.priceNgn);
        if(pay.error)return json({error:pay.error},400);
        // LOCKED (owner 2026-12-27): an ad is deleted the moment its time is
        // over (its picture too), so only a live ad can get more days.
        if(ad.status!=="live")
          return json({error:ad.status==="expired"?"This ad's time is over and it was deleted. The member can post it again.":
            `Only a live ad can be extended (this ad is ${ad.status}). Approve it first.`},409);
        const allowUnpaid=pay.collected||body.override===true||body.allowUnpaid===true;
        if(!ad.paid&&!allowUnpaid)
          return json({error:"This ad is not marked paid. Tick Payment collected or approve payment first.",needConfirm:true,unpaid:true},409);
        if(!(await isPremium(env.DB,ad.phone)))return json({error:"Only verified members can post Sponsored ads ⭐ This advertiser is not verified yet."},403);
        const extra=Math.min(365,Math.max(1,Math.round(+body.days)||cfg.days));
        // One tap = one extension: the panel sends one id per tap and the
        // same id again when it retries.
        const requestId=String(body.requestId||"").slice(0,64);
        if(requestId){
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_requests (id TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')))").run();
          const once=await env.DB.prepare("INSERT OR IGNORE INTO admin_requests (id) VALUES (?)").bind(requestId).run();
          if(!once.meta?.changes)return json({ok:true,id:ad.id,status:ad.status,endsAt:ad.ends_at,alreadyDone:true,revenueRecorded:false});
        }
        // Issue 76: one guarded statement — status, paid and the slot
        // cap are checked as the row flips, so a concurrent remove /
        // approve cannot be overwritten. The new end is counted from the
        // end that stands in the row at that moment: two extensions at
        // once both count.
        const claimed=await env.DB.prepare(
          `UPDATE sponsored_ads SET status='live',
             starts_at=COALESCE(starts_at,datetime('now')),
             ends_at=datetime(MAX(COALESCE(datetime(ends_at),datetime('now')),datetime('now')),?),expired_notified=0,
             paid=CASE WHEN ? THEN 1 ELSE paid END
           WHERE id=? AND status='live' AND (paid=1 OR ?)
           RETURNING ends_at`).bind("+"+extra+" days",pay.collected?1:0,ad.id,allowUnpaid?1:0).first();
        if(!claimed)return json({error:"This ad is no longer live. Refresh the list."},409);
        const ends=claimed.ends_at;
        let rev={recorded:false};
        if(pay.collected)rev.recorded=await recordRevenue(env.DB,
          {ref:requestId?`sponsored-extend:${ad.id}:${requestId}`:`sponsored-extend:${ad.id}:${ends}`,kind:"sponsored",
           method:"extend-collected",phone:ad.phone,adId:ad.id,amountNgn:pay.amountNgn});
        const pushSent=await notifyUserEvent(env,ad.phone,
          `Sponsored ⭐ extended\nYour ad \u201c${ad.business}\u201d stays at the top until ${ends.slice(0,10)}.`,"/#sponsored");
        return json({ok:true,id:ad.id,status:"live",endsAt:ends,pushSent,
          revenueRecorded:rev.recorded});
      }
      // remove (Issue 76): claim from the exact current status class so
      // wasLive is true of the row actually removed, and a repeat
      // remove is a no-op with NO second advertiser push.
      let claimed=await env.DB.prepare(
        "UPDATE sponsored_ads SET status='removed',decided_at=datetime('now'),image_data=NULL WHERE id=? AND status='live' RETURNING id")
        .bind(ad.id).first();
      const wasLive=!!claimed;
      if(!claimed)claimed=await env.DB.prepare(
        "UPDATE sponsored_ads SET status='removed',decided_at=datetime('now'),image_data=NULL WHERE id=? AND status IN ('pending','expired','rejected') RETURNING id")
        .bind(ad.id).first();
      if(!claimed)return json({ok:true,id:ad.id,status:"removed",
        alreadyRemoved:true,applied:false});
      if(wasLive){const left=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first();
        await notifySlotFree(env,{key:`slot-free:removed:${ad.id}:${Date.now()}`,
          slotsLeft:cfg.maxSlots-(left?.n||0),maxSlots:cfg.maxSlots});}
      const pushSent=await notifyUserEvent(env,ad.phone,
        `Sponsored ⭐ removed\nYour ad \u201c${ad.business}\u201d has left the top of the page. Message TheBetCeo on WhatsApp if this is a mistake.`,"/#sponsored");
      return json({ok:true,id:ad.id,status:"removed",applied:true,pushSent});
    }
    // Issue 79: mutations report applied truthfully — a nonexistent
    // row is a 404 with applied:false, never a silent ok.
    if(body.action==="review-status"){
      const status=["new","read","replied","done"].includes(body.status)?body.status:null;
      if(!status)return json({error:"bad status"},400);
      const r=await env.DB.prepare("UPDATE reviews SET status=? WHERE id=?").bind(status,+body.id||0).run();
      if(!(r.meta&&r.meta.changes>0))
        return json({error:"review not found",applied:false,id:+body.id||0},404);
      return json({ok:true,applied:true,id:+body.id,status});
    }
    if(body.action==="review-delete"){
      const r=await env.DB.prepare("DELETE FROM reviews WHERE id=?").bind(+body.id||0).run();
      if(!(r.meta&&r.meta.changes>0))
        return json({error:"review not found",applied:false,id:+body.id||0},404);
      return json({ok:true,applied:true,id:+body.id});
    }
    if(body.action==="lift-ban"){
      const kind=String(body.kind||""),keyHash=String(body.keyHash||"");
      if(!["admin","activation"].includes(kind)||!/^[0-9a-f]{64}$/.test(keyHash))
        return json({error:"bad ban reference",applied:false},400);
      const applied=await liftBan(env.DB,kind,keyHash);
      if(!applied)return json({error:"ban not found",applied:false},404);
      return json({ok:true,applied:true});
    }
    // LOCKED (owner 2026-12-27): alerts for the owner alone. The phone that
    // unlocks the Admin is marked, gets a real message at once as proof, and
    // hears what is already waiting.
    if(["tag-owner-push","owner-push-status","owner-push-only"].includes(body.action)){
      const endpoint=String(body.endpoint||"");
      const none=body.action==="owner-push-status"&&!endpoint; // this phone has no messages yet
      if(!none&&(!/^https:\/\//.test(endpoint)||endpoint.length>1000))
        return json({error:"bad endpoint",applied:false},400);
      const isOwner="(owner=1 OR phone='+2347069260719')";
      const cur=none?null:await env.DB.prepare(`SELECT ${isOwner} AS mine FROM push_subscriptions WHERE endpoint=?`).bind(endpoint).first();
      const phones=async()=>(await env.DB.prepare(`SELECT COUNT(*) AS n FROM push_subscriptions WHERE ${isOwner}`).first())?.n||0;
      if(body.action==="owner-push-status")return json({ok:true,here:!!cur?.mine,phones:await phones()});
      if(!cur)return json({error:"push subscription not found — turn notifications on first",applied:false},404);
      if(body.action==="owner-push-only"){
        if(!cur.mine)return json({error:"Turn on the alerts on this phone first."},409);
        await env.DB.prepare(`UPDATE push_subscriptions SET owner=0,phone=CASE WHEN phone='+2347069260719' THEN NULL ELSE phone END WHERE endpoint<>? AND ${isOwner}`).bind(endpoint).run();
        return json({ok:true,here:true,phones:await phones()});
      }
      await env.DB.prepare("UPDATE push_subscriptions SET owner=1,phone='+2347069260719' WHERE endpoint=?").bind(endpoint).run();
      let sent=null;
      if(!cur.mine||body.test===true){
        const w=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM premium_requests WHERE status='pending') AS pay,(SELECT COUNT(*) FROM task_submissions WHERE status='pending') AS task").first();
        const waiting=[w?.pay?w.pay+(w.pay===1?" payment":" payments"):"",w?.task?w.task+(w.task===1?" task":" tasks"):""].filter(Boolean).join(" and ");
        const r=await sendOwnerPushDetailed(env,{only:endpoint,url:"/owner",tag:"owner-alerts-on",
          body:"Your Admin alerts work on this phone ✅\n"+(waiting?waiting+" waiting for you now ⏳":"Nothing is waiting now.")});
        sent=r.sent>0;
      }
      return json({ok:true,applied:true,sent,phones:await phones()});
    }
    if(body.action==="untag-owner-push"){
      // Remove owner alerts from THIS device only: clear the owner tag on
      // the given endpoint (never a member's tag). Authenticated admin
      // only (general gate above); panel also deletes/unsubscribes locally.
      const endpoint=String(body.endpoint||"");
      if(!/^https:\/\//.test(endpoint)||endpoint.length>1000)
        return json({error:"bad endpoint"},400);
      const r=await env.DB.prepare(
        "UPDATE push_subscriptions SET owner=0,phone=CASE WHEN phone='+2347069260719' THEN NULL ELSE phone END WHERE endpoint=? AND (owner=1 OR phone='+2347069260719')")
        .bind(endpoint).run();
      return json({ok:true,applied:!!r.meta?.changes,untagged:!!r.meta?.changes});
    }
    if(body.action==="change-code"){
      const code=String(body.newCode||"").trim();
      if(!PIN_RE.test(code))return json({error:"The new PIN must be exactly 6 digits."},400);
      if(/^(\d)\1+$/.test(code)||["123456","654321","012345"].includes(code))
        return json({error:"That PIN is too easy to guess. Choose another 6 digits."},400);
      await setOwnPin(env,code);
      // Revoke every session (Issue 91): rotating the code must kick
      // out a stolen token immediately, not at its 12h expiry.
      await env.DB.prepare("DELETE FROM admin_sessions").run();
      return json({ok:true,message:"Owner code changed. All sessions signed out — log in with the new PIN."});
    }
    return json({error:"bad action"},400);
  }catch(e){
    console.error("admin "+String(body.action||"?")+" failed",e);
    if(body.action==="login")
      return json({error:"Admin unlock hit a database hiccup — wait a few seconds and enter your PIN again. This error used no trial."},500);
    return json({error:"Admin hit a database hiccup — tap Refresh and try again."},500);
  }
}
