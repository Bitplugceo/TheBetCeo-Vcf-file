// Once-per-isolate schema/cache memo (Diana, 2026-12-27 admin
// "server error"): Cloudflare Pages hands each request a NEW D1
// binding object, so a WeakMap keyed by that object never hits in
// production — every admin panel action re-ran ~70 sequential DDL
// statements (5-9s unauthenticated) and any D1 hiccup in the chain
// became a bare "server error". Production therefore memoises on
// the module (isolate) itself. A real D1 binding is recognised by
// its dump() method; test mock/wrapped DBs (no dump) keep
// per-object memoisation so each fresh test DB gets its schema.
const isProdDb=db=>!!db&&typeof db.dump==="function";
export function ensureOnce(cache,db,fn){
  if(!isProdDb(db)){
    if(!cache.has(db))
      cache.set(db,Promise.resolve().then(()=>fn(db))
        .catch(e=>{cache.delete(db);throw e;}));
    return cache.get(db);
  }
  if(!cache._global)
    cache._global=runOrSkip(db,fn).catch(e=>{cache._global=null;throw e;});
  return cache._global;
}
// A server copy that just woke up used to run every set-up command again
// before it could save one contact (up to 15 seconds seen). Now it reads
// one small row: this exact set-up already ran in the last 24 hours -> go.
// The key is the text of the set-up itself, so a changed set-up runs again.
let doneRows=null;
function loadDone(db){
  if(!doneRows)doneRows=db.prepare("SELECT k FROM schema_done WHERE at>datetime('now','-1 day')").all()
    .then(r=>new Set((r.results||[]).map(x=>x.k))).catch(()=>{doneRows=null;return new Set();});
  return doneRows;
}
export async function setupKey(fn){
  const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(String(fn)));
  return [...new Uint8Array(b)].slice(0,16).map(x=>x.toString(16).padStart(2,"0")).join("");
}
export async function runOrSkip(db,fn){
  const k=await setupKey(fn);
  if((await loadDone(db)).has(k))return;
  const out=await fn(db);
  try{
    await db.prepare("CREATE TABLE IF NOT EXISTS schema_done (k TEXT PRIMARY KEY, at TEXT NOT NULL)").run();
    await db.prepare("INSERT INTO schema_done (k,at) VALUES (?,datetime('now')) ON CONFLICT(k) DO UPDATE SET at=excluded.at").bind(k).run();
  }catch(e){}
  return out;
}
export function forgetDone(){doneRows=null;} // tests
export function cacheGet(cache,db){
  return isProdDb(db)?cache._globalValue:cache.get(db);
}
export function cacheSet(cache,db,value){
  if(isProdDb(db))cache._globalValue=value;else cache.set(db,value);
}
export function cacheDelete(cache,db){
  cache.delete(db);cache._globalValue=undefined;
}
// The table of proof codes, set up once for every place that reads it.
// LOCKED (owner 2026-12-27): one member has ONE working code; the database
// itself refuses a second one.
const codesReady=new WeakMap();
export const ensureCodes=db=>ensureOnce(codesReady,db,async d=>{
  await d.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await d.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  try{await d.prepare("ALTER TABLE premium_codes ADD COLUMN bound_phone TEXT").run();}catch(e){}
  const one=()=>d.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_premium_codes_one ON premium_codes(used_by) WHERE used_by IS NOT NULL AND revoked=0").run();
  try{await one();}
  catch(e){
    await d.prepare("UPDATE premium_codes SET revoked=1 WHERE used_by IS NOT NULL AND revoked=0 AND rowid NOT IN (SELECT MIN(rowid) FROM premium_codes WHERE used_by IS NOT NULL AND revoked=0 GROUP BY used_by)").run();
    await one();
  }
});
