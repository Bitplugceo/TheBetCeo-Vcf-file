// POST {endpoint, keys:{p256dh,auth}} -> store push subscription in D1
// DELETE {endpoint} -> remove
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export async function ensureSubs(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await db.prepare("ALTER TABLE push_subscriptions ADD COLUMN phone TEXT").run();}catch(e){}
  try{await db.prepare("ALTER TABLE push_subscriptions ADD COLUMN last_seen TEXT").run();}catch(e){}
}
export async function onRequest({request,env}){
  if(!env.DB) return json({error:"database not bound yet"},503);
  try{
    await ensureSubs(env.DB);
    let body; try{body=await request.json();}catch{return json({error:"bad json"},400);}
    const endpoint=String(body.endpoint||"");
    let host=""; try{host=new URL(endpoint).hostname;}catch(e){}
    if(!/^https:\/\//.test(endpoint)||endpoint.length>2000||!/(^|\.)(push\.apple\.com|googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/.test(host)) return json({error:"bad endpoint"},400);
    if(request.method==="DELETE"){
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(endpoint).run();
      return json({ok:true});
    }
    if(request.method!=="POST") return json({error:"method not allowed"},405);
    const p256dh=String(body.keys?.p256dh||""), auth=String(body.keys?.auth||"");
    if(!/^[A-Za-z0-9_-]{80,}$/.test(p256dh)||!/^[A-Za-z0-9_-]{20,}$/.test(auth)) return json({error:"bad keys"},400);
    // Owner number can only be tagged from authenticated admin, never here:
    // otherwise anyone could receive Diana's security alerts + unlock link.
    const phone=/^\+234[789]\d{9}$/.test(String(body.phone||""))&&String(body.phone)!=="+2347069260719"?String(body.phone):null;
    await env.DB.prepare("INSERT INTO push_subscriptions (endpoint,p256dh,auth,phone,last_seen) VALUES (?,?,?,?,datetime('now')) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, phone=COALESCE(excluded.phone,push_subscriptions.phone), last_seen=datetime('now')")
      .bind(endpoint,p256dh,auth,phone).run();
    return json({ok:true},201);
  }catch(e){ return json({error:"server error"},500); }
}
