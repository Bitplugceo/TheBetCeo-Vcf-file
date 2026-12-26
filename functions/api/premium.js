// /api/premium — one-time ₦1,000 Premium, by phone. No expiry.
// GET  ?phone= -> {premium,hidden}
// POST {phone,code} activate with owner-issued code (env PREMIUM_CODE or one-time premium_codes row)
// POST {phone,action:"hide"|"show"} premium-only privacy control
// POST {phone,admin:true} + header x-send-secret=SEND_SECRET -> owner activates after manual proof
// POST {action:"make-code"} + admin header -> {code} one-time activation code for Diana to give payer
import {normalizePhone,ensureTables,isPremium} from "./contacts.js";
import {securityStatus,recordFail,clearFails,rateLimited,sha256} from "./security.js";
import {activatePremiumAndNotify,VERIFIED_MESSAGE} from "./verified.js";
import {getSettings} from "./settings.js";
import {notifyOwner} from "./notify.js";
import {recordRevenue,paymentFrom} from "./revenue.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export async function onRequest({request,env}){
  if(!env.DB) return json({error:"database not bound yet"},503);
  try{
    await ensureTables(env.DB);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
    if(request.method==="GET"){
      const q=new URL(request.url).searchParams;
      if(q.get("pending")==="1"){ // count only, no numbers — for owner badge
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS task_submissions (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', mime TEXT, size INTEGER, storage TEXT, r2_key TEXT, claim_hash TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS sponsored_ads (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, business TEXT NOT NULL, ad_text TEXT NOT NULL, image_mime TEXT, image_data BLOB, status TEXT NOT NULL DEFAULT 'pending', paid INTEGER NOT NULL DEFAULT 0, payment_method TEXT, price_ngn INTEGER NOT NULL DEFAULT 2000, days INTEGER NOT NULL DEFAULT 7, starts_at TEXT, ends_at TEXT, expired_notified INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, rating INTEGER, category TEXT NOT NULL DEFAULT 'opinion', message TEXT NOT NULL, name TEXT, phone TEXT, status TEXT NOT NULL DEFAULT 'new', created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
        const r=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM premium_requests WHERE status='pending')+(SELECT COUNT(*) FROM task_submissions WHERE status='pending')+(SELECT COUNT(*) FROM sponsored_ads WHERE status='pending')+(SELECT COUNT(*) FROM reviews WHERE status='new') AS n").first();
        return json({pending:r?.n??0});
      }
      const phone=normalizePhone(q.get("phone")||"");
      if(!phone) return json({error:"bad phone"},400);
      const r=await env.DB.prepare("SELECT hidden,method,activated_at FROM premium WHERE phone=?").bind(phone).first();
      return json({premium:!!r,verified:!!r,hidden:!!r?.hidden,method:r?.method||null,since:r?.activated_at||null,
        message:r?VERIFIED_MESSAGE:null});
    }
    if(request.method!=="POST") return json({error:"method not allowed"},405);
    let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
    const admin=env.SEND_SECRET&&request.headers.get("x-send-secret")===env.SEND_SECRET;
    if(body.action==="make-code"){
      if(!admin) return json({error:"unauthorized"},401);
      const code="TBC-"+[...crypto.getRandomValues(new Uint8Array(10))].map(b=>"ABCDEFGHJKMNPQRSTUVWXYZ23456789"[b%31]).join("");
      await env.DB.prepare("INSERT INTO premium_codes (code) VALUES (?)").bind(code).run();
      return json({code},201);
    }
    const phone=normalizePhone(body.phone);
    if(!phone) return json({error:"bad phone"},400);
    if(body.action==="request"){ // manual payment proof submission -> pending queue for owner
      const ss=await getSettings(env.DB);if(ss.maintenance||!ss.premiumSalesOpen)return json({error:"Premium sales are paused right now ⏸️"},403);
      if(await rateLimited(env,request,"premium-request",10,3600)) return json({error:"too many requests, try again later"},429);
      if(await isPremium(env.DB,phone)) return json({ok:true,premium:true,pending:false});
      const ex=await env.DB.prepare("SELECT id FROM premium_requests WHERE phone=? AND status='pending'").bind(phone).first();
      if(!ex){await env.DB.prepare("INSERT INTO premium_requests (phone) VALUES (?)").bind(phone).run();
        await notifyOwner(env,{key:`premium-request:${phone}:${new Date().toISOString().slice(0,10)}`,
          body:"New Premium ⭐ payment waiting ⏳\nCheck the proof and approve in Admin.",url:"/owner"});}
      return json({ok:true,pending:true});
    }
    if(body.action==="hide"||body.action==="show"){
      if(!(await isPremium(env.DB,phone))) return json({error:"premium only"},403);
      // Proof required: knowing a premium number is not enough to hide/show it.
      const code=String(body.code||"").trim().toUpperCase();
      let proof=admin||(env.PREMIUM_CODE&&code===String(env.PREMIUM_CODE).toUpperCase());
      if(!proof&&code){const row=await env.DB.prepare("SELECT used_by FROM premium_codes WHERE code=?").bind(code).first(); proof=!!row&&row.used_by===phone;}
      // Owner-device proofs (no code box needed for verified members):
      // task claim token, or profile-picture token, both only on their phone.
      if(!proof&&body.claim){try{const row=await env.DB.prepare("SELECT claim_hash FROM task_submissions WHERE phone=? ORDER BY id DESC LIMIT 1").bind(phone).first();
        proof=!!row?.claim_hash&&await sha256(String(body.claim))===row.claim_hash;}catch(e){}}
      if(!proof&&body.photoToken){try{const row=await env.DB.prepare("SELECT token_hash FROM profile_photos WHERE phone=?").bind(phone).first();
        proof=!!row?.token_hash&&await sha256(String(body.photoToken))===row.token_hash;}catch(e){}}
      if(!proof){
        if(code){const f=await recordFail(env,request,"activation",body.deviceId,phone);
          return json({error:f.locked?"Wrong activation key. Banned for 24 hours. Owner alerted.":"Wrong activation key. ⚠️ 1 trial left before a 24-hour ban.",triesLeft:f.triesLeft,locked:f.locked},403);}
        return json({error:"proof required",message:"Open your profile page on this phone, or message TheBetCeo on WhatsApp to hide/show."},403);}
      await env.DB.prepare("UPDATE premium SET hidden=? WHERE phone=?").bind(body.action==="hide"?1:0,phone).run();
      return json({ok:true,hidden:body.action==="hide"});
    }
    // activation
    if(!body.admin){
      const st=await securityStatus(env,request,"activation",body.deviceId);
      if(st.locked)return json({error:"Banned for 24 hours after 2 wrong activation keys. Message the owner on WhatsApp.",lockedUntil:st.until},429);
    }
    if(body.admin){
      if(!admin) return json({error:"unauthorized"},401);
    }else{
      const code=String(body.code||"").trim().toUpperCase();
      if(!code) return json({error:"code required"},400);
      if(!(env.PREMIUM_CODE&&code===String(env.PREMIUM_CODE).toUpperCase())){
        const row=await env.DB.prepare("SELECT code,used_by FROM premium_codes WHERE code=?").bind(code).first();
        if(!row||(row.used_by&&row.used_by!==phone)){
          const f=await recordFail(env,request,"activation",body.deviceId,phone);
          return json({error:f.locked?"Wrong activation key. You are banned for 24 hours. The owner has been alerted."
            :"Wrong activation key. ⚠️ 1 trial left — one more wrong key and you will be banned for 24 hours.",triesLeft:f.triesLeft,locked:f.locked},403);
        }
        const claim=await env.DB.prepare("UPDATE premium_codes SET used_by=? WHERE code=? AND (used_by IS NULL OR used_by=?)").bind(phone,code,phone).run();
        if(claim.meta&&claim.meta.changes===0){const f=await recordFail(env,request,"activation",body.deviceId,phone);
          return json({error:"That activation key was already used on another number.",triesLeft:f.triesLeft,locked:f.locked},403);}
      }
    }
    if(!body.admin)await clearFails(env,request,"activation",body.deviceId);
    const note=await activatePremiumAndNotify(env,phone,body.admin?"manual-proof":"code");
    if(body.admin){const pay=paymentFrom(body,1000);
      if(pay.collected)await recordRevenue(env.DB,{ref:`premium-manual:${phone}:${Date.now()}`,kind:"premium",method:"manual-proof",phone,amountNgn:pay.amountNgn});}
    await env.DB.prepare("UPDATE premium_requests SET status='approved',decided_at=datetime('now') WHERE phone=? AND status='pending'").bind(phone).run();
    return json({ok:true,premium:true,...note});
  }catch(e){return json({error:"server error"},500);}
}
