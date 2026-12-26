// /api/admin — owner-only Premium admin for Diana.
// Login with owner code: env.ADMIN_CODE (Cloudflare secret, optional override)
// or a salted SHA-256 hash stored in D1 (set via bootstrap below, changeable in admin page).
// Bootstrap/reset: POST {action:"setup",newCode} + header x-send-secret=SEND_SECRET.
// After login returns a 12h session token; send it as header x-admin-token.
import {normalizePhone,ensureTables,contactName,isPremium} from "./contacts.js";
import {securityStatus,recordFail,clearFails,useUnlockToken,securityOverview,liftBan} from "./security.js";
import {ensureTaskTables,deleteProof} from "./task.js";
import {activatePremiumAndNotify,notifyUserEvent} from "./verified.js";
import {ensureSponsoredTables,sponsoredSettings,sweepExpired} from "./sponsored.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const enc=new TextEncoder();
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function sha(s){return hex(await crypto.subtle.digest("SHA-256",enc.encode(s)));}
function timingSafe(a,b){if(a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
async function ensureAdmin(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_auth (id INTEGER PRIMARY KEY CHECK(id=1), salt TEXT NOT NULL, hash TEXT NOT NULL)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_attempts (ip_hash TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, locked_until TEXT)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS premium_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
}
async function setCode(db,code){code=String(code).trim().toUpperCase();
  const salt=hex(crypto.getRandomValues(new Uint8Array(16)));
  const hash=await sha(salt+":"+code);
  await db.prepare("INSERT INTO admin_auth (id,salt,hash) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET salt=excluded.salt,hash=excluded.hash").bind(salt,hash).run();
}
async function checkCode(env,code){code=String(code).trim().toUpperCase();
  const secret=env.ADMIN_KEY||env.ADMIN_CODE; // Cloudflare Pages secret, server-only, like engine PIN
  if(secret)return timingSafe(code,String(secret).trim().toUpperCase());
  const row=await env.DB.prepare("SELECT salt,hash FROM admin_auth WHERE id=1").first();
  if(!row)return false;
  return timingSafe(await sha(row.salt+":"+code),row.hash);
}
export async function ensureProofCode(db,phone){
  const ex=await db.prepare("SELECT code FROM premium_codes WHERE used_by=?").bind(phone).first();
  if(ex)return ex.code;
  const code="TBC-"+[...crypto.getRandomValues(new Uint8Array(10))].map(b=>"ABCDEFGHJKMNPQRSTUVWXYZ23456789"[b%31]).join("");
  await db.prepare("INSERT INTO premium_codes (code,used_by) VALUES (?,?)").bind(code,phone).run();
  return code;
}
async function authed(env,request){
  const token=request.headers.get("x-admin-token")||"";
  if(!token)return false;
  const row=await env.DB.prepare("SELECT expires_at FROM admin_sessions WHERE token_hash=?").bind(await sha(token)).first();
  return !!row&&new Date(row.expires_at.replace(" ","T")+"Z")>new Date();
}
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
  try{
    await ensureTables(env.DB);await ensureAdmin(env.DB);await ensureTaskTables(env.DB);await ensureSponsoredTables(env.DB);
    if(body.action==="setup"){
      if(!env.SEND_SECRET||request.headers.get("x-send-secret")!==env.SEND_SECRET)return json({error:"unauthorized"},401);
      const code=String(body.newCode||"");
      if(code.length<6)return json({error:"code too short"},400);
      await setCode(env.DB,code);
      await env.DB.prepare("DELETE FROM admin_sessions").run();
      return json({ok:true});
    }
    if(body.action==="unlock-link"){ // Diana only: secure link from email/push alert
      const r=await useUnlockToken(env,body.token);
      return r.ok?json({ok:true,message:"Ban lifted ✅ You can log in now."}):json({error:"link expired or already used"},403);
    }
    if(body.action==="login"){
      const st=await securityStatus(env,request,"admin",body.deviceId);
      if(st.locked)return json({error:"Admin locked for 24 hours after 2 wrong trials. Diana: use the secure link sent to your email/push, or lift it in admin Security from another device.",lockedUntil:st.until},429);
      const code=String(body.code||"");
      if(!code||!(await checkCode(env,code))){
        const f=await recordFail(env,request,"admin",body.deviceId);
        return json({error:f.locked?"Wrong PIN. Admin is now locked for 24 hours. Diana has been alerted by email/push with a secure lift link."
          :"Wrong PIN. 1 trial left — one more wrong trial locks admin for 24 hours.",triesLeft:f.triesLeft,locked:f.locked},401);
      }
      await clearFails(env,request,"admin",body.deviceId);
      await env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at<datetime('now')").run();
      const token=hex(crypto.getRandomValues(new Uint8Array(32)));
      const exp=new Date(Date.now()+12*3600000).toISOString().slice(0,19).replace("T"," ");
      await env.DB.prepare("INSERT INTO admin_sessions (token_hash,expires_at) VALUES (?,?)").bind(await sha(token),exp).run();
      return json({ok:true,token});
    }
    if(body.action==="import-contacts"){ // owner bulk import (Diana's VCF): send-secret or admin session only
      const okSecret=env.SEND_SECRET&&request.headers.get("x-send-secret")===env.SEND_SECRET;
      if(!okSecret&&!(await authed(env,request)))return json({error:"unauthorized"},401);
      const list=Array.isArray(body.contacts)?body.contacts.slice(0,500):[];
      if(!list.length)return json({error:"no contacts"},400);
      // State/gender unknown for imported file: city 'Unknown', gender NULL.
      // All-download includes them; Premium state/gender filters honestly exclude unknown.
      // created_at backdated to a past drop so free download includes them immediately.
      const stmts=[];let invalid=0;
      for(const c of list){
        const phone=normalizePhone(c&&c.phone);
        let name=String((c&&c.name)||"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,80);
        if(!phone||!name){invalid++;continue;}
        name=contactName(name,phone,false);
        stmts.push(env.DB.prepare("INSERT OR IGNORE INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,NULL,'2026-12-25 19:00:00')").bind(name,phone,"Unknown"));
      }
      let inserted=0;
      if(stmts.length){const res=await env.DB.batch(stmts);for(const r of res)inserted+=(r.meta&&r.meta.changes)||0;}
      return json({ok:true,received:list.length,inserted,duplicates:stmts.length-inserted,invalid});
    }
    const ownerSecret=env.SEND_SECRET&&request.headers.get("x-send-secret")===env.SEND_SECRET;
    if(!(await authed(env,request))&&!(ownerSecret&&["remove-contacts","search-contacts"].includes(body.action)))
      return json({error:"login first"},401);
    if(body.action==="list"){
      const {results}=await env.DB.prepare(
        `SELECT p.phone,p.method,p.hidden,p.activated_at,c.name,c.city,c.gender,(SELECT code FROM premium_codes WHERE used_by=p.phone LIMIT 1) AS proof_code
         FROM premium p LEFT JOIN contacts c ON c.phone=p.phone ORDER BY p.activated_at DESC`).all();
      const codes=await env.DB.prepare("SELECT COUNT(*) AS n FROM premium_codes WHERE used_by IS NULL").first();
      const contacts=await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts").first();
      const pending=(await env.DB.prepare(
        `SELECT r.id,r.phone,r.created_at,c.name,c.city,c.gender FROM premium_requests r
         LEFT JOIN contacts c ON c.phone=r.phone WHERE r.status='pending' ORDER BY r.created_at ASC`).all()).results;
      const taskQueue=(await env.DB.prepare(
        `SELECT t.id,t.phone,t.kind,t.mime,t.size,t.created_at,c.name,c.city,c.gender FROM task_submissions t
         LEFT JOIN contacts c ON c.phone=t.phone WHERE t.status='pending' ORDER BY t.created_at ASC`).all()).results;
      await sweepExpired(env);
      const sponsoredQueue=(await env.DB.prepare(
        `SELECT a.id,a.phone,a.business,a.ad_text,a.paid,a.payment_method,a.price_ngn,a.days,a.created_at,c.name,c.city,
           (a.image_data IS NOT NULL) AS has_image
         FROM sponsored_ads a LEFT JOIN contacts c ON c.phone=a.phone
         WHERE a.status='pending' ORDER BY a.created_at ASC`).all()).results;
      const sponsoredLive=(await env.DB.prepare(
        `SELECT a.id,a.phone,a.business,a.ad_text,a.paid,a.price_ngn,a.days,a.starts_at,a.ends_at,c.name,c.city,
           (a.image_data IS NOT NULL) AS has_image
         FROM sponsored_ads a LEFT JOIN contacts c ON c.phone=a.phone
         WHERE a.status='live' ORDER BY a.ends_at ASC`).all()).results;
      const sponsoredCfg=await sponsoredSettings(env.DB);
      const security=await securityOverview(env.DB);
      return json({premium:results,pending,taskQueue,sponsoredQueue,sponsoredLive,sponsoredCfg,
        pendingCount:pending.length+taskQueue.length+sponsoredQueue.length,unusedCodes:codes?.n??0,totalContacts:contacts?.n??0,security});
    }
    if(body.action==="activate"||body.action==="deactivate"){
      const phone=normalizePhone(body.phone);
      if(!phone)return json({error:"bad phone"},400);
      if(body.action==="activate"){
        const note=await activatePremiumAndNotify(env,phone,"owner-admin");
        await ensureProofCode(env.DB,phone);
        await env.DB.prepare("UPDATE premium_requests SET status='approved',decided_at=datetime('now') WHERE phone=? AND status='pending'").bind(phone).run();
        return json({ok:true,phone,premium:true,...note});
      }
      await env.DB.prepare("DELETE FROM premium WHERE phone=?").bind(phone).run();
      return json({ok:true,phone,premium:false});
    }
    if(body.action==="approve"||body.action==="reject"){
      const phone=normalizePhone(body.phone);
      if(!phone)return json({error:"bad phone"},400);
      let note=null;
      if(body.action==="approve"){
        note=await activatePremiumAndNotify(env,phone,"owner-approved");
        await ensureProofCode(env.DB,phone);}
      await env.DB.prepare("UPDATE premium_requests SET status=?,decided_at=datetime('now') WHERE phone=? AND status='pending'")
        .bind(body.action==="approve"?"approved":"rejected",phone).run();
      if(body.action==="reject")await notifyUserEvent(env,phone,
        "Payment not approved yet ❌\nSend clear proof on WhatsApp, or earn Premium free by task.","/#premium");
      const left=await env.DB.prepare("SELECT COUNT(*) AS n FROM premium_requests WHERE status='pending'").first();
      return json({ok:true,phone,premium:body.action==="approve",pendingCount:left?.n??0,...(note||{})});
    }
    if(body.action==="task-proof"){ // Diana watches the private screen record
      const sub=await env.DB.prepare("SELECT * FROM task_submissions WHERE id=?").bind(+body.id||0).first();
      if(!sub)return json({error:"not found"},404);
      let bytes=null;
      if(sub.storage==="r2"&&env.PROOFS&&sub.r2_key){const o=await env.PROOFS.get(sub.r2_key);if(o)bytes=new Uint8Array(await o.arrayBuffer());}
      else{const {results}=await env.DB.prepare("SELECT data FROM task_chunks WHERE sub_id=? ORDER BY idx ASC").bind(sub.id).all();
        if(results.length){const parts=results.map(r=>new Uint8Array(r.data));bytes=new Uint8Array(parts.reduce((a,b)=>a+b.length,0));
          let off=0;for(const part of parts){bytes.set(part,off);off+=part.length;}}}
      if(!bytes)return json({error:"proof file gone (already decided)"},410);
      return new Response(bytes,{headers:{"content-type":sub.mime||"video/mp4","cache-control":"no-store","content-disposition":"inline"}});
    }
    if(body.action==="task-approve"||body.action==="task-reject"){
      const sub=await env.DB.prepare("SELECT * FROM task_submissions WHERE id=? AND status='pending'").bind(+body.id||0).first();
      if(!sub)return json({error:"not waiting"},404);
      const approve=body.action==="task-approve";
      let note=null;
      if(approve){
        note=await activatePremiumAndNotify(env,sub.phone,"task-earned");
        await ensureProofCode(env.DB,sub.phone);
      }
      await env.DB.prepare("UPDATE task_submissions SET status=?,decided_at=datetime('now') WHERE id=?")
        .bind(approve?"approved":"rejected",sub.id).run();
      await deleteProof(env,sub); // private video deleted once TheBetCeo has decided
      if(!approve)await notifyUserEvent(env,sub.phone,
        "Task not approved yet ❌\nPost again, record clearly (10–20 seconds), and upload again.","/#premium");
      const left=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM premium_requests WHERE status='pending')+(SELECT COUNT(*) FROM task_submissions WHERE status='pending') AS n").first();
      return json({ok:true,phone:sub.phone,premium:approve,pendingCount:left?.n??0,...(note||{})});
    }
    if(body.action==="search-contacts"){
      const q="%"+String(body.query||"").trim().slice(0,60)+"%";
      const {results}=await env.DB.prepare(
        "SELECT name,phone,city,gender,created_at FROM contacts WHERE name LIKE ? OR phone LIKE ? ORDER BY id DESC LIMIT 50")
        .bind(q,q).all();
      return json({contacts:results});
    }
    if(body.action==="remove-contacts"){
      // Diana's removal list: phones array or pasted text, one per line.
      const raw=Array.isArray(body.phones)?body.phones:String(body.text||"").split(/[\s,;]+/);
      let phones=[...new Set(raw.map(x=>normalizePhone(x)).filter(Boolean))].slice(0,500);
      if(Array.isArray(body.names)&&body.names.length){
        const wanted=new Set(body.names.map(n=>String(n).trim().toLowerCase()));
        const {results}=await env.DB.prepare("SELECT name,phone FROM contacts").all();
        const base=n=>String(n||"").replace(/^(?:✅\s*)+/,"").replace(/(?:\.TBC)+$/i,"").trim().toLowerCase();
        phones=[...new Set([...phones,...results.filter(c=>wanted.has(base(c.name))).map(c=>c.phone)])];
      }
      if(!phones.length)return json({error:"no valid numbers"},400);
      let removed=0;const notFound=[];
      for(const phone of phones){
        if(phone==="+2347069260719"){notFound.push(phone+" (owner, kept)");continue;}
        const r=await env.DB.prepare("DELETE FROM contacts WHERE phone=?").bind(phone).run();
        if(r.meta&&r.meta.changes>0){
          removed++;
          await env.DB.prepare("DELETE FROM premium WHERE phone=?").bind(phone).run().catch(()=>{});
          await env.DB.prepare("DELETE FROM profile_photos WHERE phone=?").bind(phone).run().catch(()=>{});
          await env.DB.prepare("DELETE FROM premium_requests WHERE phone=?").bind(phone).run().catch(()=>{});
        }else notFound.push(phone);
      }
      const total=await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts").first();
      return json({ok:true,removed,notFound,totalContacts:total?.n??0});
    }
    if(body.action==="sponsored-image"){ // Diana previews the ad picture
      const row=await env.DB.prepare("SELECT image_mime,image_data FROM sponsored_ads WHERE id=?").bind(+body.id||0).first();
      if(!row||!row.image_data)return json({error:"no picture"},404);
      return new Response(row.image_data,{headers:{"content-type":row.image_mime||"image/jpeg","cache-control":"no-store","x-content-type-options":"nosniff"}});
    }
    if(body.action==="sponsored-settings"){
      const price=Math.round(+body.priceNgn),days=Math.round(+body.days),slots=Math.round(+body.maxSlots);
      if(!(price>=100&&price<=1000000)||!(days>=1&&days<=365)||!(slots>=1&&slots<=50))
        return json({error:"Price ₦100+, days 1-365, slots 1-50."},400);
      await env.DB.prepare("UPDATE sponsored_settings SET price_ngn=?,days=?,max_slots=? WHERE id=1").bind(price,days,slots).run();
      return json({ok:true,sponsoredCfg:{priceNgn:price,days,maxSlots:slots}});
    }
    if(body.action==="sponsored-preview"){ // Preview (examples = 5/5 full) / Live toggle
      await ensureSponsoredTables(env.DB);
      const on=body.preview?1:0;
      const cfg=await sponsoredSettings(env.DB);
      const ends=on?new Date(Date.now()+(cfg.days||7)*864e5).toISOString().slice(0,19).replace("T"," "):null;
      await env.DB.prepare("UPDATE sponsored_settings SET preview_full=?,preview_ends_at=? WHERE id=1").bind(on,ends).run();
      return json({ok:true,previewFull:!!on,previewEndsAt:ends});
    }
    if(body.action==="sponsored-example"){
      const show=body.show?1:0;
      await env.DB.prepare("UPDATE sponsored_settings SET show_example=? WHERE id=1").bind(show).run();
      return json({ok:true,showExample:!!show});
    }
    if(["sponsored-approve","sponsored-reject","sponsored-extend","sponsored-remove"].includes(body.action)){
      await sweepExpired(env);
      const ad=await env.DB.prepare("SELECT * FROM sponsored_ads WHERE id=?").bind(+body.id||0).first();
      if(!ad)return json({error:"ad not found"},404);
      const cfg=await sponsoredSettings(env.DB);
      if(body.action==="sponsored-approve"){
        if(ad.status!=="pending")return json({error:"not waiting"},409);
        if(!(await isPremium(env.DB,ad.phone)))return json({error:"Only verified members can post Sponsored ads ⭐ This advertiser is not verified yet."},403);
        const live=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first();
        if((live?.n??0)>=cfg.maxSlots)
          return json({error:`Top section is full (${cfg.maxSlots} slots). Wait for one to expire, remove one, or raise max slots.`},409);
        const days=ad.days||cfg.days;
        const ends=new Date(Date.now()+days*86400000).toISOString().slice(0,19).replace("T"," ");
        await env.DB.prepare("UPDATE sponsored_ads SET status='live',starts_at=datetime('now'),ends_at=?,decided_at=datetime('now'),expired_notified=0 WHERE id=?")
          .bind(ends,ad.id).run();
        const pushSent=await notifyUserEvent(env,ad.phone,
          `Sponsored ⭐ is LIVE\nYour ad \u201c${ad.business}\u201d is now at the very top of TheBetCeo 📲 for ${days===7?"a week":days+" days"}.`,"/#sponsored");
        return json({ok:true,id:ad.id,status:"live",endsAt:ends,pushSent});
      }
      if(body.action==="sponsored-reject"){
        if(ad.status!=="pending")return json({error:"not waiting"},409);
        await env.DB.prepare("UPDATE sponsored_ads SET status='rejected',decided_at=datetime('now') WHERE id=?").bind(ad.id).run();
        const pushSent=await notifyUserEvent(env,ad.phone,
          "Sponsored ⭐ not approved yet ❌\nCheck your payment proof / ad picture and message TheBetCeo on WhatsApp.","/#sponsored");
        return json({ok:true,id:ad.id,status:"rejected",pushSent});
      }
      if(body.action==="sponsored-extend"){
        if(!(await isPremium(env.DB,ad.phone)))return json({error:"Only verified members can post Sponsored ads ⭐ This advertiser is not verified yet."},403);
        const extra=Math.min(365,Math.max(1,Math.round(+body.days)||cfg.days));
        const base=ad.status==="live"&&ad.ends_at&&new Date(ad.ends_at.replace(" ","T")+"Z")>new Date()
          ?new Date(ad.ends_at.replace(" ","T")+"Z"):new Date();
        const live=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live' AND id<>?").bind(ad.id).first();
        if(ad.status!=="live"&&(live?.n??0)>=cfg.maxSlots)
          return json({error:`Top section is full (${cfg.maxSlots} slots).`},409);
        const ends=new Date(base.getTime()+extra*86400000).toISOString().slice(0,19).replace("T"," ");
        await env.DB.prepare("UPDATE sponsored_ads SET status='live',starts_at=COALESCE(starts_at,datetime('now')),ends_at=?,expired_notified=0 WHERE id=?")
          .bind(ends,ad.id).run();
        const pushSent=await notifyUserEvent(env,ad.phone,
          `Sponsored ⭐ extended\nYour ad \u201c${ad.business}\u201d stays at the top until ${ends.slice(0,10)}.`,"/#sponsored");
        return json({ok:true,id:ad.id,status:"live",endsAt:ends,pushSent});
      }
      // remove
      await env.DB.prepare("UPDATE sponsored_ads SET status='removed',decided_at=datetime('now') WHERE id=?").bind(ad.id).run();
      const pushSent=await notifyUserEvent(env,ad.phone,
        `Sponsored ⭐ removed\nYour ad \u201c${ad.business}\u201d has left the top of the page. Message TheBetCeo on WhatsApp if this is a mistake.`,"/#sponsored");
      return json({ok:true,id:ad.id,status:"removed",pushSent});
    }
    if(body.action==="lift-ban"){
      await liftBan(env.DB,String(body.kind||""),String(body.keyHash||""));
      return json({ok:true});
    }
    if(body.action==="tag-owner-push"){ // tag Diana's push sub so security alerts reach only her
      const endpoint=String(body.endpoint||"");
      if(/^https:\/\//.test(endpoint)){
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
        try{await env.DB.prepare("ALTER TABLE push_subscriptions ADD COLUMN phone TEXT").run();}catch(e){}
        await env.DB.prepare("UPDATE push_subscriptions SET phone='+2347069260719' WHERE endpoint=?").bind(endpoint).run();
      }
      return json({ok:true});
    }
    if(body.action==="make-code"){
      const code="TBC-"+[...crypto.getRandomValues(new Uint8Array(10))].map(b=>"ABCDEFGHJKMNPQRSTUVWXYZ23456789"[b%31]).join("");
      await env.DB.prepare("INSERT INTO premium_codes (code) VALUES (?)").bind(code).run();
      return json({code},201);
    }
    if(body.action==="change-code"){
      if(env.ADMIN_KEY||env.ADMIN_CODE)return json({error:"Admin PIN is set in Cloudflare secret ADMIN_KEY. Change it there (Pages > Settings > Variables and secrets), then redeploy."},400);
      const code=String(body.newCode||"");
      if(code.length<6)return json({error:"code must be at least 6 characters"},400);
      await setCode(env.DB,code);
      return json({ok:true,message:"Owner code changed. Use the new code next login."});
    }
    return json({error:"bad action"},400);
  }catch(e){return json({error:"server error"},500);}
}
