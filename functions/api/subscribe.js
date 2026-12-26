// POST {endpoint, keys:{p256dh,auth}, phone?, proofCode?/claim?/photoToken?}
//   -> store push subscription in D1. Issue 132: a phone tag (which enrols
//   the device in that number's private/premium pushes) is only stored
//   with an ownership proof for that number; without proof the device is
//   subscribed anonymously for public broadcasts. Owner number can only
//   be tagged from authenticated admin, never here.
// POST {endpoint, keys, untag:true} -> clear this device's phone tag
//   (issue 133; endpoint possession is the credential, like DELETE).
// DELETE {endpoint} -> remove subscription entirely.
import {normalizePhone} from "./contacts.js";
import {rateLimited} from "./security.js";
import {hasOwnershipProof} from "./sponsored.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const OWNER="+2347069260719";
// Issue 134: exact known push hosts only (no arbitrary googleapis paths).
const PUSH_HOSTS=new Set(["web.push.apple.com","fcm.googleapis.com",
  "android.googleapis.com","updates.push.services.mozilla.com"]);
const hostOk=h=>PUSH_HOSTS.has(h)||h.endsWith(".notify.windows.com");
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
    // Issue 138: JSON null/array is a 400, never a 500.
    if(!body||typeof body!=="object"||Array.isArray(body))return json({error:"bad json"},400);
    const endpoint=String(body.endpoint||"");
    let host=""; try{host=new URL(endpoint).hostname;}catch(e){}
    if(!/^https:\/\//.test(endpoint)||endpoint.length>1000||!hostOk(host))
      return json({error:"bad endpoint"},400);
    if(request.method==="DELETE"){
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(endpoint).run();
      return json({ok:true});
    }
    if(request.method!=="POST") return json({error:"method not allowed"},405);
    // Issue 134: exact key sizes (p256dh = 65-byte point, auth = 16 bytes,
    // base64url) — oversize keys are rejected, never stored.
    const p256dh=String(body.keys?.p256dh||""), auth=String(body.keys?.auth||"");
    if(!/^[A-Za-z0-9_-]{87}$/.test(p256dh)||!/^[A-Za-z0-9_-]{22}$/.test(auth))
      return json({error:"bad keys"},400);
    // Issue 134: per-IP subscribe throttle (refresh-on-open still fits).
    if(await rateLimited(env,request,"subscribe",120,3600))
      return json({error:"too many requests, try again later"},429);
    // Prune long-dead subscriptions so broadcasts stay fast (issue 133).
    try{await env.DB.prepare(
      "DELETE FROM push_subscriptions WHERE last_seen IS NOT NULL AND last_seen<datetime('now','-180 days')").run();}catch(e){}
    const claimed=normalizePhone(body.phone||"");
    let tagged=false;
    // Subscription rotation (service worker pushsubscriptionchange): the
    // old endpoint is the credential, same trust as DELETE/untag above.
    // Its phone/owner tag transfers to the new endpoint and the stale
    // row is deleted, so alerts keep reaching the same person.
    const oldRaw=String(body.oldEndpoint||"");
    let oldHost="";try{oldHost=new URL(oldRaw).hostname;}catch(e){}
    const oldEndpoint=oldRaw&&oldRaw!==endpoint&&oldRaw.length<=1000&&
      /^https:\/\//.test(oldRaw)&&hostOk(oldHost)?oldRaw:"";
    const deleteOld=async()=>{if(oldEndpoint)
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?")
        .bind(oldEndpoint).run().catch(()=>{});};
    if(body.untag===true){
      await env.DB.prepare(
        `INSERT INTO push_subscriptions (endpoint,p256dh,auth,phone,last_seen)
         VALUES (?,?,?,NULL,datetime('now'))
         ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh,
           auth=excluded.auth, phone=NULL, last_seen=datetime('now')`)
        .bind(endpoint,p256dh,auth).run();
      await deleteOld();
      return json({ok:true,tagged:false,untagged:true},201);
    }
    if(claimed&&claimed!==OWNER){
      tagged=await hasOwnershipProof(env.DB,claimed,{
        proofCode:request.headers.get("x-proof-code")||body.proofCode||body.proof||"",
        claim:request.headers.get("x-task-claim")||body.claim||"",
        photoToken:request.headers.get("x-photo-token")||body.photoToken||""});
    }
    if(tagged){
      // Proven number change overwrites the old tag (issue 133).
      await env.DB.prepare(
        `INSERT INTO push_subscriptions (endpoint,p256dh,auth,phone,last_seen)
         VALUES (?,?,?,?,datetime('now'))
         ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh,
           auth=excluded.auth, phone=excluded.phone, last_seen=datetime('now')`)
        .bind(endpoint,p256dh,auth,claimed).run();
    }else{
      // Anonymous (re)subscribe refreshes keys but never creates, moves or
      // clears a phone tag without proof — EXCEPT a rotation carrying
      // oldEndpoint, which transfers that endpoint's existing tag (incl.
      // the owner tag) when this endpoint has no tag of its own yet.
      let transferred=null;
      if(oldEndpoint){
        const old=await env.DB.prepare(
          "SELECT phone FROM push_subscriptions WHERE endpoint=?")
          .bind(oldEndpoint).first().catch(()=>null);
        transferred=old?.phone||null;
      }
      await env.DB.prepare(
        `INSERT INTO push_subscriptions (endpoint,p256dh,auth,phone,last_seen)
         VALUES (?,?,?,?,datetime('now'))
         ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh,
           auth=excluded.auth,
           phone=COALESCE(push_subscriptions.phone,excluded.phone),
           last_seen=datetime('now')`)
        .bind(endpoint,p256dh,auth,transferred).run();
      if(transferred){
        const now=await env.DB.prepare(
          "SELECT phone FROM push_subscriptions WHERE endpoint=?")
          .bind(endpoint).first().catch(()=>null);
        tagged=!!now?.phone;
      }
    }
    await deleteOld();
    return json({ok:true,tagged},201);
  }catch(e){ return json({error:"server error"},500); }
}
