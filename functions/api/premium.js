// /api/premium — one-time ₦1,000 Premium, by phone. No expiry.
// GET  ?phone= -> {premium,hidden}
// POST {phone,code} activate with owner-issued code (env PREMIUM_CODE or one-time premium_codes row)
// POST {phone,action:"hide"|"show"} premium-only privacy control
// POST {phone,admin:true} + header x-send-secret=SEND_SECRET -> owner activates after manual proof
// POST {action:"make-code"} + admin header -> {code} one-time activation code for Diana to give payer
import {normalizePhone,ensureTables,isPremium,strictPhoneProof,proofPresented} from "./contacts.js";
import {securityStatus,recordFail,clearFails,rateLimited,writeGuard} from "./security.js";
import {activatePremiumAndNotify,VERIFIED_MESSAGE} from "./verified.js";
import {getSettings} from "./settings.js";
import {notifyOwner} from "./notify.js";
import {recordRevenue,paymentFrom} from "./revenue.js";
import {issueDeviceToken,deviceCookie} from "./device-token.js";
import {validateImageBytes} from "./profile-photo.js";
import {insertFreshActivationCode,activationCodeCandidates} from "./activation-code.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const isPlainObject=v=>!!v&&typeof v==="object"&&!Array.isArray(v);
// D1 rows_read emergency: DDL once per isolate (was every request,
// incl. the owner badge poll every 60s), badge count cached 30s.
const premiumEnsured=new WeakMap();
function ensurePremiumTables(db){
  if(!premiumEnsured.has(db))
    premiumEnsured.set(db,ensurePremiumTablesOnce(db).catch(e=>{
      premiumEnsured.delete(db);throw e;}));
  return premiumEnsured.get(db);
}
async function ensurePremiumTablesOnce(db){
    await db.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    try{await db.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
    try{await db.prepare("ALTER TABLE premium_codes ADD COLUMN bound_phone TEXT").run();}catch(e){}
    await db.prepare("CREATE TABLE IF NOT EXISTS premium_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
    // Issue 62: at most ONE pending request per phone, enforced by a
    // partial unique index (not check-then-insert). If the live table
    // already holds duplicates, keep the oldest pending row per phone
    // and retry — the queue Diana sees must never double-count.
    try{await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_premium_requests_one_pending ON premium_requests(phone) WHERE status='pending'").run();}
    catch(e){
      await db.prepare("DELETE FROM premium_requests WHERE status='pending' AND id NOT IN (SELECT MIN(id) FROM premium_requests WHERE status='pending' GROUP BY phone)").run();
      await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_premium_requests_one_pending ON premium_requests(phone) WHERE status='pending'").run();
    }
    try{await db.prepare("ALTER TABLE premium_requests ADD COLUMN proof_mime TEXT").run();}catch(e){}
    try{await db.prepare("ALTER TABLE premium_requests ADD COLUMN proof_data BLOB").run();}catch(e){}
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_premium_requests_status ON premium_requests(status)").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_premium_codes_used ON premium_codes(used_by,revoked)").run();
    await db.prepare("CREATE TABLE IF NOT EXISTS task_submissions (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', mime TEXT, size INTEGER, storage TEXT, r2_key TEXT, claim_hash TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
    await db.prepare("CREATE TABLE IF NOT EXISTS sponsored_ads (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, business TEXT NOT NULL, ad_text TEXT NOT NULL, image_mime TEXT, image_data BLOB, status TEXT NOT NULL DEFAULT 'pending', paid INTEGER NOT NULL DEFAULT 0, payment_method TEXT, price_ngn INTEGER NOT NULL DEFAULT 2000, days INTEGER NOT NULL DEFAULT 7, starts_at TEXT, ends_at TEXT, expired_notified INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
    await db.prepare("CREATE TABLE IF NOT EXISTS reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, rating INTEGER, category TEXT NOT NULL DEFAULT 'opinion', message TEXT NOT NULL, name TEXT, phone TEXT, status TEXT NOT NULL DEFAULT 'new', created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_task_status ON task_submissions(status)").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_sponsored_status ON sponsored_ads(status)").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_reviews_status ON reviews(status)").run();
}
const pendingCache=new WeakMap();
export async function onRequest({request,env}){
  if(!env.DB) return json({error:"database not bound yet"},503);
  try{
    await ensureTables(env.DB);
    await ensurePremiumTables(env.DB);
    if(request.method==="GET"){
      const q=new URL(request.url).searchParams;
      if(q.get("pending")==="1"){ // count only, no numbers — for owner badge
        const hit=pendingCache.get(env.DB);
        if(hit&&Date.now()-hit.at<5000)return json({pending:hit.n});
        const r=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM premium_requests WHERE status='pending')+(SELECT COUNT(*) FROM task_submissions WHERE status='pending')+(SELECT COUNT(*) FROM sponsored_ads WHERE status='pending')+(SELECT COUNT(*) FROM reviews WHERE status='new') AS n").first();
        pendingCache.set(env.DB,{at:Date.now(),n:r?.n??0});
        return json({pending:r?.n??0});
      }
      const phone=normalizePhone(q.get("phone")||"");
      if(!phone) return json({error:"bad phone"},400);
      const r=await env.DB.prepare("SELECT hidden,activated_at FROM premium WHERE phone=?").bind(phone).first();
      // Minimum public status (Issue 95): no method/payment detail.
      // hidden+since stay because the member's own page needs them for
      // the Hide/Show label and the verified banner.
      return json({premium:!!r,verified:!!r,hidden:!!r?.hidden,since:r?.activated_at||null,
        message:r?VERIFIED_MESSAGE:null});
    }
    if(request.method!=="POST") return json({error:"method not allowed"},405);
    let body,proofFile=null;
    if((request.headers.get("content-type")||"").includes("multipart/form-data")){
      let form;try{form=await request.formData();}catch{return json({error:"bad form"},400);}
      body={action:form.get("action"),phone:form.get("phone")};
      const f=form.get("proof");if(f&&typeof f!=="string"&&f.size)proofFile=f;
    }else{try{body=await request.json();}catch{return json({error:"bad json"},400);}}
    // Issue 63: null/array/string/number bodies are 400, never a 500.
    if(!isPlainObject(body)) return json({error:"bad json"},400);
    // Issue 64: whitelist actions BEFORE anything can consume a code.
    // Absent/empty action = activation (compatibility); a typo is a 400
    // with the code untouched, never a silent activation.
    const ACTIONS=["make-code","request","hide","show"];
    if(body.action!==undefined&&body.action!==null&&body.action!==""&&!ACTIONS.includes(body.action))
      return json({error:"bad action",actions:[...ACTIONS,"(no action = activate with code)"]},400);
    // Issue 64: admin activation only when admin===true — the string
    // "false" (or any truthy non-boolean) takes the normal code path.
    const adminActivation=body.admin===true;
    const admin=env.SEND_SECRET&&request.headers.get("x-send-secret")===env.SEND_SECRET;
    if(body.action==="make-code"){
      if(!admin) return json({error:"unauthorized"},401);
      // Same buyer binding as admin make-code when a buyer is supplied.
      const buyerRaw=body.buyerPhone??body.phone;
      const boundPhone=buyerRaw===undefined||buyerRaw===null||buyerRaw===""
        ?null:normalizePhone(buyerRaw);
      if(buyerRaw&&!boundPhone) return json({error:"bad buyer phone"},400);
      const code=await insertFreshActivationCode(env.DB,boundPhone);
      return json({code,boundPhone},201);
    }
    const phone=normalizePhone(body.phone);
    if(!phone) return json({error:"bad phone"},400);
    if(body.action==="request"){ // manual payment proof submission -> pending queue for owner
      const paused=await writeGuard(env,"premium");if(paused)return json({error:paused},403);
      if(await rateLimited(env,request,"premium-request",10,3600)) return json({error:"too many requests, try again later"},429);
      if(await isPremium(env.DB,phone)) return json({ok:true,premium:true,pending:false});
      // Diana 2026-12-26: nobody requests verification without paying
      // or doing the task. Manual transfer = upload the receipt
      // screenshot here; no receipt, no queue, no owner alert.
      if(!proofFile) return json({error:"proof required",
        message:"Upload your transfer receipt screenshot first — then tap I have paid. No receipt, no approval request."},400);
      if(proofFile.size>5*1024*1024) return json({error:"Receipt picture too big (max 5MB). Screenshot it again and retry."},413);
      const proofBytes=new Uint8Array(await proofFile.arrayBuffer());
      const proofMime=validateImageBytes(proofBytes);
      if(!proofMime) return json({error:"Only a real receipt picture (JPG, PNG or WebP)."},415);
      const proofBlob=proofBytes.buffer.slice(proofBytes.byteOffset,proofBytes.byteOffset+proofBytes.byteLength);
      // Issue 65 + 62, one atomic statement: queue ONLY a registered
      // number, only if not already Premium, only one pending row —
      // concurrent requests cannot duplicate the queue or create a
      // premium orphan for an unregistered number.
      const queued=await env.DB.prepare(
        `INSERT OR IGNORE INTO premium_requests (phone,proof_mime,proof_data)
         SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM contacts WHERE phone=?)
           AND NOT EXISTS (SELECT 1 FROM premium WHERE phone=?)
         RETURNING id`).bind(phone,proofMime,proofBlob,phone,phone).first();
      if(queued){
        // Best-effort (Issue 86): queueing must not fail on notify.
        try{await notifyOwner(env,{key:`premium-request:${queued.id}`,
          body:"New Premium ⭐ payment waiting ⏳\nReceipt uploaded — check it and approve in Admin.",url:"/owner"});}catch(e){}
        // No device token here: typing a number must never mint a
        // credential that can read that number's private picture.
        return json({ok:true,pending:true,deviceToken:null});
      }
      if(await isPremium(env.DB,phone)) return json({ok:true,premium:true,pending:false});
      const contact=await env.DB.prepare("SELECT phone FROM contacts WHERE phone=?").bind(phone).first();
      if(!contact) return json({error:"register first",
        message:"Save your contact first, then send your Premium ⭐ payment proof."},404);
      // Already queued: replace the receipt with the newest upload and
      // alert Diana again (new proof, same queue row).
      const upd=await env.DB.prepare("UPDATE premium_requests SET proof_mime=?,proof_data=? WHERE phone=? AND status='pending' RETURNING id")
        .bind(proofMime,proofBlob,phone).first();
      if(upd){try{await notifyOwner(env,{key:`premium-request:${upd.id}:proof:${Date.now()}`,
        body:"Premium ⭐ receipt updated ⏳\nCheck the new proof and approve in Admin.",url:"/owner"});}catch(e){}}
      return json({ok:true,pending:true,deviceToken:null});
    }
    if(body.action==="hide"||body.action==="show"){
      if(!(await isPremium(env.DB,phone))) return json({error:"premium only"},403);
      // Ban check FIRST (Issue 79): while banned, even the correct key
      // is rejected, and no fail/token/owner alert is recorded, so
      // guessing can neither bypass the ban nor flood Diana's alerts.
      if(!admin){
        const st=await securityStatus(env,request,"activation",body.deviceId);
        if(st.locked)return json({error:"Banned for 24 hours after 2 wrong activation keys. Message the owner on WhatsApp.",locked:true,lockedUntil:st.until},429);
      }
      // Proof required: knowing a premium number is not enough to hide/show it.
      // Owner-device proofs: proof code, approved task claim, photo token —
      // strictly bound to this phone and a live Premium row (Issue 66);
      // the shared env code never proves ownership of a number.
      const proof=admin||await strictPhoneProof(env,phone,body);
      if(!proof){
        // Issue 67: ANY presented-but-wrong proof (code, claim or
        // photoToken) records a failure — no unlimited guessing oracle.
        // No proof presented at all is not a guess and records nothing.
        if(proofPresented(body)){const f=await recordFail(env,request,"activation",body.deviceId,phone);
          return json({error:f.locked?"Wrong proof. Banned for 24 hours. Owner alerted.":"Wrong proof. ⚠️ 1 trial left before a 24-hour ban.",triesLeft:f.triesLeft,locked:f.locked},403);}
        return json({error:"proof required",message:"Open your profile page on this phone, or message TheBetCeo on WhatsApp to hide/show."},403);}
      // Issue 62: confirm the Premium row still exists at write time —
      // a concurrent deactivate must not get a false {ok,hidden} reply.
      const upd=await env.DB.prepare("UPDATE premium SET hidden=? WHERE phone=? RETURNING hidden")
        .bind(body.action==="hide"?1:0,phone).first();
      if(!upd) return json({error:"premium only"},403);
      return json({ok:true,hidden:!!upd.hidden});
    }
    // activation
    if(!adminActivation){
      const st=await securityStatus(env,request,"activation",body.deviceId);
      if(st.locked)return json({error:"Banned for 24 hours after 2 wrong activation keys. Message the owner on WhatsApp.",lockedUntil:st.until},429);
    }
    if(adminActivation){
      if(!admin) return json({error:"unauthorized"},401);
    }else{
      var redeemedCode=null;
      const code=String(body.code||"").trim().toUpperCase();
      if(!code) return json({error:"code required"},400);
      // Already Premium (Issue 104): succeed WITHOUT consuming the
      // fresh code — it stays usable for the person who paid for it.
      // Same response whatever the code, so this is not a guessing oracle.
      if(await isPremium(env.DB,phone))
        return json({ok:true,premium:true,alreadyPremium:true,
          message:"Premium ⭐ is already active on this number — your code was NOT used. Keep it safe or give it to the person who paid."});
      if(!(env.PREMIUM_CODE&&activationCodeCandidates(code).includes(String(env.PREMIUM_CODE).toUpperCase().replace(/[^A-Z0-9]/g,"")))){
        // Diana 2026-12-26: activation code is SINGLE-USE. It expires
        // the moment it verifies an account (revoked=1 below, right
        // after activation) — a used code never works again for anyone,
        // including the same number. Typing is hyphen/case-insensitive.
        let row=null;
        for(const cand of activationCodeCandidates(code)){
          row=await env.DB.prepare("SELECT code,used_by,revoked,bound_phone FROM premium_codes WHERE code=?").bind(cand).first();
          if(row)break;
        }
        // Revoked/expired codes never reactivate. A buyer-bound code
        // redeems ONLY on the buyer's number — on any other number it
        // fails exactly like a wrong key (same ban path, no hint that
        // the code itself is real).
        if(!row||row.revoked||row.used_by||
           (row.bound_phone&&row.bound_phone!==phone)){
          const f=await recordFail(env,request,"activation",body.deviceId,phone);
          return json({error:f.locked?"Wrong or already-used activation key. You are banned for 24 hours. The owner has been alerted."
            :"Wrong or already-used activation key. ⚠️ 1 trial left — one more wrong key and you will be banned for 24 hours.",triesLeft:f.triesLeft,locked:f.locked},403);
        }
        // Atomic single-use claim: only an unused code can be claimed,
        // exactly once, even under concurrent redemption.
        const claim=await env.DB.prepare("UPDATE premium_codes SET used_by=? WHERE code=? AND revoked=0 AND used_by IS NULL AND (bound_phone IS NULL OR bound_phone=?) RETURNING code").bind(phone,row.code,phone).first();
        redeemedCode=row.code;
        if(!claim){const f=await recordFail(env,request,"activation",body.deviceId,phone);
          return json({error:"That activation key was already used.",triesLeft:f.triesLeft,locked:f.locked},403);}
      }
    }
    if(!adminActivation)await clearFails(env,request,"activation",body.deviceId);
    const note=await activatePremiumAndNotify(env,phone,adminActivation?"manual-proof":"code");
    // Expire the activation code NOW that the account is verified:
    // single-use, dead forever (a regenerated same key is a fresh row
    // reset by insertFreshActivationCode). Ownership proof from here
    // is the device token issued below, never the activation code.
    if(!adminActivation&&typeof redeemedCode!=="undefined"&&redeemedCode)
      await env.DB.prepare("UPDATE premium_codes SET revoked=1 WHERE code=?").bind(redeemedCode).run().catch(()=>{});
    // Revenue only on a genuinely NEW activation (Issue 87): repeat
    // Activate with the collected tick must not duplicate money.
    // Default amount = settings price (default ₦1,000).
    if(adminActivation&&note.newlyVerified){const pay=paymentFrom(body,(await getSettings(env.DB)).premiumPriceNgn);
      if(pay.collected)await recordRevenue(env.DB,{ref:`premium-manual:${phone}:${Date.now()}`,kind:"premium",method:"manual-proof",phone,amountNgn:pay.amountNgn});}
    await env.DB.prepare("UPDATE premium_requests SET status='approved',decided_at=datetime('now') WHERE phone=? AND status='pending'").bind(phone).run();
    const deviceToken=adminActivation?null:await issueDeviceToken(env.DB,phone).catch(()=>null);
    const r=json({ok:true,premium:true,deviceToken,...note});
    if(deviceToken)r.headers.set("set-cookie",deviceCookie(deviceToken));
    return r;
  }catch(e){return json({error:"server error"},500);}
}
