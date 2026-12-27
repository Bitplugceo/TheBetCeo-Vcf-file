// POST {endpoint, keys:{p256dh,auth}, phone?, proofCode?/claim?/photoToken?}
//   -> store push subscription in D1. Issue 132: a phone tag (which enrols
//   the device in that number's private/premium pushes) is only stored
//   with an ownership proof for that number; without proof the device is
//   subscribed anonymously for public broadcasts. Owner number can only
//   be tagged from authenticated admin, never here.
// POST {endpoint, keys, untag:true} -> clear this device's phone tag
//   (issue 133; endpoint possession is the credential, like DELETE).
// DELETE {endpoint} -> remove subscription entirely. (Diana: there is no
// notification OFF UI; DELETE/untag stay server-side only for stale-client
// cleanup, and auto re-subscribe on open must always keep working.)
import {deviceTokensFromCookie,hasAnyDeviceToken} from "./device-token.js";
import {normalizePhone} from "./contacts.js";
import {rateLimited} from "./security.js";
import {hasOwnershipProof} from "./sponsored.js";
import {canonicalEndpoint,pushHostOk} from "./send-push.js";
import {ensureOnce} from "./ensure-cache.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const OWNER="+2347069260719";
// Issue 134: exact known push hosts only (no arbitrary googleapis paths).
const hostOk=pushHostOk;
const subsMigratedFor=new WeakSet(); // per-DB, once per isolate
const subsEnsured=new WeakMap();
export function ensureSubs(db){
  return ensureOnce(subsEnsured,db,ensureSubsOnce);
}
async function ensureSubsOnce(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await db.prepare("ALTER TABLE push_subscriptions ADD COLUMN phone TEXT").run();}catch(e){}
  try{await db.prepare("ALTER TABLE push_subscriptions ADD COLUMN last_seen TEXT").run();}catch(e){}
  // D1 rows_read emergency: phone-tagged push + prune must not scan all subs.
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_push_phone ON push_subscriptions(phone)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_push_last_seen ON push_subscriptions(last_seen)").run();
  // Round-2 126 improvement: once per isolate, merge legacy variant rows
  // (case/default-port/fragment forms of one endpoint) into the canonical
  // row, preserving any phone/owner tag, so duplicates stop sending.
  if(subsMigratedFor.has(db))return;
  try{
    const {results}=await db.prepare(
      "SELECT endpoint,p256dh,auth,phone,last_seen FROM push_subscriptions").all();
    const groups=new Map();
    for(const row of results||[]){
      const canon=canonicalEndpoint(row.endpoint);
      if(!canon||!hostOk(new URL(canon).hostname))continue;
      if(!groups.has(canon))groups.set(canon,[]);
      groups.get(canon).push(row);
    }
    for(const [canon,rows] of groups){
      if(rows.length===1&&rows[0].endpoint===canon)continue;
      const survivor=rows.find(r=>r.endpoint===canon)||
        [...rows].sort((a,b)=>String(b.last_seen||"").localeCompare(String(a.last_seen||"")))[0];
      const phone=survivor.phone||rows.find(r=>r.phone)?.phone||null;
      for(const r of rows)
        await db.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(r.endpoint).run();
      await db.prepare(
        `INSERT INTO push_subscriptions (endpoint,p256dh,auth,phone,last_seen)
         VALUES (?,?,?,?,COALESCE(?,datetime('now')))
         ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh,
           auth=excluded.auth,phone=COALESCE(push_subscriptions.phone,excluded.phone)`)
        .bind(canon,survivor.p256dh,survivor.auth,phone,survivor.last_seen||null).run();
    }
    subsMigratedFor.add(db);
  }catch(e){/* retry on a later request; canonical writes still apply */}
}
// Round-2 127: keys must be a real P-256 point + 16-byte auth secret,
// not just the right base64url length — invalid points are 400 here
// instead of failing (and being retried) on every broadcast forever.
const b64uBytes=str=>{
  const b64=str.replace(/-/g,"+").replace(/_/g,"/");
  const bin=atob(b64+"=".repeat((4-b64.length%4)%4));
  return Uint8Array.from(bin,c=>c.charCodeAt(0));
};
async function keysValid(p256dh,auth){
  try{
    const pub=b64uBytes(p256dh),secret=b64uBytes(auth);
    if(pub.length!==65||pub[0]!==0x04||secret.length!==16)return false;
    await crypto.subtle.importKey("raw",pub,
      {name:"ECDH",namedCurve:"P-256"},false,[]);
    return true;
  }catch(e){return false;}
}
export async function onRequest({request,env}){
  if(!env.DB) return json({error:"database not bound yet"},503);
  try{
    // The limit comes before the work, also for DELETE.
    if(+request.headers.get("content-length")>10000)return json({error:"request too large"},413);
    if(await rateLimited(env,request,"subscribe",600,3600))
      return json({error:"too many requests, try again later"},429);
    await ensureSubs(env.DB);
    let body; try{body=await request.json();}catch{return json({error:"bad json"},400);}
    // Issue 138: JSON null/array is a 400, never a 500.
    if(!body||typeof body!=="object"||Array.isArray(body))return json({error:"bad json"},400);
    // Round-2 126: the canonical URL is the key everywhere (subscribe,
    // untag, DELETE, oldEndpoint) — case/port/fragment variants of one
    // device endpoint collapse to a single subscription row.
    const rawEndpoint=String(body.endpoint||"");
    const endpoint=rawEndpoint.length<=1000?canonicalEndpoint(rawEndpoint):null;
    let host=""; try{host=new URL(endpoint||"").hostname;}catch(e){}
    if(!endpoint||!hostOk(host))
      return json({error:"bad endpoint"},400);
    if(request.method==="DELETE"){
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(endpoint).run();
      return json({ok:true});
    }
    if(request.method!=="POST") return json({error:"method not allowed"},405);
    // Issue 134: exact key sizes (p256dh = 65-byte point, auth = 16 bytes,
    // base64url) — oversize keys are rejected, never stored.
    const p256dh=String(body.keys?.p256dh||""), auth=String(body.keys?.auth||"");
    if(!/^[A-Za-z0-9_-]{87}$/.test(p256dh)||!/^[A-Za-z0-9_-]{22}$/.test(auth)||
       !(await keysValid(p256dh,auth)))
      return json({error:"bad keys"},400);
    // Prune long-dead subscriptions so broadcasts stay fast (issue 133).
    // At most hourly per isolate — not a scan on every re-subscribe.
    if(Date.now()-(globalThis.__tbcSubsPrunedAt||0)>3600e3){
      globalThis.__tbcSubsPrunedAt=Date.now();
      try{await env.DB.prepare(
        "DELETE FROM push_subscriptions WHERE last_seen IS NOT NULL AND last_seen<datetime('now','-180 days')").run();}catch(e){}
    }
    const claimed=normalizePhone(body.phone||"");
    let tagged=false;
    // Subscription rotation (service worker pushsubscriptionchange): the
    // old endpoint is the credential, same trust as DELETE/untag above.
    // Its phone/owner tag transfers to the new endpoint and the stale
    // row is deleted, so alerts keep reaching the same person.
    const oldRaw=String(body.oldEndpoint||"");
    const oldCanon=oldRaw&&oldRaw.length<=1000?canonicalEndpoint(oldRaw):null;
    let oldHost="";try{oldHost=new URL(oldCanon||"").hostname;}catch(e){}
    // Knowing an address is not enough: the old address moves only with its
    // own keys, or from a phone that proves the number.
    let oldEndpoint=oldCanon&&oldCanon!==endpoint&&hostOk(oldHost)?oldCanon:"";
    if(oldEndpoint){
      const row=await env.DB.prepare("SELECT p256dh,auth,phone FROM push_subscriptions WHERE endpoint=?").bind(oldEndpoint).first();
      const keysMatch=!!row&&row.auth===String(body.oldKeys?.auth||"")&&row.p256dh===String(body.oldKeys?.p256dh||"");
      const mine=!!row?.phone&&!!(await hasAnyDeviceToken(env.DB,row.phone,[request.headers.get("x-device-token"),body.deviceToken,...deviceTokensFromCookie(request)]));
      if(!keysMatch&&!mine)oldEndpoint="";
    }
    const deleteOld=async()=>{if(oldEndpoint)
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?")
        .bind(oldEndpoint).run().catch(()=>{});};
    if(body.untag===true){
      // Round-2 129: untag only clears an EXISTING row's tag — it never
      // creates a broadcast subscription for a never-subscribed device.
      const upd=await env.DB.prepare(
        `UPDATE push_subscriptions SET p256dh=?,auth=?,phone=NULL,last_seen=datetime('now')
         WHERE endpoint=?`)
        .bind(p256dh,auth,endpoint).run();
      await deleteOld();
      return json({ok:true,tagged:false,untagged:true,
        existed:!!(upd.meta?.changes)},201);
    }
    if(claimed&&claimed!==OWNER){
      tagged=await hasOwnershipProof(env.DB,claimed,{freeOk:true,
        deviceTokens:[request.headers.get("x-device-token"),body.deviceToken,...deviceTokensFromCookie(request)],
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
      // Auto re-subscribe on every open (Diana: notifications stay on)
      // lands here or in the proven-tag branch above and must keep the
      // device subscribed + tagged exactly as before.
      await env.DB.prepare(
        `INSERT INTO push_subscriptions (endpoint,p256dh,auth,phone,last_seen)
         VALUES (?,?,?,NULL,datetime('now'))
         ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh,
           auth=excluded.auth, last_seen=datetime('now')`)
        .bind(endpoint,p256dh,auth).run();
      if(oldEndpoint){
        // Round-2 128: claim the old row atomically — DELETE ... RETURNING
        // hands its tag to exactly ONE concurrent rotation; the loser
        // gets no row and stays anonymous. The old row is gone either
        // way, so a leaked old endpoint cannot be replayed to clone a tag.
        const claimedRow=await env.DB.prepare(
          "DELETE FROM push_subscriptions WHERE endpoint=? RETURNING phone")
          .bind(oldEndpoint).first().catch(()=>null);
        if(claimedRow?.phone){
          await env.DB.prepare(
            "UPDATE push_subscriptions SET phone=? WHERE endpoint=? AND phone IS NULL")
            .bind(claimedRow.phone,endpoint).run().catch(()=>{});
        }
        const now=await env.DB.prepare(
          "SELECT phone FROM push_subscriptions WHERE endpoint=?")
          .bind(endpoint).first().catch(()=>null);
        tagged=!!now?.phone;
      }else{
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
