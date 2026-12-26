// POST {endpoint, keys:{p256dh,auth}} -> store push subscription in D1
// DELETE {endpoint} -> remove
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export async function ensureSubs(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
}
export async function onRequest({request,env}){
  if(!env.DB) return json({error:"database not bound yet"},503);
  try{
    await ensureSubs(env.DB);
    let body; try{body=await request.json();}catch{return json({error:"bad json"},400);}
    const endpoint=String(body.endpoint||"");
    if(!/^https:\/\//.test(endpoint)||endpoint.length>2000) return json({error:"bad endpoint"},400);
    if(request.method==="DELETE"){
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(endpoint).run();
      return json({ok:true});
    }
    if(request.method!=="POST") return json({error:"method not allowed"},405);
    const p256dh=String(body.keys?.p256dh||""), auth=String(body.keys?.auth||"");
    if(!/^[A-Za-z0-9_-]{80,}$/.test(p256dh)||!/^[A-Za-z0-9_-]{20,}$/.test(auth)) return json({error:"bad keys"},400);
    await env.DB.prepare("INSERT INTO push_subscriptions (endpoint,p256dh,auth) VALUES (?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth")
      .bind(endpoint,p256dh,auth).run();
    return json({ok:true},201);
  }catch(e){ return json({error:"server error"},500); }
}
