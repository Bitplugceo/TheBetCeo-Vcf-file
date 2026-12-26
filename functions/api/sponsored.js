// /api/sponsored — Sponsored ⭐ ads at the very top of the page.
// Only VERIFIED (Premium) members already saved on the site can apply,
// and only with an ownership proof for their own number (issue 110):
// premium proof code, task claim token, or profile-photo token, sent as
// headers x-proof-code / x-task-claim / x-photo-token (or form/JSON
// fields proofCode / claim / photoToken). Default ₦2,000 for a week,
// top 5 only; Diana approves/rejects/extends/removes in admin and can
// hide the whole section (hidden = no ads, no examples, no pictures).
// Live ads auto-expire; advertiser + slot-free pushes on expiry.
import {normalizePhone,ensureTables,contactName,isPremium} from "./contacts.js";
import {rateLimited,sha256} from "./security.js";
import {notifyUserEvent} from "./verified.js";
import {notifySlotFree,notifyOwner} from "./notify.js";
import {getSettings} from "./settings.js";
import {storedBytes} from "./profile-photo.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export const MAX_AD_IMAGE=600*1024;
export async function ensureSponsoredTables(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS sponsored_ads (
    id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL,
    business TEXT NOT NULL, ad_text TEXT NOT NULL,
    image_mime TEXT, image_data BLOB,
    status TEXT NOT NULL DEFAULT 'pending',
    paid INTEGER NOT NULL DEFAULT 0, payment_method TEXT,
    price_ngn INTEGER NOT NULL DEFAULT 2000, days INTEGER NOT NULL DEFAULT 7,
    starts_at TEXT, ends_at TEXT, expired_notified INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS sponsored_settings (
    id INTEGER PRIMARY KEY CHECK(id=1), price_ngn INTEGER NOT NULL DEFAULT 2000,
    days INTEGER NOT NULL DEFAULT 7, max_slots INTEGER NOT NULL DEFAULT 5)`).run();
  await db.prepare("INSERT OR IGNORE INTO sponsored_settings (id,price_ngn,days,max_slots) VALUES (1,2000,7,5)").run();
  try{await db.prepare("ALTER TABLE sponsored_settings ADD COLUMN show_example INTEGER NOT NULL DEFAULT 1").run();}catch(e){}
  // Legacy preview columns kept only so old admin calls cannot crash on a
  // fresh DB; nothing reads them any more (issue 116 — no dead preview).
  try{await db.prepare("ALTER TABLE sponsored_settings ADD COLUMN preview_full INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  try{await db.prepare("ALTER TABLE sponsored_settings ADD COLUMN preview_ends_at TEXT").run();}catch(e){}
  // Section visibility is Diana's switch alone (default shown). Empty top
  // shows 3 EXAMPLE awareness cards + apply; a real ad replaces them.
  try{await db.prepare("ALTER TABLE sponsored_settings ADD COLUMN section_hidden INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  try{await db.prepare("ALTER TABLE sponsored_ads ADD COLUMN claimed_at TEXT").run();}catch(e){}
  // Issue 112: one pending/live application per phone, enforced by the DB
  // so concurrent applies cannot both insert. Additive; if legacy
  // duplicates already exist the index simply is not created yet.
  try{await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_sponsored_active_phone
    ON sponsored_ads(phone) WHERE status IN ('pending','live')`).run();}catch(e){}
}
const clampInt=(v,lo,hi,fallback)=>{
  const n=Math.round(+v);
  return Number.isFinite(n)?Math.min(hi,Math.max(lo,n)):fallback;
};
export async function sponsoredSettings(db){
  await ensureSponsoredTables(db);
  const r=await db.prepare("SELECT price_ngn,days,max_slots,show_example,section_hidden FROM sponsored_settings WHERE id=1").first();
  const sectionVisible=r?.section_hidden!==1;
  // Issue 117: settings are clamped on read — top 5 ceiling, sane price/days
  // — so a bad stored value can never flood or permanently close the top.
  return {priceNgn:clampInt(r?.price_ngn,100,1000000,2000),
    days:clampInt(r?.days,1,365,7),
    maxSlots:clampInt(r?.max_slots,1,5,5),
    // Issue 116: show_example is genuinely wired (and hiding the section
    // always hides examples too).
    showExample:sectionVisible&&r?.show_example!==0,
    sectionVisible,previewFull:false,previewEndsAt:null};
}
// Ownership proof for a phone number (issues 110/113). Any one of:
// premium proof code, earn-by-task claim token, profile-photo token.
export async function hasOwnershipProof(db,phone,creds={}){
  const proof=String(creds.proofCode||creds.proof||creds.code||"");
  const claim=String(creds.claim||creds.taskClaim||"");
  const photoToken=String(creds.photoToken||"");
  if(proof){try{
    if(await db.prepare("SELECT code FROM premium_codes WHERE used_by=? AND code=?").bind(phone,proof).first())return true;
  }catch(e){}}
  if(claim){try{
    const s=await db.prepare("SELECT claim_hash FROM task_submissions WHERE phone=? ORDER BY id DESC LIMIT 1").bind(phone).first();
    if(s?.claim_hash&&await sha256(claim)===s.claim_hash)return true;
  }catch(e){}}
  if(photoToken){try{
    const p=await db.prepare("SELECT token_hash FROM profile_photos WHERE phone=?").bind(phone).first();
    if(p?.token_hash&&await sha256(photoToken)===p.token_hash)return true;
  }catch(e){}}
  return false;
}
const credsFrom=(request,src={})=>({
  proofCode:request.headers.get("x-proof-code")||src.proofCode||src.proof||src.code||"",
  claim:request.headers.get("x-task-claim")||src.claim||src.taskClaim||"",
  photoToken:request.headers.get("x-photo-token")||src.photoToken||"",
});
const sqlNow=()=>new Date().toISOString().slice(0,19).replace("T"," ");
// Auto-expire: live ads past ends_at leave the top section by themselves,
// and the advertiser gets one push. Called on every public/admin read.
// Issue 115: ALL expiries are swept first, then ONE slot-free broadcast
// with the final slotsLeft — never one push per ad.
export async function sweepExpired(env){
  await ensureSponsoredTables(env.DB);
  const now=sqlNow();
  const {results}=await env.DB.prepare(
    "SELECT id,phone,business FROM sponsored_ads WHERE status='live' AND ends_at IS NOT NULL AND ends_at<=?").bind(now).all();
  const expired=[];
  for(const ad of results){
    const r=await env.DB.prepare(
      "UPDATE sponsored_ads SET status='expired',expired_notified=1 WHERE id=? AND status='live'").bind(ad.id).run();
    if(r.meta?.changes)expired.push(ad);
  }
  for(const ad of expired)
    await notifyUserEvent(env,ad.phone,
      `Sponsored ⭐ finished\nYour ad “${ad.business}” has ended and left the top of the page. Apply again to come back.`,"/#sponsored");
  if(expired.length){
    const cfg=await sponsoredSettings(env.DB);
    if(cfg.sectionVisible){
      const left=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first();
      await notifySlotFree(env,{
        key:`slot-free:expired:${expired.map(a=>a.id).sort((a,b)=>a-b).join("-")}`,
        slotsLeft:cfg.maxSlots-(left?.n||0),maxSlots:cfg.maxSlots});
    }
  }
  return expired.length;
}
function magic(bytes){
  if(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return "image/jpeg";
  if(bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47)return "image/png";
  if(String.fromCharCode(...bytes.slice(0,4))==="RIFF"&&String.fromCharCode(...bytes.slice(8,12))==="WEBP")return "image/webp";
  return null;
}
const clean=(s,max)=>String(s||"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,max);
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  try{
    await ensureTables(env.DB);await ensureSponsoredTables(env.DB);
    const url=new URL(request.url);
    if(request.method==="GET"){
      const settings=await sponsoredSettings(env.DB);
      const imageId=url.searchParams.get("image");
      if(imageId){ // ad picture: public only while live AND section shown
        await sweepExpired(env);
        // Issue 108: hidden section serves no ad pictures at all.
        if(!settings.sectionVisible)return json({error:"not found"},404);
        const row=await env.DB.prepare(
          "SELECT image_mime,image_data FROM sponsored_ads WHERE id=? AND status='live'").bind(+imageId||0).first();
        if(!row||!row.image_data)return json({error:"not found"},404);
        // Issue 109: normalise every stored BLOB shape back to real bytes
        // and serve the magic-checked type, never "255,216,…" text.
        const bytes=storedBytes(row.image_data);
        const mime=magic(bytes);
        if(!bytes.length||!mime)return json({error:"not found"},404);
        return new Response(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),
          {headers:{"content-type":mime,"cache-control":"public, max-age=300","x-content-type-options":"nosniff"}});
      }
      await sweepExpired(env);
      // All live ads (for exact full/nextSlotAt), display capped at maxSlots.
      const {results:liveRows}=await env.DB.prepare(
        `SELECT a.id,a.phone,a.business,a.ad_text,a.ends_at,c.name,c.city,
           EXISTS(SELECT 1 FROM premium p WHERE p.phone=a.phone) AS is_premium,
           (a.image_data IS NOT NULL) AS has_image
         FROM sponsored_ads a LEFT JOIN contacts c ON c.phone=a.phone
         WHERE a.status='live' ORDER BY a.starts_at ASC, a.id ASC`).all();
      const liveCount=liveRows.length;
      const full=liveCount>=settings.maxSlots;
      // Issue 114: a slot opens only after (live-max+1) expiries.
      const endsAsc=liveRows.map(a=>a.ends_at).filter(Boolean).sort();
      const nextSlotAt=full?(endsAsc[liveCount-settings.maxSlots]||null):null;
      // Issue 108: hidden section returns NO ads (mine status only).
      const ads=!settings.sectionVisible?[]:liveRows.slice(0,settings.maxSlots).map(a=>({id:a.id,business:a.business,text:a.ad_text,
        name:contactName(a.name||a.business,a.phone,!!a.is_premium),
        city:a.city||null,endsAt:a.ends_at,hasImage:!!a.has_image,
        whatsapp:"https://wa.me/"+a.phone.replace("+","")+
          "?text="+encodeURIComponent("Hello, I saw your Sponsored ⭐ ad on TheBetCeo 📲 — "+a.business)}));
      let mine=null;
      const phone=normalizePhone(url.searchParams.get("phone")||"");
      if(phone){
        const row=await env.DB.prepare(
          "SELECT id,status,paid,business,price_ngn,days,ends_at,created_at FROM sponsored_ads WHERE phone=? ORDER BY id DESC LIMIT 1")
          .bind(phone).first();
        if(row){
          mine={id:row.id,status:row.status,paid:!!row.paid,business:row.business,
            priceNgn:row.price_ngn,days:row.days,endsAt:row.ends_at,appliedAt:row.created_at};
          if(row.status==="pending"){ // Issue 111 improvement: queue position
            const q=await env.DB.prepare(
              "SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='pending' AND id<=?").bind(row.id).first();
            mine.queuePosition=q?.n||1;
          }
        }
      }
      // Empty top: THREE EXAMPLE awareness cards so people know what Sponsored
      // is; apply stays open. First real ad replaces them.
      const exampleWa=biz=>"https://wa.me/2347069260719?text="+
        encodeURIComponent("Hello TheBetCeo, I want my business at the top like the EXAMPLE Sponsored ad ⭐ ("+biz+")");
      const examples=settings.showExample&&ads.length===0?[
        {example:true,business:"TheBetCeo 📲",emoji:"📲",color:"linear-gradient(135deg,#06231f,#0a7a5c)",
         text:"This is how your business will look at the very top ⭐ Everybody who opens this page sees you first.",
         name:"TheBetCeo ✅",city:"Nigeria",
         image:"/api/icon?size=full",whatsapp:exampleWa("TheBetCeo")},
        {example:true,business:"Ada Fashion Store 👗",emoji:"👗",color:"linear-gradient(135deg,#4a1042,#c2185b)",
         text:"Quality clothes, shoes and bags at sweet prices 👗 Nationwide delivery — chat me to order yours today!",
         name:"Ada Fashion ✅",city:"Lagos",whatsapp:exampleWa("Ada Fashion Store")},
        {example:true,business:"Tunde Phones 📱",emoji:"📱",color:"linear-gradient(135deg,#0d2137,#1565c0)",
         text:"Phones, accessories and repairs 📱 Best prices, warranty on every phone — chat me now!",
         name:"Tunde Phones ✅",city:"Abuja",whatsapp:exampleWa("Tunde Phones")},
      ]:[];
      const visible=settings.sectionVisible;
      return json({ads,example:examples[0]||null,examples,settings,preview:false,visible,
        slotsLeft:visible?Math.max(0,settings.maxSlots-liveCount):0,
        full:visible?full:false,
        nextSlotAt:visible?nextSlotAt:null,mine});
    }
    if(request.method!=="POST")return json({error:"method not allowed"},405);
    const ct=request.headers.get("content-type")||"";
    if(ct.includes("application/json")){ // "I have paid" claim for OPay manual
      let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
      // Issue 138: JSON null/array is a 400, never a 500.
      if(!body||typeof body!=="object"||Array.isArray(body))return json({error:"bad json"},400);
      if(body.action!=="paid-claim")return json({error:"bad action"},400);
      if(await rateLimited(env,request,"sponsored-claim",10,3600))
        return json({error:"too many requests, try again later"},429);
      // Issue 113: claims obey the same pauses as applying.
      const ss=await getSettings(env.DB);
      const cfg=await sponsoredSettings(env.DB);
      if(ss.maintenance||!ss.sponsoredOpen||!cfg.sectionVisible)
        return json({error:"Sponsored ads are paused right now ⏸️"},403);
      const phone=normalizePhone(body.phone);
      if(!phone)return json({error:"Enter your WhatsApp number first."},400);
      if(!(await isPremium(env.DB,phone)))return json({error:"verified only",verified:false,
        message:"Only verified members can post Sponsored ads ⭐ Get verified first (Premium ₦1,000 once, or earn it free by task), then come back."},403);
      // Issue 113: only the number's owner can claim it paid.
      if(!(await hasOwnershipProof(env.DB,phone,credsFrom(request,body))))
        return json({error:"proof required",
          message:"Open your profile page on this phone first so we know this number is yours, then tap I have paid again."},403);
      const ad=await env.DB.prepare(
        "SELECT id,paid,payment_method FROM sponsored_ads WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(phone).first();
      if(!ad)return json({error:"Apply for Sponsored ⭐ first, then pay."},404);
      if(ad.paid) // already claimed/confirmed — never overwrite the method
        return json({ok:true,alreadyClaimed:true,message:"Payment already recorded ✅ TheBetCeo will check and put your ad at the top."});
      const upd=await env.DB.prepare(
        "UPDATE sponsored_ads SET paid=1,payment_method='opay-claim',claimed_at=datetime('now') WHERE id=? AND status='pending' AND paid=0")
        .bind(ad.id).run();
      if(!(upd.meta?.changes))
        return json({ok:true,alreadyClaimed:true,message:"Payment already recorded ✅ TheBetCeo will check and put your ad at the top."});
      return json({ok:true,message:"Payment claim received ✅ Send your proof on WhatsApp — TheBetCeo will check and put your ad at the top."});
    }
    const ss=await getSettings(env.DB);if(ss.maintenance||!ss.sponsoredOpen)return json({error:"Sponsored ads are paused right now ⏸️"},403);
    // Apply (multipart): verified (Premium) members only — server enforced.
    if(await rateLimited(env,request,"sponsored-apply",5,3600))
      return json({error:"Too many applications from this connection. Try again later."},429);
    let form;try{form=await request.formData();}catch{return json({error:"fill the Sponsored form"},400);}
    const phone=normalizePhone(form.get("phone"));
    if(!phone)return json({error:"Enter your WhatsApp number first."},400);
    const contact=await env.DB.prepare("SELECT name FROM contacts WHERE phone=?").bind(phone).first();
    if(!contact)return json({error:"not registered",
      message:"Save your contact on this page first — only verified members on TheBetCeo 📲 can buy Sponsored ⭐."},403);
    if(!(await isPremium(env.DB,phone)))return json({error:"verified only",verified:false,
      message:"Only verified members can post Sponsored ads ⭐ Get verified first (Premium ₦1,000 once, or earn it free by task), then come back and apply."},403);
    // Issue 110: a downloadable number alone proves nothing — the
    // applicant must hold that number's proof/claim/photo token.
    const formCreds={proofCode:form.get("proofCode")||form.get("proof")||"",
      claim:form.get("claim")||"",photoToken:form.get("photoToken")||""};
    if(!(await hasOwnershipProof(env.DB,phone,credsFrom(request,formCreds))))
      return json({error:"proof required",verified:true,
        message:"Open your profile page on this phone first so we know this number is yours, then apply again."},403);
    const business=clean(form.get("business"),60);
    const adText=clean(form.get("text"),180);
    if(business.length<2)return json({error:"Write your business name."},400);
    if(adText.length<5)return json({error:"Write a short ad text — what you sell / offer."},400);
    await sweepExpired(env);
    const settings=await sponsoredSettings(env.DB);
    if(!settings.sectionVisible)
      return json({error:"Sponsored ads are paused right now ⏸️"},403);
    const liveRows=(await env.DB.prepare(
      "SELECT ends_at FROM sponsored_ads WHERE status='live' ORDER BY ends_at ASC").all()).results||[];
    const pendingCount=(await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='pending'").first())?.n||0;
    // Issue 111: live + pending together are capped at maxSlots, so nobody
    // pays for a slot that is already spoken for by the queue ahead.
    if(liveRows.length+pendingCount>=settings.maxSlots){
      const full=liveRows.length>=settings.maxSlots;
      return json({error:full
        ?"All Sponsored slots are taken for a week ⛔ The posts leave automatically and payment will be available again when the countdown finishes."
        :"All Sponsored slots are spoken for right now ⛔ Applications ahead of you are waiting for approval — please check back when a slot opens, do not pay yet.",
        full:true,queueFull:!full,
        nextSlotAt:full?(liveRows[liveRows.length-settings.maxSlots]?.ends_at||null):null},409);
    }
    const live=await env.DB.prepare("SELECT id,ends_at FROM sponsored_ads WHERE phone=? AND status='live'").bind(phone).first();
    if(live)return json({error:"Your ad is already live at the top ⭐ until "+String(live.ends_at).slice(0,10)+"."},409);
    const pending=await env.DB.prepare("SELECT id FROM sponsored_ads WHERE phone=? AND status='pending'").bind(phone).first();
    if(pending)return json({error:"Your Sponsored application is already waiting ⏳ Pay and send proof — TheBetCeo will check it."},409);
    const file=form.get("picture");
    if(!file||typeof file==="string"||!file.size)return json({error:"Add a picture for your ad."},400);
    if(file.size>MAX_AD_IMAGE)return json({error:"Picture too big. Try a smaller photo."},413);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const mime=magic(bytes);
    if(!mime)return json({error:"Only a real picture (JPG, PNG or WebP)."},415);
    let ins;
    try{
      // Issue 109: bind a real ArrayBuffer slice so D1 stores BLOB bytes.
      ins=await env.DB.prepare(
        "INSERT INTO sponsored_ads (phone,business,ad_text,image_mime,image_data,price_ngn,days) VALUES (?,?,?,?,?,?,?)")
        .bind(phone,business,adText,mime,
          bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),
          settings.priceNgn,settings.days).run();
    }catch(e){
      // Issue 112: unique active-phone index caught a concurrent apply.
      if(/unique|constraint/i.test(String(e)))
        return json({error:"Your Sponsored application is already waiting ⏳ Pay and send proof — TheBetCeo will check it."},409);
      throw e;
    }
    await notifyOwner(env,{key:`ad-apply:${ins.meta?.last_row_id}`,
      body:`New Sponsored ⭐ application ⏳\n“${business}” wants the top — check payment and approve in Admin.`,url:"/owner"});
    return json({ok:true,id:ins.meta?.last_row_id,status:"pending",
      priceNgn:settings.priceNgn,days:settings.days,
      message:`Application received ✅ Pay ₦${settings.priceNgn.toLocaleString("en-NG")} (OPay below or Paystack), send proof on WhatsApp — TheBetCeo approves and your ad goes to the very top for ${settings.days===7?"a week":settings.days+" days"}.`},201);
  }catch(e){return json({error:"server error"},500);}
}
