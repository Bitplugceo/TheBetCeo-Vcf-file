// /api/contacts D1 DB. Free: only contacts released at last Mon/Wed/Fri 20:00 Lagos drop.
// Premium (verified phone in premium table): anytime, all-states/whole, priority+verified in list.
export const STATES=["Abia","Adamawa","Akwa Ibom","Anambra","Bauchi","Bayelsa","Benue","Borno","Cross River","Delta","Ebonyi","Edo","Ekiti","Enugu","Gombe","Imo","Jigawa","Kaduna","Kano","Katsina","Kebbi","Kogi","Kwara","Lagos","Nasarawa","Niger","Ogun","Ondo","Osun","Oyo","Plateau","Rivers","Sokoto","Taraba","Yobe","Zamfara","FCT"];
const OWNER="+2347069260719";
import {rateLimited,writeGuard,sha256,securityStatus,recordFail,isSignedAdminSessionToken} from "./security.js";
import {getSettings,dropTimesFrom} from "./settings.js";
import {maybeNotifyTick} from "./notify-cron.js";
import {issueDeviceToken,deviceCookie,hasAnyDeviceToken,deviceTokensFromCookie} from "./device-token.js";
import {ensureOnce,cacheGet,cacheSet,ensureCodes} from "./ensure-cache.js";
const json=(o,s=200,headers={})=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store",...headers}});
const isPlainObject=v=>!!v&&typeof v==="object"&&!Array.isArray(v);
// Clean a display name (Issue 61): C0/C1 controls, bidi overrides/isolates
// (U+202A-202E, U+2066-2069, U+200E/200F), other format controls and lone
// surrogates are stripped, vCard separators ; , \ become spaces (the client
// also escapes them, but a stored separator must never reach a file), and
// truncation is by code point so an emoji is never split into U+FFFD.
export function cleanNameBase(name){
  let base=String(name??"")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g," ")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u2060\ufeff]/g,"")
    .replace(/[✅⭐]\ufe0f?/gu," ")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,"")
    .replace(/[;,\\]/g," ")
    .replace(/\s+/g," ").trim();
  let prev;
  do{prev=base;
    base=base.replace(/[✅⭐]/gu," ").replace(/\s+/g," ")
             .replace(/(?:\s*\.TBC)+$/i,"")
             .trim();
  }while(base!==prev);
  base=[...base].slice(0,80).join("").replace(/[\u200d\ufe0f]+$/,"").trim();
  // Truncation can expose a trailing badge/suffix fragment; normalise again.
  do{prev=base;
    base=base.replace(/(?:\s*[✅⭐])+$/,"").replace(/(?:\s*\.TBC)+$/i,"").trim();
  }while(base!==prev);
  return base;
}
// LOCKED (owner 2026-12-27) names in every file:
//   owner   -> "TheBetCeo . OWNER ⭐️"   (never .TBC)
//   Premium -> "Ade ⭐️"                 (no .TBC, no ✅)
//   free    -> "Ade.TBC"
// The name follows the member's state at serving time, so a member who is
// verified today has the new name in the next file. The NUMBER is the
// identity: a new name never makes a second contact in New contacts.
export const OWNER_NAME="TheBetCeo . OWNER ⭐️";
export function contactName(name,phone,premium){
  if(phone===OWNER)return OWNER_NAME;
  const base=cleanNameBase(name)||"Contact";
  return premium?base+" ⭐️":base+".TBC";
}
// The number must be able to exist: 11 digits at home, 070-079 / 080-089 /
// 090-099 with 0 or 1 as third digit, and not one digit or a counting row
// typed to get past the form.
export function looksReal(phone){
  const d=String(phone||"").replace(/\D/g,"");
  if(!/^234[789][01]\d{8}$/.test(d))return false;
  const tail=d.slice(5);
  return !/^(\d)\1+$/.test(tail)&&!["12345678","01234567","23456789","87654321","98765432"].includes(tail);
}
export function normalizePhone(raw){let d=String(raw||"").replace(/\D/g,"");if(d.startsWith("00"))d=d.slice(2);if(d.startsWith("2340"))d="234"+d.slice(4);else if(!d.startsWith("234")){if(d.length===11&&d[0]==="0")d="234"+d.slice(1);else if(d.length===10)d="234"+d;}return /^234[789][01]\d{8}$/.test(d)?"+"+d:"";}
// Drops Mon(1)/Wed(3)/Fri(5) 20:00 Africa/Lagos = 19:00 UTC. Returns {last,next} Dates.
export function dropTimes(now=new Date()){
  const drops=[];
  for(let off=-8;off<=8;off++){const d=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+off,19,0,0));if([1,3,5].includes(d.getUTCDay()))drops.push(d);}
  drops.sort((a,b)=>a-b);
  const last=[...drops].reverse().find(d=>d<=now)||drops[0];
  const next=drops.find(d=>d>now);
  return {last,next};
}
const sqlTime=d=>d.toISOString().slice(0,19).replace("T"," ");
const tablesEnsured=new WeakMap();
export function ensureTables(db){
  return ensureOnce(tablesEnsured,db,ensureTablesOnce);
}
async function ensureTablesOnce(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, city TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_contacts_city ON contacts(city)").run();
  try{await db.prepare("ALTER TABLE contacts ADD COLUMN gender TEXT").run();}catch(e){}
  // Issue 55: a self-registration is unproven until the owner proves the
  // number (or Diana approves a correction). Existing rows default 0.
  try{await db.prepare("ALTER TABLE contacts ADD COLUMN proven INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  await db.prepare("CREATE TABLE IF NOT EXISTS premium (phone TEXT PRIMARY KEY, hidden INTEGER NOT NULL DEFAULT 0, method TEXT, activated_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  // D1 rows_read emergency (2026-12-26): covering indexes so count /
  // by-state / waiting / digest range scans touch index entries for the
  // matching slice instead of full table scans with per-row probes.
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_contacts_created ON contacts(created_at)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_contacts_city_gender_created ON contacts(city,gender,created_at,phone)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_contacts_gender_city_created ON contacts(gender,city,created_at,phone)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_premium_hidden_phone ON premium(hidden,phone)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_premium_activated ON premium(activated_at)").run();
  // Duplicate battle (Diana 2026-12-26): server-side seen per NUMBER,
  // verified by that number's device token, so New contacts never
  // repeats people already downloaded — even on a new phone/browser
  // or after local storage is wiped. Whole file repeats on purpose.
  await db.prepare(`CREATE TABLE IF NOT EXISTS download_seen (
    phone TEXT NOT NULL, contact_phone TEXT NOT NULL,
    seen_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (phone,contact_phone))`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_download_seen_phone ON download_seen(phone)").run();
  // Full-New-download watermark: unseen COUNT without scanning every
  // seen row per page load (returning user seen = whole file).
  await db.prepare(`CREATE TABLE IF NOT EXISTS download_watermark (
    phone TEXT NOT NULL, filter TEXT NOT NULL, cutoff TEXT, total INTEGER NOT NULL,
    PRIMARY KEY (phone,filter))`).run();
}
export async function isPremium(db,phone){ if(!phone) return false; const r=await db.prepare("SELECT phone FROM premium WHERE phone=?").bind(phone).first(); return !!r; }
// One card per real number: 0706..., 234706... and +234706... are the
// same person. Returns the normalized key used in files + seen rows.
export function phoneKey(raw){return normalizePhone(raw)||String(raw||"").replace(/[^\d+]/g,"");}
export function dedupeContacts(rows){
  const seen=new Set(),out=[];
  for(const c of rows||[]){const k=phoneKey(c.phone);if(!k||seen.has(k))continue;
    seen.add(k);out.push({...c,phone:k});}
  return out;
}
// Seen is only read/written for a number whose device token (header,
// cookie or body) proves this device belongs to that number — typing
// somebody else's number can never hide contacts from them.
export async function seenIdentity(env,request,phone,body={}){
  if(!phone)return false;
  const toks=[request.headers.get("x-device-token"),body.deviceToken,
    ...deviceTokensFromCookie(request)];
  return !!(await hasAnyDeviceToken(env.DB,phone,toks));
}
async function loadSeen(env,phone){
  const {results}=await env.DB.prepare(
    "SELECT contact_phone FROM download_seen WHERE phone=?").bind(phone).all();
  return new Set(results.map(r=>phoneKey(r.contact_phone)));
}
const newCountMemo=new Map(); // 30s isolate memo, download list stays fresh
// Strict ownership proof (Issue 66), implemented here because security.js
// hasPhoneProof still accepts the shared env PREMIUM_CODE for ANY phone and
// any-status task claims. A proof here must be bound to THIS phone and to a
// live credential: a non-revoked proof code redeemed by this phone, an
// APPROVED task claim, or the profile-photo token — each only while the
// phone is currently Premium, so deactivation/removal kills the proof and
// a pending/rejected claim never proves anything. The shared env code is
// activation-only and is deliberately NOT accepted here.
export function proofPresented(body={}){
  return [body.code,body.proofCode,body.proof,body.claim,body.photoToken]
    .some(v=>typeof v==="string"&&v.trim()!=="");
}
export async function strictPhoneProof(env,phone,body={}){
  if(!phone||!isPlainObject(body))return false;
  const prem=await env.DB.prepare("SELECT activated_at FROM premium WHERE phone=?").bind(phone).first();
  if(!prem)return false;
  const code=String(body.code||body.proofCode||body.proof||"").trim().toUpperCase();
  if(code){
    try{
      await ensureCodes(env.DB);
      const row=await env.DB.prepare("SELECT used_by,revoked FROM premium_codes WHERE code=?").bind(code).first();
      if(row&&row.used_by===phone&&!row.revoked)return true;
    }catch(e){}
  }
  if(typeof body.claim==="string"&&body.claim){
    try{
      // Approved only, and decided for the current Premium episode (a
      // claim from before a deactivate/re-activate cycle is dead; the
      // 1-day grace covers approve-then-activate ordering/timestamps).
      const row=await env.DB.prepare(
        "SELECT claim_hash FROM task_submissions WHERE phone=? AND status='approved' AND (decided_at IS NULL OR decided_at>=datetime(?,'-1 day')) ORDER BY id DESC LIMIT 1")
        .bind(phone,prem.activated_at).first();
      if(row?.claim_hash&&await sha256(body.claim)===row.claim_hash)return true;
    }catch(e){}
  }
  if(typeof body.photoToken==="string"&&body.photoToken){
    try{
      const row=await env.DB.prepare(
        "SELECT token_hash FROM profile_photos WHERE phone=? AND updated_at>=datetime(?,'-1 day')")
        .bind(phone,prem.activated_at).first();
      if(row?.token_hash&&await sha256(body.photoToken)===row.token_hash)return true;
    }catch(e){}
  }
  return false;
}
// Rows-served download budget (Issue 59): pagination and shared carrier IPs
// must not die on a per-request cap, but bulk scraping is still bounded.
// 150,000 contact rows/hour/IP ≈ 3 whole 50k files or ~69 downloads of the
// current ~2,170-contact file from one shared IP. Reservation is one atomic
// upsert; a denied reservation does not inflate the counter.
const LIST_ROW_BUDGET=150000,LIST_WINDOW_SEC=3600;
const budgetEnsured=new WeakMap();
async function reserveListRows(env,request,rows){
  if(rows<=0)return {ok:true,remaining:LIST_ROW_BUDGET,retryAfter:0};
  await ensureOnce(budgetEnsured,env.DB,()=>
    env.DB.prepare("CREATE TABLE IF NOT EXISTS download_budget (key_hash TEXT PRIMARY KEY, window_started_at TEXT NOT NULL, rows_served INTEGER NOT NULL DEFAULT 0, last_token TEXT)").run());
  if(false)await env.DB.prepare("CREATE TABLE IF NOT EXISTS download_budget (key_hash TEXT PRIMARY KEY, window_started_at TEXT NOT NULL, rows_served INTEGER NOT NULL DEFAULT 0, last_token TEXT)").run();
  const ip=request.headers.get("cf-connecting-ip")||"unknown"; // 95: XFF spoofable
  const key=await sha256("ip:"+ip);
  const now=new Date(),nowS=sqlTime(now);
  const windowStartS=sqlTime(new Date(now.getTime()-LIST_WINDOW_SEC*1000));
  const token=[...crypto.getRandomValues(new Uint8Array(12))].map(x=>x.toString(16).padStart(2,"0")).join("");
  const row=await env.DB.prepare(
    `INSERT INTO download_budget (key_hash,window_started_at,rows_served,last_token)
     VALUES (?,?,?,?)
     ON CONFLICT(key_hash) DO UPDATE SET
       window_started_at=CASE WHEN window_started_at<=? THEN excluded.window_started_at ELSE window_started_at END,
       rows_served=CASE WHEN window_started_at<=? THEN excluded.rows_served
                        WHEN rows_served+excluded.rows_served<=? THEN rows_served+excluded.rows_served
                        ELSE rows_served END,
       last_token=CASE WHEN window_started_at<=? OR rows_served+excluded.rows_served<=?
                       THEN excluded.last_token ELSE last_token END
     RETURNING rows_served,last_token,window_started_at`)
    .bind(key,nowS,rows,token,windowStartS,windowStartS,LIST_ROW_BUDGET,windowStartS,LIST_ROW_BUDGET)
    .first();
  const ok=row?.last_token===token;
  const started=row?.window_started_at?new Date(String(row.window_started_at).replace(" ","T")+"Z"):now;
  const retryAfter=Math.max(1,Math.ceil((started.getTime()+LIST_WINDOW_SEC*1000-now.getTime())/1000));
  return {ok,remaining:Math.max(0,LIST_ROW_BUDGET-(row?.rows_served||0)),retryAfter};
}
// Signed continuation cursor (Issue 59): a page issued by us can continue
// without counting against the generous per-request cap (the rows budget
// still applies). Signing secret is generated once in D1 if no env secret.
const cursorSecretCache=new WeakMap();
async function cursorSecret(env){
  if(env.SEND_SECRET)return String(env.SEND_SECRET);
  const hit=cacheGet(cursorSecretCache,env.DB);
  if(hit)return hit;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS download_cursor_secret (id INTEGER PRIMARY KEY CHECK(id=1), secret TEXT NOT NULL)").run();
  const gen=[...crypto.getRandomValues(new Uint8Array(24))].map(x=>x.toString(16).padStart(2,"0")).join("");
  await env.DB.prepare("INSERT OR IGNORE INTO download_cursor_secret (id,secret) VALUES (1,?)").bind(gen).run();
  const row=await env.DB.prepare("SELECT secret FROM download_cursor_secret WHERE id=1").first();
  const secret=row?.secret||gen;cacheSet(cursorSecretCache,env.DB,secret);return secret;
}
async function makeCursor(env,offset,state,gender,phone,premium){
  const sig=(await sha256((await cursorSecret(env))+":"+offset+":"+state+":"+gender+":"+phone+":"+(premium?1:0))).slice(0,32);
  return offset+"."+sig;
}
async function validCursor(env,cursor,offset,state,gender,phone,premium){
  if(typeof cursor!=="string"||!cursor)return false;
  return cursor===await makeCursor(env,offset,state,gender,phone,premium);
}
// D1 rows_read emergency (2026-12-26): count/by-state aggregates were
// full contacts scans (x2 for count+waiting) on EVERY page load and
// reached 76% of the 5M/day free rows_read. Aggregates are now
// edge-cached 60s per colo (keyed by filter + premium + drop cutoff, so
// free/premium and pre/post-drop never mix); the download LIST itself
// is never cached. Mock DBs in tests bypass the edge cache.
const aggCache=env=>{
  try{return env.DB&&!env.DB._db&&typeof caches!=="undefined"?caches.default:null;}
  catch(e){return null;}
};
const aggKey=(kind,state,gender,premium,cutoff,extra="")=>
  new Request("https://agg-cache.thebetceo.internal/"+kind+
    "?state="+encodeURIComponent(state)+"&gender="+encodeURIComponent(gender)+
    "&premium="+(premium?1:0)+"&cutoff="+encodeURIComponent(cutoff||"")+
    "&x="+encodeURIComponent(extra));
const aggMemo=new Map(); // isolate layer over the edge cache (prod only)
async function aggGet(env,key){
  const c=aggCache(env);if(!c)return null;
  const memo=aggMemo.get(key.url);
  if(memo&&Date.now()-memo.at<300000)return memo.payload;
  try{const r=await c.match(key);
    if(!r)return null;
    const payload=await r.json();
    aggMemo.set(key.url,{at:Date.now(),payload});
    return payload;}catch(e){return null;}
}
async function aggPut(env,ctx,key,payload){
  const c=aggCache(env);if(!c)return;
  aggMemo.set(key.url,{at:Date.now(),payload});
  const put=c.put(key,new Response(JSON.stringify(payload),
    {headers:{"content-type":"application/json","cache-control":"public, max-age=300"}}))
    .catch(()=>{});
  if(ctx&&ctx.waitUntil)ctx.waitUntil(put);else await put;
}
// Count via indexed COUNT (waiting = small created_at range only).
// Aggregates edge-cached 300s: a 60s TTL still rescans ~2,166 rows
// every minute per colo all day (~3.1M rows/day/colo at steady
// traffic). Count may lag <=5min after a join; the drop cutoff is in
// the cache key so launch/drop counts switch exactly on time, and
// downloads use the 60s payload cache below.
async function computeCount(env,state,gender,premium,cutoff,states=[],premiumOnly=false){
  const conds=[],binds=[];
  if(cutoff){conds.push("contacts.created_at<=?");binds.push(cutoff);}
  if(gender!=="all"){conds.push("contacts.gender=?");binds.push(gender);}
  if(states.length){conds.push("contacts.city IN ("+states.map(()=>"?").join(",")+")");binds.push(...states);}
  else if(state!=="all"){conds.push("contacts.city=?");binds.push(state);}
  if(premiumOnly)conds.push("EXISTS (SELECT 1 FROM premium pv WHERE pv.phone=contacts.phone)");
  // The owner's contact is in every file, so every count holds it too.
  const where=conds.length?"WHERE ("+conds.join(" AND ")+") OR contacts.phone='"+OWNER+"'":"";
  const row=await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts "+where)
    .bind(...binds).first();
  let waiting=0;
  if(cutoff&&!premium){
    const w=await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM contacts WHERE contacts.created_at>?")
      .bind(cutoff).first();
    waiting=w?.n??0;
  }
  return {count:row?.n??0,waitingCount:waiting};
}
// Download payload in R2 + edge cache (Diana 2026-12-27, no paid
// upgrade): D1 is joins/premium/seen/settings only. The ordered
// contact rows for one filter live in a PRIVATE R2 object (binding
// CONTACTS_R2, bucket thebetceo-vcf-contacts; PROOFS accepted as a
// fallback binding), refreshed from D1 at most once per 60s per
// filter GLOBALLY, then edge+isolate cached 60s (internal fake-host
// key, never a public URL). A busy launch therefore costs ~one
// contacts scan per minute per filter instead of 2,166 rows per
// download, and downloads normally touch D1 only for the small
// premium/identity/seen/budget rows. Seen/duplicate filtering is
// applied in memory per user AFTER R2/cache, so no-duplicates is
// unchanged; premium strictness and the launch lock are checked
// BEFORE this loader is reached; free payloads are stripped of
// city/gender/id on serve exactly as before. A contact who
// joins/changes may take <=60s to appear in a file. If R2 is not
// bound yet, edge cache alone still serves (D1 scan <=1/min/colo).
// Mock DBs in tests bypass the edge cache (fresh reads, exact
// assertions) unless a fake R2 binding is supplied.
const listMemo=new Map();
const contactsR2=env=>{
  const b=env.CONTACTS_R2||env.PROOFS;
  return b&&typeof b.get==="function"&&typeof b.put==="function"?b:null;
};
async function r2ListRows(env,cacheId){
  const bucket=contactsR2(env);if(!bucket)return null;
  try{
    const key="contacts-payload/v1/"+await sha256(cacheId)+".json";
    const obj=await bucket.get(key);
    if(!obj)return null;
    const generatedAt=Number(obj.customMetadata?.generatedAt||0);
    if(!generatedAt||Date.now()-generatedAt>=60000)return null; // stale: refresh from D1
    const payload=await obj.json();
    return Array.isArray(payload?.rows)?payload.rows:null;
  }catch(e){return null;}
}
async function r2PutListRows(env,ctx,cacheId,rows){
  const bucket=contactsR2(env);if(!bucket||rows.length>20000)return;
  const put=(async()=>{
    const key="contacts-payload/v1/"+await sha256(cacheId)+".json";
    await bucket.put(key,JSON.stringify({rows}),{
      httpMetadata:{contentType:"application/json"},
      customMetadata:{generatedAt:String(Date.now())}});
  })().catch(()=>{});
  if(ctx&&ctx.waitUntil)ctx.waitUntil(put);else await put;
}
async function loadListRows(env,ctx,where,binds,cacheId){
  const bucket=Math.floor(Date.now()/60000);
  const key=aggKey("list",cacheId,"",false,"",String(bucket));
  const cacheable=!!aggCache(env); // mock DBs: always fresh
  const memo=cacheable?listMemo.get(key.url):null;
  if(memo&&Date.now()-memo.at<60000)return memo.rows;
  const cached=await aggGet(env,key);
  if(cached&&Array.isArray(cached.rows)){
    listMemo.set(key.url,{at:Date.now(),rows:cached.rows});
    return cached.rows;
  }
  const r2rows=await r2ListRows(env,cacheId);
  if(r2rows){
    if(cacheable)listMemo.set(key.url,{at:Date.now(),rows:r2rows});
    if(r2rows.length<=20000)await aggPut(env,ctx,key,{rows:r2rows});
    return r2rows;
  }
  const {results}=await env.DB.prepare(
    `SELECT contacts.id,contacts.name,contacts.phone,contacts.city,contacts.gender,contacts.created_at,
     EXISTS(SELECT 1 FROM premium p WHERE p.phone=contacts.phone) AS is_premium
     FROM contacts WHERE ${where}
     ORDER BY is_premium DESC, contacts.id ASC LIMIT 50000`)
    .bind(...binds).all();
  const rows=dedupeContacts(results);
  if(cacheable)listMemo.set(key.url,{at:Date.now(),rows});
  if(listMemo.size>64)listMemo.delete(listMemo.keys().next().value);
  if(rows.length<=20000)await aggPut(env,ctx,key,{rows});
  await r2PutListRows(env,ctx,cacheId,rows);
  return rows;
}
export const hourWords=h=>(h%12||12)+(h<12?"am":"pm");
export function dropWords(s){
  const names=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  const d=String(s.dropDays).split(",").map(Number).filter(n=>n>=0&&n<=6);
  return d.map(n=>names[n]).join("/")+" "+hourWords(+s.dropHourLagos);
}
export function lagosWhen(d){
  const l=new Date(new Date(d).getTime()+3600e3),m=l.getUTCMinutes();
  return ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][l.getUTCDay()]+" "+
    (m?(l.getUTCHours()%12||12)+":"+String(m).padStart(2,"0")+(l.getUTCHours()<12?"am":"pm"):hourWords(l.getUTCHours()));
}
const ownerMemo=new WeakMap();
async function ownerContact(env){
  const hit=cacheGet(ownerMemo,env.DB);
  if(hit&&Date.now()-hit.at<300000)return hit.row;
  const r=await env.DB.prepare("SELECT id,name,phone,city,gender,created_at FROM contacts WHERE phone=?").bind(OWNER).first().catch(()=>null);
  const row={id:0,name:"TheBetCeo",city:"Lagos",gender:null,created_at:null,...(r||{}),phone:OWNER,is_premium:1};
  cacheSet(ownerMemo,env.DB,{at:Date.now(),row});
  return row;
}
// What this number downloaded completely: for this filter, and for
// "everybody" (which holds every other filter's people too).
async function watermarks(env,phone,filter){
  const {results}=await env.DB.prepare("SELECT filter,cutoff,total FROM download_watermark WHERE phone=? AND filter IN (?,'all||all|0')")
    .bind(phone,filter).all().catch(()=>({results:[]}));
  const all=results.find(r=>r.filter==="all||all|0");
  return {own:results.find(r=>r.filter===filter)||null,
    all:all?.cutoff?String(all.cutoff).replace("T"," ").slice(0,19):null};
}
const downloadEventsEnsured=new WeakMap();
function ensureDownloadEvents(db){
  return ensureOnce(downloadEventsEnsured,db,async()=>{
      await db.prepare("CREATE TABLE IF NOT EXISTS download_events (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT, premium INTEGER NOT NULL DEFAULT 0, state TEXT, gender TEXT, n INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
      try{await db.prepare("ALTER TABLE download_events ADD COLUMN ip_hash TEXT").run();}catch(e){}
      try{await db.prepare("ALTER TABLE download_events ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
      try{await db.prepare("ALTER TABLE download_events ADD COLUMN next_offset INTEGER").run();}catch(e){}
  });
}
export async function onRequest(ctx){
  const {request,env}=ctx;
  if(!env.DB) return json({error:"database not bound yet"},503);
  const url=new URL(request.url);
  try{
    await ensureTables(env.DB);
    if(request.method==="GET"){ maybeNotifyTick(env,ctx);
      const action=url.searchParams.get("action")||"count";
      // Issue 57: count/by-state are rate-limited too (generous 120/hr/IP),
      // checked before the aggregate/settings queries they used to amplify.
      const state=url.searchParams.get("state")||"all";
      if(state!=="all"&&!STATES.includes(state)) return json({error:"bad state"},400);
      // Premium upgrades (Diana 2026-12-26): multiple states together +
      // Premium-only file. Validated/deduped here; enforced Premium below.
      const states=[...new Set((url.searchParams.get("states")||"").split(",").map(x=>x.trim()).filter(Boolean))];
      if(states.some(x=>!STATES.includes(x))) return json({error:"bad state"},400);
      const premiumOnly=["1","true"].includes((url.searchParams.get("premiumOnly")||"").toLowerCase());
      // Duplicate battle: mode=new excludes this number's server seen
      // (device-token verified); mode=whole repeats intentionally.
      // amount = typed exact amount (Premium), empty = all.
      const mode=(url.searchParams.get("mode")||"").toLowerCase();
      if(mode&&!["new","whole"].includes(mode)) return json({error:"bad mode"},400);
      const rawAmount=url.searchParams.get("amount");
      let amount=0;
      if(rawAmount!==null&&rawAmount.trim()!==""){
        amount=Number(rawAmount);
        if(!Number.isInteger(amount)||amount<1||amount>50000)
          return json({error:"bad amount",message:"Type an amount from 1 to 50,000, or leave it empty for all."},400);
      }
      const filterKey=states.join(",")+"|"+(premiumOnly?1:0);
      const phone=normalizePhone(url.searchParams.get("phone")||"");
      // Premium flag + settings (settings isolate-cached 30s) in parallel.
      // Issue 57 rate limit now applies only on an aggregate cache MISS:
      // a cache hit reads no contacts rows, so it cannot amplify D1.
      // STRICT (Diana 2026-12-27): Premium only with this number's
      // device identity token — typing a Premium number grants nothing.
      const [premiumRow,identity0,siteSettings]=await Promise.all([
        isPremium(env.DB,phone),seenIdentity(env,request,phone),getSettings(env.DB)]);
      // Diana unlocked Admin on this device = owner identity proof,
      // even with no/pruned device token. Only for OWNER number.
      let identity=identity0;
      if(!identity&&phone===OWNER){
        const m=String(request.headers.get("cookie")||"")
          .match(/(?:^|;\s*)tbc-admin-session=([0-9a-f]{64})(?:;|$)/);
        if(m){
          // Signed fallback session (D1 session insert failed at
          // login, 2026-12-27) verifies from the secret alone.
          if(await isSignedAdminSessionToken(env,m[1]))identity=true;
          else try{
            const sess=await env.DB.prepare(
              "SELECT expires_at FROM admin_sessions WHERE token_hash=?")
              .bind(await sha256(m[1])).first();
            if(sess&&new Date(String(sess.expires_at).replace(" ","T")+"Z")>new Date())
              identity=true;
          }catch(e){}
        }
      }
      const premium=premiumRow&&identity;
      // Premium number on a device with no identity token (owner app
      // partition that never unlocked Admin, or a pruned token): say
      // exactly that — never a generic "check your connection".
      const identityRequired=premiumRow&&!identity;
      const identityMsg=phone===OWNER
        ?"Owner identity not recognised on this device yet — open ⭐ Admin, unlock once, then come back and download again."
        :"Premium is active on this number, but this device is not recognised yet — open your profile page once on this phone, then download again.";
      const {last,next}=dropTimesFrom(siteSettings);
      const LAUNCH=new Date("2026-12-26T08:15:00Z"); const cutoff=premium?null:sqlTime(last>LAUNCH?last:LAUNCH);
      const meta={premium,identityRequired,nextDrop:next.toISOString(),lastDrop:last.toISOString(),
waiting:!premium,settings:{premiumPriceNgn:siteSettings.premiumPriceNgn,announcement:siteSettings.announcement,maintenance:siteSettings.maintenance,downloadsOpen:!!siteSettings.downloadsOpen||Date.now()>=new Date(siteSettings.launchAt||0).getTime(),launchAt:siteSettings.launchAt}};
      const gender=(url.searchParams.get("gender")||"all").toLowerCase();
      if(!["all","male","female"].includes(gender)) return json({error:"bad gender"},400);
      // Free: everyone (all states, all gender) but only contacts released at Mon/Wed/Fri 8pm drop.
      // Premium: anytime + specific state + gender filter.
      // Same rule for list, count AND by-state (Issue 89): filtered
      // counts are part of the Premium value, not a free leak.
      // LAUNCH (Diana 2026-12-27): free downloads locked until Sunday
      // 2026-12-27 20:00 Lagos; Premium downloads anytime, always.
      // At launch free opens for everybody (extra drop), then normal
      // Mon/Wed/Fri. New seen excludes Sunday downloads on Monday.
      const launchAt=new Date(siteSettings.launchAt||"2026-12-27T19:00:00.000Z");
      if(action==="list"&&identityRequired&&(premiumOnly||amount||state!=="all"||states.length||gender!=="all"||Date.now()<launchAt.getTime()))
        return json({error:"identity required",message:identityMsg,...meta},403);
      if(action==="list"&&!premium&&Date.now()<launchAt.getTime())
        return json({error:"downloads locked",message:"Downloads open "+lagosWhen(launchAt)+" Nigeria time 🔒 Premium ⭐ can download anytime.",...meta},403);
      if(!premium&&(state!=="all"||states.length||gender!=="all"||premiumOnly||amount||action==="directory"))
        return json({error:identityRequired?"identity required":"premium batch",message:identityRequired?identityMsg:"Free is everybody together at the "+dropWords(siteSettings)+" drop. Premium ₦"+Number(siteSettings.premiumPriceNgn||1000).toLocaleString("en-NG")+" one-time: Premium-only file, multiple states, Male/Female filter, verified directory, download anytime, anyday.",...meta},403);
      // LOCKED (owner 2026-12-27): no gender or state saved for this number
      // -> the profile page asks for it first, then the file opens.
      if(action==="list"&&phone&&phone!==OWNER){
        const me=await env.DB.prepare("SELECT gender,city FROM contacts WHERE phone=?").bind(phone).first();
        if(me&&(!["male","female"].includes(me.gender)||!STATES.includes(me.city)))
          return json({error:"complete profile",needProfile:true,
            message:"Choose your correct gender and state on your profile page and save it. Then your download opens.",...meta},403);
      }
      if(action==="directory"){
        // Verified members directory/search (Premium only). Reads the
        // small premium table joined by phone PK, capped 50, rate-limited
        // — never a per-load contacts scan.
        if(await rateLimited(env,request,"directory",60,3600))
          return json({error:"too many searches, try again later",retryAfter:3600,...meta},429,{"retry-after":"3600"});
        const q=(url.searchParams.get("q")||"").trim().slice(0,40);
        const like="%"+q.replace(/[\\%_]/g,"\\$&")+"%";
        const {results}=await env.DB.prepare(
          `SELECT contacts.name,contacts.phone,contacts.city,contacts.gender
           FROM premium JOIN contacts ON contacts.phone=premium.phone
           WHERE (?='' OR contacts.name LIKE ? ESCAPE '\\' OR contacts.phone LIKE ? ESCAPE '\\' OR contacts.city LIKE ? ESCAPE '\\')
           ORDER BY contacts.id ASC LIMIT 50`).bind(q,like,like,like).all();
        return json({members:results.map(c=>({name:contactName(c.name,c.phone,true),phone:c.phone,city:c.city,gender:c.gender})),...meta});
      }
      // free: only released contacts (created_at<=cutoff)
      const gfilter=gender==="all"?"":" AND contacts.gender='"+gender+"'";
      const vis=cutoff?"contacts.created_at<=?":"1=1";
      if(action==="count"&&mode==="new"&&await seenIdentity(env,request,phone)){
        // Unseen count WITHOUT scanning every contact per user (the
        // remaining launch burn: old code SELECTed all phones + all
        // seen on every page load). Total comes from the 300s edge
        // aggregate; only this number's seen intersection is read
        // (0 rows for a new user, PK-indexed after). 60s isolate memo.
        // No IP rate limit: device token proves the number (shared
        // carrier NAT 429'd Diana before).
        const memoKey=[phone,state,states.join(","),gender,premiumOnly?1:0,cutoff||""].join("|");
        const hit=newCountMemo.get(memoKey);
        if(hit&&Date.now()-hit.at<60000)
          return json({count:hit.count,serverSeen:true,filters:{state,states,gender,premiumOnly},...meta});
        const aggKey2=aggKey("count",state,gender,premium,cutoff,filterKey);
        let agg=await aggGet(env,aggKey2);
        if(!agg){agg=await computeCount(env,state,gender,premium,cutoff,states,premiumOnly);
          await aggPut(env,ctx,aggKey2,agg);}
        const {own:wm,all:wmAll}=await watermarks(env,phone,[state,states.join(","),gender,premiumOnly?1:0].join("|"));
        if(wm){
          const count=Math.max(0,(agg.count||0)-(wm.total||0));
          newCountMemo.set(memoKey,{at:Date.now(),count});
          return json({count,serverSeen:true,filters:{state,states,gender,premiumOnly},...meta});
        }
        const cityCond2=states.length?" AND contacts.city IN ("+states.map(()=>"?").join(",")+")":(state==="all"?"":" AND contacts.city=?");
        const premCond2=premiumOnly?" AND EXISTS (SELECT 1 FROM premium pv WHERE pv.phone=contacts.phone)":"";
        const binds2=[phone,...(cutoff?[cutoff]:[]),...(states.length?states:(state==="all"?[]:[state]))];
        if(wmAll){ // everybody downloaded before: only later people can be new
          const nw=await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts WHERE "+vis+gfilter+cityCond2+premCond2+
            " AND contacts.created_at>? AND contacts.phone<>? AND NOT EXISTS (SELECT 1 FROM download_seen ds WHERE ds.phone=? AND ds.contact_phone=contacts.phone)")
            .bind(...binds2.slice(1),wmAll,OWNER,phone).first();
          newCountMemo.set(memoKey,{at:Date.now(),count:nw?.n||0});
          return json({count:nw?.n||0,serverSeen:true,filters:{state,states,gender,premiumOnly},...meta});
        }
        const seenRow=await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM download_seen ds JOIN contacts ON contacts.phone=ds.contact_phone "+
          "WHERE ds.phone=? AND (("+vis+gfilter+cityCond2+premCond2+") OR contacts.phone='"+OWNER+"')")
          .bind(...binds2).first();
        const count=Math.max(0,(agg.count||0)-(seenRow?.n||0));
        newCountMemo.set(memoKey,{at:Date.now(),count});
        return json({count,serverSeen:true,filters:{state,states,gender,premiumOnly},...meta});
      }
      if(action==="count"||action==="by-state"){
        const key=aggKey(action,state,gender,premium,cutoff,filterKey);
        let agg=await aggGet(env,key);
        if(!agg){
          // 600/hr/IP on cache MISS only: Nigerian carrier NAT puts many
          // real users behind one IP; hits never count (60s edge cache).
          if(await rateLimited(env,request,"contacts-count",600,3600))
            return json({error:"too many requests from this connection, try again later",retryAfter:3600},429,{"retry-after":"3600"});
          if(action==="count"){
            agg=await computeCount(env,state,gender,premium,cutoff,states,premiumOnly);
          }else{
            // Honour the same state/gender filters as list/count (Issue 89).
            const binds=[...(cutoff?[cutoff]:[]),...(states.length?states:(state==="all"?[]:[state]))];
            const cityCond=states.length?" AND city IN ("+states.map(()=>"?").join(",")+")":(state==="all"?"":" AND city=?");
            const premCond=premiumOnly?" AND EXISTS (SELECT 1 FROM premium pv WHERE pv.phone=contacts.phone)":"";
            const {results}=await env.DB.prepare("SELECT city,COUNT(*) AS n FROM contacts WHERE "+vis+gfilter+cityCond+premCond+" GROUP BY city").bind(...binds).all();
            const byState={};let total=0;for(const r of results){byState[r.city]=r.n;total+=r.n;}
            agg={total,states:byState};
          }
          await aggPut(env,ctx,key,agg);
        }
        return json({...agg,filters:{state,states,gender,premiumOnly},...meta});
      }
      if(action==="list"){
        // Explicit pagination (Issue 100): never silently truncate.
        const rawLimit=url.searchParams.get("limit");
        const numLimit=rawLimit===null||rawLimit.trim()===""?NaN:Number(rawLimit);
        const limit=Number.isFinite(numLimit)
          ?Math.min(50000,Math.max(1,Math.round(numLimit))):50000;
        const rawOffset=Number(url.searchParams.get("offset"));
        const offset=Number.isFinite(rawOffset)?Math.max(0,Math.round(rawOffset)):0;
        const cityCond=states.length?" AND city IN ("+states.map(()=>"?").join(",")+")":(state==="all"?"":" AND city=?");
        const premCond=premiumOnly?" AND EXISTS (SELECT 1 FROM premium pv WHERE pv.phone=contacts.phone)":"";
        const where=`${vis}${gfilter}${cityCond}${premCond}`;
        const binds=[...(cutoff?[cutoff]:[]),...(states.length?states:(state==="all"?[]:[state]))];
        // Payload from 60s edge/isolate cache (one scan per colo per
        // filter per minute); seen filtered in memory per user, so
        // duplicates battle is exact and downloads cost ~0 D1 rows.
        const found=await loadListRows(env,ctx,where,binds,
          [state,states.join(","),gender,premiumOnly?1:0,cutoff||""].join("|"));
        // LOCKED (owner 2026-12-27): the owner's contact is number 1 in
        // every file, whatever state, gender or amount was asked. It counts
        // inside a typed amount, and New contacts leaves it out for a phone
        // that already has it, like every other number.
        const rows=[found.find(c=>c.phone===OWNER)||await ownerContact(env),
          ...found.filter(c=>c.phone!==OWNER)];
        const total=rows.length;
        const serverSeen=(mode==="new"||amount>0)&&await seenIdentity(env,request,phone);
        const seen=serverSeen?await loadSeen(env,phone):new Set();
        // Full-file watermark: contacts released up to its cutoff are
        // already downloaded — no 2,166 seen rows written per user
        // (rows_written free cap is only 100k/day).
        let wmCutoff=null;
        if(serverSeen){
          const {own,all}=await watermarks(env,phone,[state,states.join(","),gender,premiumOnly?1:0].join("|"));
          const ownAt=own?.cutoff?String(own.cutoff).replace("T"," ").slice(0,19):"";
          wmCutoff=[ownAt,all||""].sort().pop()||null;
        }
        const isSeen=c=>seen.has(c.phone)||
          (wmCutoff&&(c.phone===OWNER||(c.created_at&&String(c.created_at)<=wmCutoff)));
        const want=amount||limit;
        let results,exhausted,scanned;
        if(!serverSeen&&!amount){
          results=rows.slice(offset,offset+limit);
          scanned=results.length;
          exhausted=offset+scanned>=total;
        }else{
          // Typed amount = UP TO that many unseen; fewer unseen ->
          // only those; none -> empty + noNewContacts. NEVER fill
          // with already-downloaded contacts (Diana 2026-12-27).
          results=[];scanned=0;exhausted=true;
          for(let i=offset;i<rows.length;i++){
            scanned++;
            if(isSeen(rows[i]))continue;
            results.push(rows[i]);
            if(results.length>=want){exhausted=i>=rows.length-1;break;}
          }
        }
        const truncated=!exhausted;
        const nextOffset=truncated?offset+scanned:null;
        const budget=await reserveListRows(env,request,results.length);
        if(!budget.ok)
          return json({error:"too many downloads from this connection, try again later",
            retryAfter:budget.retryAfter,remainingRows:budget.remaining,...meta},
            429,{"retry-after":String(budget.retryAfter)});
        // One person alone (the owner) is no download, unless that is the file.
        if(offset===0&&(results.length>1||(results.length&&exhausted&&total<=1))){
          try{await ensureDownloadEvents(env.DB);
          const ipHash=await sha256("ip:"+(request.headers.get("cf-connecting-ip")||"unknown"));
          await env.DB.prepare(
            `INSERT INTO download_events (phone,premium,state,gender,n,ip_hash,truncated,next_offset)
             SELECT ?,?,?,?,?,?,?,?
             WHERE NOT EXISTS (SELECT 1 FROM download_events
               WHERE state=? AND gender=? AND created_at>datetime('now','-10 minutes')
                 AND ((? IS NOT NULL AND phone=?) OR (? IS NULL AND phone IS NULL AND ip_hash=?)))`)
            .bind(phone||null,premium?1:0,(states.length?states.join(","):state)+(premiumOnly?"|premium-only":""),gender,results.length,ipHash,truncated?1:0,nextOffset,
                  (states.length?states.join(","):state)+(premiumOnly?"|premium-only":""),gender,phone||null,phone||null,phone||null,ipHash).run();}catch(e){}
        }
        // Issue 56: free payload carries no city/gender/id/is_premium.
        const contacts=results.map(c=>premium
          ?{id:c.id,name:contactName(c.name,c.phone,!!c.is_premium),phone:c.phone,
            city:c.city,gender:c.gender,is_premium:c.is_premium,premium:!!c.is_premium}
          :{name:contactName(c.name,c.phone,!!c.is_premium),phone:c.phone});
        const noNewContacts=(mode==="new"||amount>0)&&contacts.length===0&&exhausted;
        return json({contacts,total,truncated,nextOffset,serverSeen,mode:mode||null,amount:amount||null,
          requestedAmount:amount||null,returned:contacts.length,unseenExhausted:exhausted,
          fewerThanRequested:!!amount&&contacts.length<amount&&exhausted,noNewContacts,
          message:noNewContacts?"No new contacts available at the moment — you have already downloaded all the contacts available. No already-downloaded contacts were added.":null,
          nextCursor:truncated?await makeCursor(env,nextOffset,state+"|"+filterKey,gender,phone,premium):null,
          remainingRows:budget.remaining,
          filters:{state,states,gender,premiumOnly},...meta});
      }
      return json({error:"bad action"},400);
    }
    if(request.method==="POST"){
      let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
      // Issue 63: null/array/string/number bodies are 400, never a 500.
      if(!isPlainObject(body)) return json({error:"bad json"},400);
      const phone=normalizePhone(body.phone);
      // Duplicate battle: mark/reset this number's server seen. Device
      // token required — nobody can mark/reset another number's seen.
      if(body.action==="mark-seen"||body.action==="reset-seen"){
        if(!phone) return json({error:"bad phone"},400);
        if(await rateLimited(env,request,"mark-seen",600,3600))
          return json({error:"too many requests, try again later"},429);
        if(!(await seenIdentity(env,request,phone,body)))
          return json({error:"device not recognised for this number"},403);
        if(body.action==="reset-seen"){
          await env.DB.prepare("DELETE FROM download_seen WHERE phone=?").bind(phone).run();
          await env.DB.prepare("DELETE FROM download_watermark WHERE phone=?").bind(phone).run().catch(()=>{});
          for(const k of [...newCountMemo.keys()])if(k.startsWith(phone+"|"))newCountMemo.delete(k);
          return json({ok:true,reset:true});
        }
        const phones=[...new Set((Array.isArray(body.phones)?body.phones:[])
          .slice(0,50000).map(phoneKey).filter(Boolean))];
        const wmIn=body.watermark;
        const wmValid=wmIn&&typeof wmIn.filter==="string"&&wmIn.filter.length<=200&&
          Number.isInteger(wmIn.total)&&wmIn.total>=0&&wmIn.total<=50000&&
          typeof wmIn.cutoff==="string"&&wmIn.cutoff;
        if(wmValid){
          await env.DB.prepare(
            "INSERT INTO download_watermark (phone,filter,cutoff,total) VALUES (?,?,?,?) "+
            "ON CONFLICT(phone,filter) DO UPDATE SET cutoff=excluded.cutoff,total=excluded.total")
            .bind(phone,wmIn.filter,wmIn.cutoff.slice(0,30),wmIn.total).run().catch(()=>{});
          for(const k of [...newCountMemo.keys()])if(k.startsWith(phone+"|"))newCountMemo.delete(k);
          return json({ok:true,marked:phones.length,watermark:true});
        }
        // One command with the list as JSON: a command may hold only 100
        // values on D1, so the old 200-value command failed for real.
        for(let i=0;i<phones.length;i+=2000)
          await env.DB.prepare(
            "INSERT OR IGNORE INTO download_seen (phone,contact_phone) SELECT ?,value FROM json_each(?)")
            .bind(phone,JSON.stringify(phones.slice(i,i+2000))).run();
        // Watermark only from a FULL New download (client sends it);
        // a partial mark without one clears it so count stays exact
        // via intersection. Self-only data, device-token required.
        const wm=body.watermark;
        if(wm&&typeof wm.filter==="string"&&wm.filter.length<=200&&
           Number.isInteger(wm.total)&&wm.total>=0&&wm.total<=50000){
          await env.DB.prepare(
            "INSERT INTO download_watermark (phone,filter,cutoff,total) VALUES (?,?,?,?) "+
            "ON CONFLICT(phone,filter) DO UPDATE SET cutoff=excluded.cutoff,total=excluded.total")
            .bind(phone,wm.filter,typeof wm.cutoff==="string"?wm.cutoff.slice(0,30):null,wm.total).run().catch(()=>{});
        }else if(phones.length){
          await env.DB.prepare("DELETE FROM download_watermark WHERE phone=?").bind(phone).run().catch(()=>{});
        }
        for(const k of [...newCountMemo.keys()])if(k.startsWith(phone+"|"))newCountMemo.delete(k);
        return json({ok:true,marked:phones.length});
      }
      // Diana 2026-12-26: pressing Save with a number already in the
      // file (including the 2,000+ imported contacts) must say so
      // IMMEDIATELY — before name/state/gender are even checked — and
      // never create a duplicate. A different number can still be
      // saved normally. Normalized phone, so 0706... = +234706....
      if(body.action==="check-number"){
        if(!phone) return json({error:"bad phone"},400);
        if(await rateLimited(env,request,"check-number",600,3600))
          return json({error:"too many requests, try again later"},429);
        const exists=await env.DB.prepare("SELECT phone FROM contacts WHERE phone=?").bind(phone).first();
        return json({ok:true,exists:!!exists,alreadyAdded:!!exists,phone,
          message:exists?"✅ This number has already been added. You don't need to add it again — no duplicate was created.":null});
      }
      if(await rateLimited(env,request,"register",300,3600) /* carrier NAT launch */) return json({error:"too many registrations from this connection, try again later"},429);
      const adminProof=!!(env.SEND_SECRET&&request.headers.get("x-send-secret")===env.SEND_SECRET);
      if(body.action==="set-gender"){ // Settings: store gender in D1 for Male/Female filtering
        const gender=String(body.gender||"").toLowerCase();
        if(!phone) return json({error:"bad phone"},400);
        if(!["male","female"].includes(gender)) return json({error:"bad gender"},400);
        // Maintenance pauses this write too (Issues 88/107).
        const paused=await writeGuard(env,"registration");
        if(paused)return json({error:paused},403);
        // First set (imported contacts with no gender yet) stays open —
        // that is the profile-page flow. Atomic (Issue 62): exactly one
        // concurrent first set wins; the loser re-reads below.
        // The state is saved the same way, only while none is known.
        const newCity=String(body.city||"").trim();
        if(newCity&&!STATES.includes(newCity))return json({error:"bad state"},400);
        if(newCity)await env.DB.prepare(
          "UPDATE contacts SET city=? WHERE phone=? AND (city IS NULL OR city NOT IN ('"+STATES.join("','")+"'))")
          .bind(newCity,phone).run();
        const first=await env.DB.prepare(
          "UPDATE contacts SET gender=? WHERE phone=? AND (gender IS NULL OR gender NOT IN ('male','female')) RETURNING gender,city")
          .bind(gender,phone).first();
        if(first)return json({ok:true,gender,city:first.city});
        const cur=await env.DB.prepare("SELECT gender FROM contacts WHERE phone=?").bind(phone).first();
        if(!cur) return json({error:"number not registered yet — save your contact first"},404);
        if(cur.gender===gender)return json({ok:true,gender}); // idempotent
        // CHANGING a saved gender needs owner proof (Issue 88), strictly
        // bound to this phone (Issue 66), or Diana's secret.
        if(!adminProof){
          if(proofPresented(body)){
            const st=await securityStatus(env,request,"activation",body.deviceId);
            if(st.locked)return json({error:"Banned for 24 hours after 2 wrong security proofs. Message the owner on WhatsApp.",locked:true,lockedUntil:st.until},429);
            if(!(await strictPhoneProof(env,phone,body))){
              const f=await recordFail(env,request,"activation",body.deviceId,phone);
              return json({error:"proof required",message:"Your gender is already saved. Message TheBetCeo on WhatsApp to change it.",triesLeft:f.triesLeft,locked:f.locked},403);
            }
          }else return json({error:"proof required",message:"Your gender is already saved. Message TheBetCeo on WhatsApp to change it."},403);
        }
        // Guard on the value we read: a concurrent change wins, we 409
        // instead of silently overwriting it (Issue 62).
        const upd=await env.DB.prepare(
          "UPDATE contacts SET gender=? WHERE phone=? AND gender=? RETURNING gender")
          .bind(gender,phone,cur.gender).first();
        if(!upd)return json({error:"gender was just changed — reload and try again"},409);
        return json({ok:true,gender});
      }
      // Registration, plus proven correction of a squatted/wrong listing
      // (Issue 55): action:"correct" (or re-registering the same number)
      // with strict ownership proof or Diana's secret replaces
      // name/state/gender and marks the row proven. Without proof a
      // duplicate still 409s and changes nothing.
      const correcting=body.action==="correct"||body.action==="update-contact";
      if(body.action!==undefined&&body.action!==null&&body.action!==""&&!correcting)
        return json({error:"bad action",actions:["check-number","set-gender","correct","mark-seen","reset-seen"]},400);
      const paused=await writeGuard(env,"registration");
      if(paused)return json({error:paused},403);
      const city=String(body.city||"").trim();
      const baseName=cleanNameBase(body.name);
      if(!phone||(phone!==OWNER&&!looksReal(phone)))
        return json({error:"bad phone",message:"That number is not complete or not a real Nigerian number. Check it and try again, e.g. 08031234567."},400);
      if(!STATES.includes(city)) return json({error:"bad state"},400);
      if(!baseName) return json({error:"bad name"},400);
      const gender=String(body.gender||"").toLowerCase();
      if(!["male","female"].includes(gender)) return json({error:"bad gender"},400);
      const name=phone===OWNER?"TheBetCeo":contactName(baseName,phone,false);
      // Ban check before any proof is evaluated (same rule as hide/show):
      // a banned guesser cannot use a correct guess to slip past the ban.
      if(proofPresented(body)&&!adminProof){
        const st=await securityStatus(env,request,"activation",body.deviceId);
        if(st.locked)return json({error:"Banned for 24 hours after 2 wrong security proofs. Message the owner on WhatsApp.",locked:true,lockedUntil:st.until},429);
      }
      const proven=adminProof||(proofPresented(body)&&await strictPhoneProof(env,phone,body));
      if(!correcting){
        // Atomic insert (Issue 62): one concurrent registration wins.
        const ins=await env.DB.prepare(
          "INSERT INTO contacts (name,phone,city,gender,proven) VALUES (?,?,?,?,?) ON CONFLICT(phone) DO NOTHING RETURNING id")
          .bind(name,phone,city,gender,proven?1:0).first();
        if(ins){
          // Diana 2026-12-26: NO push per new joiner (spam). Premium
          // gets one new-contacts count on drop days (notify-cron).
          // Automatic picture/profile on this phone forever: secure
          // device token issued now, stored silently (Diana 2026-12-26).
          const deviceToken=await issueDeviceToken(env.DB,phone).catch(()=>null);
          return json({ok:true,proven:!!proven,deviceToken},201,
            deviceToken?{"set-cookie":deviceCookie(deviceToken)}:{});
        }
        // Duplicate: fall through to proven correction below.
      }
      if(!proven){
        if(proofPresented(body)&&!adminProof){
          const f=await recordFail(env,request,"activation",body.deviceId,phone);
          return json({error:"exists",message:"That proof does not match this number. Message TheBetCeo on WhatsApp to correct your listing.",triesLeft:f.triesLeft,locked:f.locked},403);
        }
        const exists=await env.DB.prepare("SELECT phone FROM contacts WHERE phone=?").bind(phone).first();
        if(!exists)return json({error:"number not registered yet — save your contact first"},404);
        return json({error:"exists",exists:true,alreadyAdded:true,phone,
          message:"✅ This number has already been added. You don't need to add it again — no duplicate was created. If you want to add a different number, change the number and save that one. If the name/state on this number is wrong, message TheBetCeo on WhatsApp to correct it."},409);
      }
      const upd=await env.DB.prepare(
        "UPDATE contacts SET name=?,city=?,gender=?,proven=1 WHERE phone=? RETURNING phone")
        .bind(name,city,gender,phone).first();
      if(!upd)return json({error:"number not registered yet — save your contact first"},404);
      const deviceToken=await issueDeviceToken(env.DB,phone).catch(()=>null);
      return json({ok:true,corrected:true,proven:true,deviceToken},200,
        deviceToken?{"set-cookie":deviceCookie(deviceToken)}:{});
    }
    return json({error:"method not allowed"},405);
  }catch(e){console.error(e);return json({error:"server error"},500);}
}
