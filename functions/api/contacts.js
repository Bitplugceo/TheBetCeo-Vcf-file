// /api/contacts D1 DB. Free: Mon/Thu 8pm-8am Lagos window only (strict from 2026-12-28 20:00 Lagos); only contacts released at last drop.
// Premium (verified phone in premium table): anytime, all-states/whole, priority+verified in list.
export const STATES=["Abia","Adamawa","Akwa Ibom","Anambra","Bauchi","Bayelsa","Benue","Borno","Cross River","Delta","Ebonyi","Edo","Ekiti","Enugu","Gombe","Imo","Jigawa","Kaduna","Kano","Katsina","Kebbi","Kogi","Kwara","Lagos","Nasarawa","Niger","Ogun","Ondo","Osun","Oyo","Plateau","Rivers","Sokoto","Taraba","Yobe","Zamfara","FCT"];
const OWNER="+2347069260719";
import {rateLimited,writeGuard,sha256,adminSession} from "./security.js";
import {getSettings,dropTimesFrom,releasedAt,freeDropState} from "./settings.js";
import {maybeNotifyTick} from "./notify-cron.js";
import {loggedIn,NEED_LOGIN} from "./device-token.js";
import {startLogin} from "./account.js";
import {markFileSaved,ensureSaveReminders,SAVED_SQL} from "./save-reminder.js";
import {autoMessages} from "./auto-messages.js";
import {ensureOnce,cacheGet,cacheSet} from "./ensure-cache.js";
const json=(o,s=200,headers={})=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store",...headers}});
const isPlainObject=v=>!!v&&typeof v==="object"&&!Array.isArray(v);
// Clean a display name (Issue 61): C0/C1 controls, bidi overrides/isolates
// (U+202A-202E, U+2066-2069, U+200E/200F), other format controls and lone
// surrogates are stripped, vCard separators ; , \ become spaces (the client
// also escapes them, but a stored separator must never reach a file), and
// truncation is by code point so an emoji is never split into U+FFFD.
// LOCKED (owner 2026-12-28): a name in the file has no emoji. Letters made as
// boxes or circles become normal letters first, so such a name is not lost.
// A name with no letter and no number left is no name.
const BOXED=/[\u24b6-\u24e9\u{1f130}-\u{1f149}\u{1f150}-\u{1f169}\u{1f170}-\u{1f189}]/gu;
const plainLetter=ch=>{const c=ch.codePointAt(0);
  return String.fromCharCode(65+(c<0x24d0?c-0x24b6:c<0x24ea?c-0x24d0:c<0x1f150?c-0x1f130:c<0x1f170?c-0x1f150:c-0x1f170));};
const noEmoji=s=>s.replace(BOXED,plainLetter)
  .replace(/[\ufe0e\ufe0f\u200d\u20e3\u{e0020}-\u{e007f}]/gu,"")
  .replace(/[\p{Extended_Pictographic}\p{So}\u{1f3fb}-\u{1f3ff}]/gu," ");
export function cleanNameBase(name){
  let base=String(name??"")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g," ")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u2060\ufeff]/g,"")
    .replace(/[✅⭐]\ufe0f?/gu," ")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,"")
    .replace(/[;,\\]/g," ");
  base=noEmoji(base).replace(/\s+/g," ").trim();
  let prev;
  do{prev=base;
    base=base.replace(/[✅⭐]/gu," ").replace(/\s+/g," ")
             .replace(/(?:\s*\.TBC)+$/i,"")
             .replace(/^[\s?]+|[\s?]+$/g,""); // "?" is what a broken emoji leaves
  }while(base!==prev);
  base=[...base].slice(0,80).join("").replace(/[\u200d\ufe0f]+$/,"").trim();
  // Truncation can expose a trailing badge/suffix fragment; normalise again.
  do{prev=base;
    base=base.replace(/(?:\s*[✅⭐])+$/,"").replace(/(?:\s*\.TBC)+$/i,"").trim();
  }while(base!==prev);
  return /[\p{L}\p{N}]/u.test(base)?base:"";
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
  const base=cleanNameBase(name)||"Contact "+String(phone||"").slice(-4); // the name was only emojis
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
// Drops Mon(1)/Thu(4) 20:00 Africa/Lagos = 19:00 UTC. Returns {last,next} Dates.
export function dropTimes(now=new Date()){
  const drops=[];
  for(let off=-8;off<=8;off++){const d=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+off,19,0,0));if([1,4].includes(d.getUTCDay()))drops.push(d);}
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
  await tidyNames(db);
  await startLogin(db); // before anybody asks who is verified
}
// The saved names without their emojis (owner 2026-12-28). Only the name
// changes: the number, the day it was saved and what everybody already
// downloaded stay, so nobody is "new" again. The name of before is kept in
// names_before. A name somebody changes at the same moment is left alone.
export async function tidyNames(db){
  try{
    await db.prepare("CREATE TABLE IF NOT EXISTS names_before (phone TEXT PRIMARY KEY, name TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    const {results}=await db.prepare("SELECT phone,name FROM contacts WHERE (name GLOB '*[^ -~]*' OR name LIKE '%?%') AND phone<>?").bind(OWNER).all();
    const rows=results.map(c=>[c.phone,c.name,contactName(c.name,c.phone,false)]).filter(r=>r[1]!==r[2]);
    for(let i=0;i<rows.length;i+=500){
      const part=JSON.stringify(rows.slice(i,i+500));
      await db.batch([
        db.prepare("INSERT OR IGNORE INTO names_before (phone,name) SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?)").bind(part),
        db.prepare("UPDATE contacts SET name=j.n FROM (SELECT json_extract(value,'$[0]') AS p,json_extract(value,'$[1]') AS o,json_extract(value,'$[2]') AS n FROM json_each(?)) AS j WHERE contacts.phone=j.p AND contacts.name=j.o").bind(part)]);
    }
    return rows.length;
  }catch(e){console.error("tidy names",e&&e.message);return 0;} // files are clean without it; tomorrow again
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
async function loadSeen(env,phone){
  const {results}=await env.DB.prepare(
    "SELECT contact_phone FROM download_seen WHERE phone=?").bind(phone).all();
  return new Set(results.map(r=>phoneKey(r.contact_phone)));
}
const newCountMemo=new Map(); // 30s isolate memo, download list stays fresh
// Rows-served download budget (Issue 59). LOCKED (owner 2026-12-27): it
// counts for each PERSON, not for each connection: many phones share one MTN
// or Airtel address, and nobody may block another one. A file is only for who
// is logged in, so the number is always known and proven here.
// 150,000 contacts an hour for one person is about 69 whole files of now.
// Reservation is one atomic upsert; a denied one does not raise the counter.
const LIST_ROW_BUDGET=150000,LIST_WINDOW_SEC=3600;
const budgetEnsured=new WeakMap();
async function reserveListRows(env,phone,rows){
  if(rows<=0)return {ok:true,remaining:LIST_ROW_BUDGET,retryAfter:0};
  await ensureOnce(budgetEnsured,env.DB,()=>
    env.DB.prepare("CREATE TABLE IF NOT EXISTS download_budget (key_hash TEXT PRIMARY KEY, window_started_at TEXT NOT NULL, rows_served INTEGER NOT NULL DEFAULT 0, last_token TEXT)").run());
  const key=await sha256("phone:"+phone);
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
async function aggPut(env,ctx,key,payload,ttl=300000){
  const c=aggCache(env);if(!c)return;
  aggMemo.set(key.url,{at:Date.now(),payload});
  const put=c.put(key,new Response(JSON.stringify(payload),
    {headers:{"content-type":"application/json","cache-control":"public, max-age="+ttl/1000}}))
    .catch(()=>{});
  if(ctx&&ctx.waitUntil)ctx.waitUntil(put);else await put;
}
// Count via indexed COUNT (waiting = small created_at range only).
// Aggregates edge-cached 300s: a 60s TTL still rescans ~2,166 rows
// every minute per colo all day (~3.1M rows/day/colo at steady
// traffic). Count may lag <=5min after a join; the drop cutoff is in
// the cache key so drop counts switch exactly on time, and
// downloads use the 60s payload cache below.
// LOCKED (owner 2026-12-27): a new number waits for the drop, a Premium ⭐
// number does not: it is in the free file at once.
const RELEASED="(contacts.created_at<=? OR EXISTS (SELECT 1 FROM premium pr WHERE pr.phone=contacts.phone))";
async function computeCount(env,state,gender,premium,cutoff,states=[],premiumOnly=false){
  const conds=[],binds=[];
  if(cutoff){conds.push(RELEASED);binds.push(cutoff);}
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
      "SELECT COUNT(*) AS n FROM contacts WHERE contacts.created_at>? AND NOT EXISTS (SELECT 1 FROM premium pw WHERE pw.phone=contacts.phone)")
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
// key, never a public URL). A busy hour therefore costs ~one
// contacts scan per minute per filter instead of 2,166 rows per
// download, and downloads normally touch D1 only for the small
// premium/identity/seen/budget rows. Seen/duplicate filtering is
// applied in memory per user AFTER R2/cache, so no-duplicates is
// unchanged; premium strictness and the profile rule are checked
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
async function r2ListRows(env,cacheId,ttl,stamp){
  const bucket=contactsR2(env);if(!bucket)return null;
  try{
    const key="contacts-payload/v1/"+await sha256(cacheId)+".json";
    const obj=await bucket.get(key);
    if(!obj)return null;
    const generatedAt=Number(obj.customMetadata?.generatedAt||0);
    if(!generatedAt||Date.now()-generatedAt>=ttl||(obj.customMetadata?.stamp||"")!==stamp)return null; // stale: refresh from D1
    const payload=await obj.json();
    return Array.isArray(payload?.rows)?payload.rows:null;
  }catch(e){return null;}
}
async function r2PutListRows(env,ctx,cacheId,rows,stamp){
  const bucket=contactsR2(env);if(!bucket||rows.length>20000)return;
  const put=(async()=>{
    const key="contacts-payload/v1/"+await sha256(cacheId)+".json";
    await bucket.put(key,JSON.stringify({rows}),{
      httpMetadata:{contentType:"application/json"},
      customMetadata:{generatedAt:String(Date.now()),stamp}});
  })().catch(()=>{});
  if(ctx&&ctx.waitUntil)ctx.waitUntil(put);else await put;
}
// LOCKED (owner 2026-12-27): the free file does not change between two
// drops, except when somebody becomes Premium or loses it. So it is kept 10
// minutes, and the stamp (how many Premium, the newest one) makes a new one
// at once. The drop time is part of cacheId: 8pm always starts a new list.
// Premium files follow every new person, so they stay at one minute.
const FREE_LIST_MS=600000,PREMIUM_LIST_MS=60000;
const stampMemo=new WeakMap();
async function premiumStamp(env){
  const hit=cacheGet(stampMemo,env.DB);
  if(hit&&aggCache(env)&&Date.now()-hit.at<60000)return hit.stamp;
  const r=await env.DB.prepare("SELECT COUNT(*) AS n,MAX(activated_at) AS m FROM premium").first();
  const stamp=(r?.n||0)+"|"+(r?.m||"");
  cacheSet(stampMemo,env.DB,{at:Date.now(),stamp});
  return stamp;
}
async function loadListRows(env,ctx,where,binds,cacheId,free){
  const ttl=free?FREE_LIST_MS:PREMIUM_LIST_MS,stamp=free?await premiumStamp(env):"";
  const bucket=Math.floor(Date.now()/ttl);
  const key=aggKey("list",cacheId,"",false,"",bucket+(free?"|free|"+stamp:""));
  const cacheable=!!aggCache(env); // mock DBs: always fresh
  const memo=cacheable?listMemo.get(key.url):null;
  if(memo&&Date.now()-memo.at<ttl)return memo.rows;
  const cached=await aggGet(env,key);
  if(cached&&Array.isArray(cached.rows)){
    listMemo.set(key.url,{at:Date.now(),rows:cached.rows});
    return cached.rows;
  }
  const r2rows=await r2ListRows(env,cacheId,ttl,stamp);
  if(r2rows){
    if(cacheable)listMemo.set(key.url,{at:Date.now(),rows:r2rows});
    if(r2rows.length<=20000)await aggPut(env,ctx,key,{rows:r2rows},ttl);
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
  if(rows.length<=20000)await aggPut(env,ctx,key,{rows},ttl);
  await r2PutListRows(env,ctx,cacheId,rows,stamp);
  return rows;
}
export const hourWords=h=>(h%12||12)+(h<12?"am":"pm");
export function dropWords(s){
  const names=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  const d=String(s.dropDays).split(",").map(Number).filter(n=>n>=0&&n<=6);
  return d.map(n=>names[n]).join("/")+" "+hourWords(+s.dropHourLagos);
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
  const {results}=await env.DB.prepare("SELECT filter,cutoff,total FROM download_watermark WHERE phone=? AND filter IN (?,'all||all|0','reset')")
    .bind(phone,filter).all().catch(()=>({results:[]}));
  const all=results.find(r=>r.filter==="all||all|0");
  const marked=all?.cutoff?String(all.cutoff).replace("T"," ").slice(0,19):"";
  const logged=await fullFileFromLog(env,phone,results.find(r=>r.filter==="reset")?.cutoff||"");
  return {own:results.find(r=>r.filter===filter)||null,all:[marked,logged].sort().pop()||null,reset:results.some(r=>r.filter==="reset")};
}
// LOCKED (owner 2026-12-28, a member got the same people twice): the mark of a
// full file can be missing (forgotten until 28 December, 8:12pm; or the file was
// taken in Safari, which an iPhone keeps apart from the app). The log knows it:
// everybody together, complete, and saved to the phone (SAVED_SQL). What was
// taken before "Reset my downloads" does not count.
async function fullFileFromLog(env,phone,reset){
  try{
    await ensureDownloadEvents(env.DB);
    const {results}=await env.DB.prepare(`SELECT premium,created_at FROM download_events
      WHERE phone=? AND created_at>? AND state='all' AND gender='all' AND COALESCE(truncated,0)=0 AND ${SAVED_SQL} IS NOT NULL
      ORDER BY created_at DESC LIMIT 20`).bind(phone,reset).all();
    if(!results.length)return "";
    const settings=await getSettings(env.DB);
    return results.map(e=>{
      const at=new Date(new Date(e.created_at.replace(" ","T")+"Z").getTime()-120000); // the list may be a minute old
      const free=releasedAt(dropTimesFrom(settings,at).last);
      return sqlTime(e.premium||free>at?at:free);
    }).sort().pop();
  }catch(e){return "";}
}
const downloadEventsEnsured=new WeakMap();
export function ensureDownloadEvents(db){
  return ensureOnce(downloadEventsEnsured,db,async()=>{
      await db.prepare("CREATE TABLE IF NOT EXISTS download_events (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT, premium INTEGER NOT NULL DEFAULT 0, state TEXT, gender TEXT, n INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
      try{await db.prepare("ALTER TABLE download_events ADD COLUMN ip_hash TEXT").run();}catch(e){}
      try{await db.prepare("ALTER TABLE download_events ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
      try{await db.prepare("ALTER TABLE download_events ADD COLUMN next_offset INTEGER").run();}catch(e){}
      // When the person said "I have saved it to my phone" about this file. Who said
      // it before this column was there keeps it.
      try{await db.prepare("ALTER TABLE download_events ADD COLUMN saved_at TEXT").run();}catch(e){}
      await ensureSaveReminders(db);
      await db.prepare(`UPDATE download_events SET saved_at=(SELECT r.saved_at FROM save_reminders r WHERE r.phone=download_events.phone)
        WHERE saved_at IS NULL AND created_at<=(SELECT r.saved_at FROM save_reminders r WHERE r.phone=download_events.phone)`).run();
      await db.prepare("CREATE INDEX IF NOT EXISTS idx_download_events_phone ON download_events(phone,created_at)").run();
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
      // LOCKED (owner 2026-12-29): after=me = only who joined after this number did.
      // A list the owner put in (state "Unknown") did not join. Premium only.
      const rawAfter=url.searchParams.get("after")||"";
      if(rawAfter&&rawAfter!=="me") return json({error:"bad after"},400);
      const after=!!rawAfter;
      const filterKey=states.join(",")+"|"+(premiumOnly?1:0)+(after?"|after":"");
      const phone=normalizePhone(url.searchParams.get("phone")||"");
      // Premium flag + settings (settings isolate-cached 30s) in parallel.
      // Issue 57 rate limit now applies only on an aggregate cache MISS:
      // a cache hit reads no contacts rows, so it cannot amplify D1.
      // STRICT (Diana 2026-12-27): Premium only with this number's
      // device identity token — typing a Premium number grants nothing.
      const [premiumRow,identity0,siteSettings]=await Promise.all([
        isPremium(env.DB,phone),loggedIn(env.DB,request,phone),getSettings(env.DB)]);
      // Diana unlocked Admin on this device = owner identity proof,
      // even with no/pruned device token. Only for OWNER number.
      let identity=identity0;
      if(!identity&&phone===OWNER)identity=await adminSession(env,request);
      const premium=premiumRow&&identity;
      // Not logged in with this number: said clearly, and nothing about
      // whether the typed number is verified.
      const needLogin=!!phone&&!identity;
      const {last,next}=dropTimesFrom(siteSettings);
      const released=releasedAt(last), cutoff=premium?null:sqlTime(released);
      const meta={premium,needLogin,nextDrop:next.toISOString(),lastDrop:released.toISOString(),
waiting:!premium,settings:{premiumPriceNgn:siteSettings.premiumPriceNgn,announcement:siteSettings.announcement,maintenance:siteSettings.maintenance}};
      const gender=(url.searchParams.get("gender")||"all").toLowerCase();
      if(!["all","male","female"].includes(gender)) return json({error:"bad gender"},400);
      // Free: everyone (all states, all gender) but only contacts released at Mon/Thu 8pm drop, downloadable 8pm-8am.
      // Premium: anytime + specific state + gender filter.
      // Same rule for list, count AND by-state (Issue 89): filtered
      // counts are part of the Premium value, not a free leak.
      // LOCKED (owner 2026-12-27): only a logged-in person gets a file.
      if((action==="list"||action==="directory")&&!identity)
        return json({...meta,...NEED_LOGIN,...(phone===OWNER?{message:"Open ⭐ Admin and type your PIN once on this phone, then download again."}:{})},401);
      // Strict drop window (Diana 2026-12-28): free list only Mon & Thu
      // 8pm-8am Lagos; before Mon 2026-12-28 20:00 Lagos free open as-is.
      // Premium anytime, never gated. Count stays readable.
      const gate=freeDropState(siteSettings);
      if(action==="list"&&!premium&&!gate.open){
        const when=gate.next?gate.next.toLocaleString("en-NG",{timeZone:"Africa/Lagos",weekday:"long",hour:"numeric",minute:"2-digit"}):"Monday 8:00 PM";
        return json({error:"downloads locked",message:"Free download opens "+when+" Nigeria time, open until 8am 🔒 Premium ⭐ can download anytime, any day.",...meta},403);
      }
      if(!premium&&(state!=="all"||states.length||gender!=="all"||premiumOnly||after||amount||action==="directory"))
        return json({error:"premium batch",message:"Free is everybody together at the "+dropWords(siteSettings)+" drop. Premium ₦"+Number(siteSettings.premiumPriceNgn||1000).toLocaleString("en-NG")+" one-time: Premium-only file, multiple states, Male/Female filter, verified directory, download anytime, anyday.",...meta},403);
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
      const vis=cutoff?RELEASED:"1=1";
      const joinedAt=after?(await env.DB.prepare("SELECT created_at FROM contacts WHERE phone=?").bind(phone).first())?.created_at:null;
      if(after&&!joinedAt)return json({error:"not saved yet",message:"Save your own contact first. Then we know who joined after you.",...meta},409);
      if(action==="count"&&after){
        const memoKey=[phone,"after",state,states.join(","),gender,premiumOnly?1:0,mode].join("|"),hit=newCountMemo.get(memoKey);
        let count=hit&&Date.now()-hit.at<60000?hit.count:null;
        if(count===null){
          const own=[state,states.join(","),gender,premiumOnly?1:0].join("|");
          const w=mode==="new"?await watermarks(env,phone,own):null;
          const full=w?[String(w.own?.cutoff||"").replace("T"," ").slice(0,19),w.all||""].sort().pop():"";
          const unseen=mode==="new"?" AND NOT EXISTS (SELECT 1 FROM download_seen ds WHERE ds.phone=? AND ds.contact_phone=contacts.phone)":"";
          const n=(await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts WHERE contacts.created_at>? AND contacts.city<>'Unknown' AND contacts.phone NOT IN (?,?)"+gfilter+
            (states.length?" AND contacts.city IN ("+states.map(()=>"?").join(",")+")":state==="all"?"":" AND contacts.city=?")+
            (premiumOnly?" AND EXISTS (SELECT 1 FROM premium pv WHERE pv.phone=contacts.phone)":"")+unseen)
            .bind(full>joinedAt?full:joinedAt,OWNER,phone,...(states.length?states:state==="all"?[]:[state]),...(unseen?[phone]:[])).first())?.n||0;
          // The owner's contact is number 1 in this file too, until the member has it.
          const hasOwner=mode==="new"&&(full||await env.DB.prepare("SELECT 1 AS ok FROM download_seen WHERE phone=? AND contact_phone=?").bind(phone,OWNER).first());
          count=n+(hasOwner?0:1);newCountMemo.set(memoKey,{at:Date.now(),count});
        }
        return json({count,serverSeen:mode==="new",filters:{state,states,gender,premiumOnly,after},...meta});
      }
      if(action==="count"&&mode==="new"&&await loggedIn(env.DB,request,phone)){
        // Unseen count WITHOUT scanning every contact per user (the
        // remaining launch burn: old code SELECTed all phones + all
        // seen on every page load). Total comes from the 300s edge
        // aggregate; only this number's seen intersection is read
        // (0 rows for a new user, PK-indexed after). 60s isolate memo.
        // No IP rate limit: device token proves the number (shared
        // carrier NAT 429'd Diana before).
        const memoKey=[phone,state,states.join(","),gender,premiumOnly?1:0,cutoff||""].join("|");
        const hit=newCountMemo.get(memoKey);
        const wantFresh=url.searchParams.get("fresh")==="1";
        const answer=hit&&Date.now()-hit.at<60000?hit:{at:Date.now()};
        const reply=()=>{newCountMemo.set(memoKey,answer);
          return json({count:answer.count,...(wantFresh?{fresh:answer.fresh,tell:answer.tell}:{}),serverSeen:true,...(answer.none?{nothingTaken:true}:{}),filters:{state,states,gender,premiumOnly},...meta});};
        if(answer.count!==undefined&&(!wantFresh||answer.fresh!==undefined))return reply();
        const {own:wm,all:wmAll,reset}=await watermarks(env,phone,[state,states.join(","),gender,premiumOnly?1:0].join("|"));
        const cityCond2=states.length?" AND contacts.city IN ("+states.map(()=>"?").join(",")+")":(state==="all"?"":" AND contacts.city=?");
        const premCond2=premiumOnly?" AND EXISTS (SELECT 1 FROM premium pv WHERE pv.phone=contacts.phone)":"";
        const binds2=[phone,...(cutoff?[cutoff]:[]),...(states.length?states:(state==="all"?[]:[state]))];
        // Later people this number does not have, one by one: the same rule as the list.
        const later=async(since,cond="")=>(await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts WHERE "+vis+gfilter+cityCond2+premCond2+cond+
          " AND contacts.created_at>? AND contacts.phone<>? AND NOT EXISTS (SELECT 1 FROM download_seen ds WHERE ds.phone=? AND ds.contact_phone=contacts.phone)")
          .bind(...binds2.slice(1),since,OWNER,phone).first())?.n||0;
        const full=[String(wm?.cutoff||"").replace("T"," ").slice(0,19),wmAll||""].sort().pop(); // the newest full file this number took
        // LOCKED (owner 2026-12-28): the notification tells how many people are really
        // new in this drop, never the whole list: joined since the drop before, not
        // downloaded by this number yet. A list the owner put in is not new people.
        if(wantFresh){
          const before=sqlTime(releasedAt(dropTimesFrom(siteSettings,new Date(last.getTime()-1000)).last));
          const news=(await autoMessages(env.DB,siteSettings))["drop-live"];answer.tell=news.on&&news.audience!=="free"; // the owner's switch
          answer.fresh=await later(full>before?full:before," AND contacts.city<>'Unknown'");
        }
        if(answer.count===undefined){
          if(full)answer.count=await later(full); // everybody downloaded before: only later people can be new
          else{
            const aggKey2=aggKey("count",state,gender,premium,cutoff,filterKey);
            let agg=await aggGet(env,aggKey2);
            if(!agg){agg=await computeCount(env,state,gender,premium,cutoff,states,premiumOnly);
              await aggPut(env,ctx,aggKey2,agg);}
            const seenRow=await env.DB.prepare(
              "SELECT COUNT(*) AS n FROM download_seen ds JOIN contacts ON contacts.phone=ds.contact_phone "+
              "WHERE ds.phone=? AND (("+vis+gfilter+cityCond2+premCond2+") OR contacts.phone='"+OWNER+"')")
              .bind(...binds2).first();
            answer.count=Math.max(0,(agg.count||0)-(seenRow?.n||0));
            answer.none=!seenRow?.n&&!reset; // no download of this number is known here, and it was no reset: its phone may know better
          }
        }
        return reply();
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
        const loaded=await loadListRows(env,ctx,where,binds,
          [state,states.join(","),gender,premiumOnly?1:0,cutoff||""].join("|"),!!cutoff);
        const found=after?loaded.filter(c=>c.created_at>joinedAt&&c.city!=="Unknown"&&c.phone!==phone):loaded;
        // LOCKED (owner 2026-12-27): the owner's contact is number 1 in
        // every file, whatever state, gender or amount was asked. It counts
        // inside a typed amount, and New contacts leaves it out for a phone
        // that already has it, like every other number.
        const rows=[found.find(c=>c.phone===OWNER)||await ownerContact(env),
          ...found.filter(c=>c.phone!==OWNER)];
        const total=rows.length;
        const serverSeen=(mode==="new"||amount>0)&&await loggedIn(env.DB,request,phone);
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
        const budget=await reserveListRows(env,phone,results.length);
        if(!budget.ok)
          return json({error:"too many downloads, try again later",message:"You downloaded many times this hour. Wait a little, then download again.",
            retryAfter:budget.retryAfter,remainingRows:budget.remaining,...meta},
            429,{"retry-after":String(budget.retryAfter)});
        // One person alone (the owner) is no download, unless that is the file.
        // "after" and its moment stand in the log: this file is never read as "took everybody".
        const logged=(states.length?states.join(","):state)+(premiumOnly?"|premium-only":"")+(after?"|after "+joinedAt:"");
        if(offset===0&&(results.length>1||(results.length&&exhausted&&total<=1))){
          try{await ensureDownloadEvents(env.DB);
          const ipHash=await sha256("ip:"+(request.headers.get("cf-connecting-ip")||"unknown"));
          await env.DB.prepare(
            `INSERT INTO download_events (phone,premium,state,gender,n,ip_hash,truncated,next_offset)
             SELECT ?,?,?,?,?,?,?,?
             WHERE NOT EXISTS (SELECT 1 FROM download_events
               WHERE state=? AND gender=? AND created_at>datetime('now','-10 minutes')
                 AND ((? IS NOT NULL AND phone=?) OR (? IS NULL AND phone IS NULL AND ip_hash=?)))`)
            .bind(phone||null,premium?1:0,logged,gender,results.length,ipHash,truncated?1:0,nextOffset,
                  logged,gender,phone||null,phone||null,phone||null,ipHash).run();}catch(e){}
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
      if(body.action==="file-saved"){ // "I have saved it to my phone": no more reminders for this file
        if(!phone) return json({error:"bad phone"},400);
        if(!(await loggedIn(env.DB,request,phone,body))) return json(NEED_LOGIN,401);
        await ensureDownloadEvents(env.DB);await markFileSaved(env.DB,phone);
        return json({ok:true,saved:true});
      }
      if(body.action==="mark-seen"||body.action==="reset-seen"){
        if(!phone) return json({error:"bad phone"},400);
        if(await rateLimited(env,request,"mark-seen",600,3600))
          return json({error:"too many requests, try again later"},429);
        if(!(await loggedIn(env.DB,request,phone,body)))
          return json(NEED_LOGIN,401);
        if(body.action==="reset-seen"){
          await env.DB.prepare("DELETE FROM download_seen WHERE phone=?").bind(phone).run();
          await env.DB.prepare("DELETE FROM download_watermark WHERE phone=?").bind(phone).run();
          await env.DB.prepare("INSERT INTO download_watermark (phone,filter,cutoff,total) VALUES (?,'reset',datetime('now'),0)").bind(phone).run(); // the files of before do not count
          for(const k of [...newCountMemo.keys()])if(k.startsWith(phone+"|"))newCountMemo.delete(k);
          return json({ok:true,reset:true});
        }
        const phones=[...new Set((Array.isArray(body.phones)?body.phones:[])
          .slice(0,50000).map(phoneKey).filter(Boolean))];
        const wmIn=body.watermark;
        const wmValid=wmIn&&typeof wmIn.filter==="string"&&wmIn.filter!=="reset"&&wmIn.filter.length<=200&&
          Number.isInteger(wmIn.total)&&wmIn.total>=0&&wmIn.total<=50000&&
          typeof wmIn.cutoff==="string"&&wmIn.cutoff;
        if(wmValid){
          await env.DB.prepare(
            "INSERT INTO download_watermark (phone,filter,cutoff,total) VALUES (?,?,?,?) "+
            "ON CONFLICT(phone,filter) DO UPDATE SET total=excluded.total,cutoff=excluded.cutoff WHERE download_watermark.cutoff IS NULL OR excluded.cutoff>=download_watermark.cutoff") // an older phone never takes it back
            .bind(phone,wmIn.filter,wmIn.cutoff.slice(0,30),wmIn.total).run().catch(()=>{});
          // Premium numbers of after that drop were in the file too: they are
          // kept one by one, or they would come again as new at the next drop.
          if(phones.length)await env.DB.prepare("INSERT OR IGNORE INTO download_seen (phone,contact_phone) SELECT ?,contacts.phone FROM json_each(?) j JOIN contacts ON contacts.phone=j.value WHERE contacts.created_at>?")
            .bind(phone,JSON.stringify(phones),wmIn.cutoff.slice(0,19).replace("T"," ")).run();
          for(const k of [...newCountMemo.keys()])if(k.startsWith(phone+"|"))newCountMemo.delete(k);
          return json({ok:true,marked:phones.length,watermark:true});
        }
        // One command with the list as JSON: a command may hold only 100
        // values on D1, so the old 200-value command failed for real.
        for(let i=0;i<phones.length;i+=2000)
          await env.DB.prepare(
            "INSERT OR IGNORE INTO download_seen (phone,contact_phone) SELECT ?,value FROM json_each(?)")
            .bind(phone,JSON.stringify(phones.slice(i,i+2000))).run();
        // The full file taken before stays known (owner 2026-12-28): forgetting it
        // here made everybody "new" again. Only "Reset my downloads" clears it.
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
        if(!adminProof&&!(await loggedIn(env.DB,request,phone,body)))return json(NEED_LOGIN,401);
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
        // A saved gender is changed only by TheBetCeo (Admin, Edit).
        if(!adminProof)return json({error:"already saved",message:"Your gender is already saved. Message TheBetCeo on WhatsApp to change it."},403);
        // Guard on the value we read: a concurrent change wins, we 409
        // instead of silently overwriting it (Issue 62).
        const upd=await env.DB.prepare(
          "UPDATE contacts SET gender=? WHERE phone=? AND gender=? RETURNING gender")
          .bind(gender,phone,cur.gender).first();
        if(!upd)return json({error:"gender was just changed — reload and try again"},409);
        return json({ok:true,gender});
      }
      // Saving a number. It gives no key and no login: a person may save more
      // than one number, and each one gets its own account only when somebody
      // creates it with a PIN (/api/account). action "correct" with the
      // owner's secret replaces name/state/gender.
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
      if(!baseName) return json({error:"bad name",message:"Write your name with letters. Emojis are not saved."},400);
      const gender=String(body.gender||"").toLowerCase();
      if(!["male","female"].includes(gender)) return json({error:"bad gender"},400);
      const name=phone===OWNER?"TheBetCeo":contactName(baseName,phone,false);
      const proven=adminProof;
      if(!correcting){
        // Atomic insert (Issue 62): one concurrent registration wins.
        const ins=await env.DB.prepare(
          "INSERT INTO contacts (name,phone,city,gender,proven) VALUES (?,?,?,?,?) ON CONFLICT(phone) DO NOTHING RETURNING id")
          .bind(name,phone,city,gender,proven?1:0).first();
        if(ins){
          // Diana 2026-12-26: NO push per new joiner (spam). Premium
          // gets one new-contacts count on drop days (notify-cron).
          return json({ok:true,proven},201);
        }
        // Duplicate: fall through to proven correction below.
      }
      if(!proven){
        const exists=await env.DB.prepare("SELECT phone FROM contacts WHERE phone=?").bind(phone).first();
        if(!exists)return json({error:"number not registered yet — save your contact first"},404);
        return json({error:"exists",exists:true,alreadyAdded:true,phone,
          message:"✅ This number has already been added. You don't need to add it again — no duplicate was created. If you want to add a different number, change the number and save that one. If the name/state on this number is wrong, message TheBetCeo on WhatsApp to correct it."},409);
      }
      const upd=await env.DB.prepare(
        "UPDATE contacts SET name=?,city=?,gender=?,proven=1 WHERE phone=? RETURNING phone")
        .bind(name,city,gender,phone).first();
      if(!upd)return json({error:"number not registered yet — save your contact first"},404);
      return json({ok:true,corrected:true,proven:true});
    }
    return json({error:"method not allowed"},405);
  }catch(e){console.error(e);return json({error:"server error"},500);}
}
