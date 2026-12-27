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
    cache._global=Promise.resolve().then(()=>fn(db))
      .catch(e=>{cache._global=null;throw e;});
  return cache._global;
}
export function cacheGet(cache,db){
  return isProdDb(db)?cache._globalValue:cache.get(db);
}
export function cacheSet(cache,db,value){
  if(isProdDb(db))cache._globalValue=value;else cache.set(db,value);
}
export function cacheDelete(cache,db){
  cache.delete(db);cache._globalValue=undefined;
}
