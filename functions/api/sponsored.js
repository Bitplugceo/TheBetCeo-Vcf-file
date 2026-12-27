// /api/sponsored — Sponsored ⭐ ads at the very top of the page.
// Only VERIFIED (Premium) members already saved on the site can apply,
// and only with an ownership proof for their own number (issue 110):
// premium proof code, task claim token, or profile-photo token, sent as
// headers x-proof-code / x-task-claim / x-photo-token (or form/JSON
// fields proofCode / claim / photoToken). Default ₦2,000 for a week,
// top 5 only; Diana approves/rejects/extends/removes in admin and can
// hide the whole section (hidden = no ads, no examples, no pictures).
// Live ads auto-expire; advertiser + slot-free pushes on expiry.
import {formCapped,parseJsonCapped} from "./paystack-init.js";
import {hasAnyDeviceToken,deviceTokensFromCookie} from "./device-token.js";
import {normalizePhone,ensureTables,contactName,isPremium} from "./contacts.js";
import {rateLimited,sha256} from "./security.js";
import {notifySlotFree,notifyOwner,notifyPhone} from "./notify.js";
import {getSettings} from "./settings.js";
import {storedBytes,validateImageBytes} from "./profile-photo.js";
import {ensureOnce,cacheGet,cacheSet,cacheDelete,ensureCodes} from "./ensure-cache.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export const MAX_AD_IMAGE=600*1024;
const ensureSponsoredTablesCache=new WeakMap();
export function ensureSponsoredTables(db){
  return ensureOnce(ensureSponsoredTablesCache,db,ensureSponsoredTablesOnce);
}
async function ensureSponsoredTablesOnce(db){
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
  // Round-2 107: expired_notified tracks the pending expiry notice. Legacy
  // rows default to 1 (already dealt with); new expiries set 0 explicitly.
  try{await db.prepare("ALTER TABLE sponsored_ads ADD COLUMN expired_notified INTEGER NOT NULL DEFAULT 1").run();}catch(e){}
  // Issue 112: one pending/live application per phone, enforced by the DB
  // so concurrent applies cannot both insert. Additive; if legacy
  // duplicates already exist the index simply is not created yet.
  try{await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_sponsored_active_phone
    ON sponsored_ads(phone) WHERE status IN ('pending','live')`).run();}catch(e){}
  // D1 rows_read emergency: sweep/list/mine run on every 60s poll.
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_sponsored_status_ends ON sponsored_ads(status,ends_at)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_sponsored_status_notified ON sponsored_ads(status,expired_notified)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_sponsored_phone_id ON sponsored_ads(phone,id)").run();
}
const clampInt=(v,lo,hi,fallback)=>{
  const n=Math.round(+v);
  return Number.isFinite(n)?Math.min(hi,Math.max(lo,n)):fallback;
};
const sponsoredSettingsCache=new WeakMap();
export function invalidateSponsoredSettings(db){cacheDelete(sponsoredSettingsCache,db);}
export async function sponsoredSettings(db){
  const hit=cacheGet(sponsoredSettingsCache,db);
  if(hit&&Date.now()-hit.at<120000)return {...hit.value};
  try{await ensureSponsoredTables(db);}catch(e){console.error("sponsoredSettings ensure failed (continuing)",e);}
  const r=await db.prepare("SELECT price_ngn,days,max_slots,show_example,section_hidden FROM sponsored_settings WHERE id=1").first();
  const sectionVisible=r?.section_hidden!==1;
  // Issue 117: settings are clamped on read — top 5 ceiling, sane price/days
  // — so a bad stored value can never flood or permanently close the top.
  const value={priceNgn:clampInt(r?.price_ngn,100,1000000,2000),
    days:clampInt(r?.days,1,365,7),
    maxSlots:clampInt(r?.max_slots,1,5,5),
    // Issue 116: show_example is genuinely wired (and hiding the section
    // always hides examples too).
    showExample:sectionVisible&&r?.show_example!==0,
    sectionVisible,previewFull:false,previewEndsAt:null};
  cacheSet(sponsoredSettingsCache,db,{at:Date.now(),value});
  return {...value};
}
// Ownership proof for a phone number (issues 110/113). Any one of:
// premium proof code, earn-by-task claim token, profile-photo token.
export async function hasOwnershipProof(db,phone,creds={}){
  // The phone's own key (header, form or cookie) is the first proof.
  if(await hasAnyDeviceToken(db,phone,creds.deviceTokens||[creds.deviceToken]))return true;
  // Older proofs count only for the Premium the member has NOW. A free
  // member may still use the picture proof where freeOk is set (own push).
  const prem=await db.prepare("SELECT activated_at FROM premium WHERE phone=?").bind(phone).first().catch(()=>null);
  const since=prem?.activated_at||null;
  // Round-2 104: proof codes are issued uppercase — trim+uppercase like
  // security.hasPhoneProof, so the same code works on every endpoint.
  const proof=String(creds.proofCode||creds.proof||creds.code||"").trim().toUpperCase();
  const claim=String(creds.claim||creds.taskClaim||"").trim();
  const photoToken=String(creds.photoToken||"").trim();
  if(proof){try{
    // Round-2 103: revoked codes (deactivate/remove) prove nothing.
    await ensureCodes(db);
    if(await db.prepare("SELECT code FROM premium_codes WHERE used_by=? AND code=? AND COALESCE(revoked,0)=0").bind(phone,proof).first())return true;
  }catch(e){}}
  if(claim){try{
    // Round-2 102: ONLY an approved task submission's claim is proof. A
    // pending/rejected claim is minted for any typed number before Diana
    // reviews anything and must not squat a photo, tag a device for
    // private pushes, or post a verified review as the victim.
    const s=await db.prepare(
      "SELECT claim_hash FROM task_submissions WHERE phone=? AND status='approved' AND claim_hash=? AND ? IS NOT NULL AND (decided_at IS NULL OR decided_at>=datetime(?,'-1 day')) LIMIT 1")
      .bind(phone,await sha256(claim),since,since).first();
    if(s)return true;
  }catch(e){}}
  if(photoToken){try{
    const p=(since||creds.freeOk)?await db.prepare("SELECT token_hash FROM profile_photos WHERE phone=? AND (? IS NULL OR updated_at>=datetime(?,'-1 day'))").bind(phone,since,since).first():null;
    if(p?.token_hash&&await sha256(photoToken)===p.token_hash)return true;
  }catch(e){}}
  return false;
}
export const credsFrom=(request,src={})=>({
  deviceTokens:[request.headers.get("x-device-token"),src.deviceToken,...deviceTokensFromCookie(request)],
  proofCode:request.headers.get("x-proof-code")||src.proofCode||src.proof||src.code||"",
  claim:request.headers.get("x-task-claim")||src.claim||src.taskClaim||"",
  photoToken:request.headers.get("x-photo-token")||src.photoToken||"",
});
// Auto-expire: live ads past ends_at leave the top section by themselves,
// and the advertiser gets one push. Called on every public/admin read.
// Issue 115: ALL expiries are swept first, then ONE slot-free broadcast
// with the final slotsLeft — never one push per ad.
export async function sweepExpired(env){
  // Live ads are capped at top-5, so this sweep reads only a handful
  // of indexed rows; client poll is 5min visible-only (D1 survival).
  try{await ensureSponsoredTables(env.DB);}catch(e){console.error("sweep ensure failed (continuing)",e);}
  const nowMs=Date.now();
  const parseEnds=v=>{
    if(!v)return null;
    const t=new Date(String(v).includes("T")?String(v):String(v).replace(" ","T")+"Z").getTime();
    return Number.isFinite(t)?t:null;
  };
  // Round-2 136: a live ad with a null/invalid ends_at is expired too —
  // it must never occupy a locked top-5 slot forever. Round-2 107: expiry
  // is claimed into expired_notified=0 FIRST; the notice is sent after,
  // and only then marked notified, so a dead worker is retried by the
  // next sweep instead of losing the advertiser + slot-free pushes.
  // An application that stays unpaid for 48 hours leaves the queue.
  const {results:stale}=await env.DB.prepare(
    "UPDATE sponsored_ads SET status='rejected',decided_at=datetime('now'),image_data=NULL WHERE status='pending' AND COALESCE(paid,0)=0 AND created_at<datetime('now','-48 hours') RETURNING id,phone,business").all();
  for(const ad of stale||[])
    await notifyPhone(env,{key:`ad-unpaid:${ad.id}`,phone:ad.phone,url:"/#sponsored",
      body:`Sponsored ⭐ application closed\nNo payment came for “${ad.business}” within 48 hours. Apply again any time.`}).catch(()=>{});
  const {results:live}=await env.DB.prepare(
    "SELECT id,phone,business,ends_at FROM sponsored_ads WHERE status='live'").all();
  let newlyExpired=0;
  for(const ad of live||[]){
    const endsMs=parseEnds(ad.ends_at);
    if(endsMs!==null&&endsMs>nowMs)continue;
    const r=await env.DB.prepare(
      "UPDATE sponsored_ads SET status='expired',expired_notified=0,image_data=NULL WHERE id=? AND status='live'").bind(ad.id).run();
    if(r.meta?.changes)newlyExpired++;
  }
  const {results:pending}=await env.DB.prepare(
    "SELECT id,phone,business,ends_at FROM sponsored_ads WHERE status='expired' AND COALESCE(expired_notified,0)=0 ORDER BY id ASC").all();
  if(!pending?.length)return newlyExpired;
  const cfg=await sponsoredSettings(env.DB);
  const ss=await getSettings(env.DB).catch(()=>({maintenance:true,sponsoredOpen:false})); // fail closed
  // Slot-free is a public invitation to apply: it waits while the section
  // is hidden, Sponsored is closed, or the site is in maintenance (the
  // rows stay unnotified, so unhiding/reopening announces the free slot).
  // The advertiser's own expiry notice always goes out.
  const canAnnounceSlot=cfg.sectionVisible&&!ss.maintenance&&ss.sponsoredOpen!==false;
  let slotAnnounced=false,slotError=false;
  if(canAnnounceSlot){
    const left=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first();
    const slotsLeft=cfg.maxSlots-(left?.n||0);
    if(slotsLeft>0){
      const r=await notifySlotFree(env,{
        key:`slot-free:expired:${pending.map(a=>a.id).sort((a,b)=>a-b).join("-")}`,
        slotsLeft,maxSlots:cfg.maxSlots});
      // A failed broadcast is owned by notify_events retry (its key
      // dedupes); only a hard claim error keeps the rows pending here.
      if(r?.error&&!r?.deduped)slotError=true;else slotAnnounced=true;
    }else slotAnnounced=true; // no slot actually free; a later expiry re-announces
  }
  for(const ad of pending){
    // Deduped + retried by notify_events under this key (24/7 machinery),
    // so re-sweeps after a crash never double-notify the advertiser.
    const r=await notifyPhone(env,{key:`ad-expired:${ad.id}:${ad.ends_at||"no-end-date"}`,
      phone:ad.phone,url:"/#sponsored",
      body:`Sponsored ⭐ finished\nYour ad “${ad.business}” has ended and left the top of the page. Apply again to come back.`});
    if(r?.error&&!r?.deduped)continue; // claim itself failed: retry next sweep
    if(!canAnnounceSlot||slotError)continue; // slot-free still owed
    await env.DB.prepare(
      "UPDATE sponsored_ads SET expired_notified=1 WHERE id=? AND status='expired'").bind(ad.id).run();
  }
  return newlyExpired;
}
// Round-2 109: full structure/dimension/terminator validation, shared
// with profile photos — header-only/truncated files are rejected.
const magic=validateImageBytes;
const etagMatches=(header,etag)=>{
  if(!header)return false;
  return header.split(",").some(part=>{
    const t=part.trim().replace(/^W\//,"");
    return t==="*"||t===etag;
  });
};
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
        if(await rateLimited(env,request,"ad-picture",3000,3600))
          return json({error:"too many requests, try again later"},429);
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
        // Round-2 108: never publicly cacheable — hiding/removing/expiring
        // must stop the picture at once. Revalidation is cheap via ETag,
        // and the live+visible check above runs BEFORE any 304.
        let h=2166136261;for(let i=0;i<bytes.length;i++){h^=bytes[i];h=Math.imul(h,16777619);}
        const etag='"ad-'+(+imageId||0)+'-'+bytes.length+'-'+(h>>>0).toString(16)+'"';
        const headers={"content-type":mime,"cache-control":"public, max-age=0, must-revalidate",
          "x-content-type-options":"nosniff",etag};
        if(etagMatches(request.headers.get("if-none-match"),etag))
          return new Response(null,{status:304,headers});
        return new Response(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),{headers});
      }
      await sweepExpired(env);
      // All live ads (for exact full/nextSlotAt), display capped at maxSlots.
      const {results:liveRows}=await env.DB.prepare(
        `SELECT a.id,a.phone,a.business,a.ad_text,a.ends_at,c.name,c.city,
           EXISTS(SELECT 1 FROM premium p WHERE p.phone=a.phone) AS is_premium,
           (a.image_data IS NOT NULL) AS has_image
         FROM sponsored_ads a LEFT JOIN contacts c ON c.phone=a.phone
         WHERE a.status='live' AND EXISTS(SELECT 1 FROM premium p2 WHERE p2.phone=a.phone) ORDER BY a.starts_at ASC, a.id ASC`).all();
      const liveCount=liveRows.length;
      const full=liveCount>=settings.maxSlots;
      // Issue 114: a slot opens only after (live-max+1) expiries.
      const endsAsc=liveRows.map(a=>a.ends_at)
        .filter(v=>v&&Number.isFinite(new Date(String(v).replace(" ","T")+"Z").getTime())).sort();
      const nextSlotAt=full?(endsAsc[liveCount-settings.maxSlots]||null):null;
      // Issue 108: hidden section returns NO ads (mine status only).
      const ads=!settings.sectionVisible?[]:liveRows.slice(0,settings.maxSlots).map(a=>({id:a.id,business:a.business,text:a.ad_text,
        name:contactName(a.name||a.business,a.phone,!!a.is_premium),
        city:a.city||null,endsAt:a.ends_at,hasImage:!!a.has_image,
        whatsapp:"https://wa.me/"+a.phone.replace("+","")+
          "?text="+encodeURIComponent("Hello, I saw your Sponsored ⭐ ad on TheBetCeo 📲 — "+a.business)}));
      let mine=null;
      const phone=normalizePhone(url.searchParams.get("phone")||"");
      // Round-2 105: "mine" (status/paid/price/queue) is private — only
      // the number's owner, proven by header credential, can read it.
      // Knowing a number from the contact file returns mine:null.
      if(phone&&await hasOwnershipProof(env.DB,phone,credsFrom(request))){
        const row=await env.DB.prepare(
          "SELECT id,status,paid,payment_method,business,price_ngn,days,ends_at,created_at FROM sponsored_ads WHERE phone=? ORDER BY id DESC LIMIT 1")
          .bind(phone).first();
        if(row){
          mine={id:row.id,status:row.status,paid:!!row.paid,claimed:row.payment_method==="opay-claim",business:row.business,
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
      // LOCKED (owner 2026-12-27): an example is not an ad. Its button says
      // "No ads yet"; a real ad's button opens the advertiser's own WhatsApp.
      const examples=settings.showExample&&ads.length===0?[
        {example:true,business:"TheBetCeo 📲",emoji:"📲",color:"linear-gradient(135deg,#06231f,#0a7a5c)",
         text:"This is how your business will look at the very top ⭐ Everybody who opens this page sees you first.",
         name:"TheBetCeo ✅",city:"Nigeria",
         image:"/api/icon?size=full",whatsapp:null},
        {example:true,business:"Ada Fashion Store 👗",emoji:"👗",color:"linear-gradient(135deg,#4a1042,#c2185b)",
         text:"Quality clothes, shoes and bags at sweet prices 👗 Nationwide delivery — chat me to order yours today!",
         name:"Ada Fashion ✅",city:"Lagos",whatsapp:null},
        {example:true,business:"Tunde Phones 📱",emoji:"📱",color:"linear-gradient(135deg,#0d2137,#1565c0)",
         text:"Phones, accessories and repairs 📱 Best prices, warranty on every phone — chat me now!",
         name:"Tunde Phones ✅",city:"Abuja",whatsapp:null},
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
      const got=await parseJsonCapped(request,65536);if(got.error)return json({error:got.error},got.status);const body=got.body;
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
      try{await notifyOwner(env,{key:`ad-paid:${ad.id}`,
        body:"Sponsored ⭐ payment claimed ⏳\nCheck the proof and approve the ad in Admin.",url:"/owner"});}catch(e){}
      return json({ok:true,message:"Payment claim received ✅ Send your proof on WhatsApp — TheBetCeo will check and put your ad at the top."});
    }
    const ss=await getSettings(env.DB);if(ss.maintenance||!ss.sponsoredOpen)return json({error:"Sponsored ads are paused right now ⏸️"},403);
    // Apply (multipart): verified (Premium) members only — server enforced.
    if(await rateLimited(env,request,"sponsored-apply",5,3600))
      return json({error:"Too many applications from this connection. Try again later."},429);
    const got=await formCapped(request,MAX_AD_IMAGE+256*1024);
    if(got.tooLarge)return json({error:"Picture too big. Try a smaller photo."},413);
    const form=got.form;if(!form)return json({error:"fill the Sponsored form"},400);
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
      claim:form.get("claim")||"",photoToken:form.get("photoToken")||"",deviceToken:form.get("deviceToken")||""};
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
    if(pending)return json({error:"Your Sponsored application is already waiting ⏳ Pay, then tap I have paid — TheBetCeo will check it."},409);
    const file=form.get("picture");
    if(!file||typeof file==="string"||!file.size)return json({error:"Add a picture for your ad."},400);
    if(file.size>MAX_AD_IMAGE)return json({error:"Picture too big. Try a smaller photo."},413);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const mime=magic(bytes);
    if(!mime)return json({error:"Only a real picture (JPG, PNG or WebP)."},415);
    let ins;
    try{
      // Issue 109: bind a real ArrayBuffer slice so D1 stores BLOB bytes.
      // Round-2 106: the top-5 queue cap is enforced IN the insert, so two
      // different phones racing for the last place cannot both land —
      // 0 changes means the queue filled between the check and here.
      ins=await env.DB.prepare(
        `INSERT INTO sponsored_ads (phone,business,ad_text,image_mime,image_data,price_ngn,days)
         SELECT ?,?,?,?,?,?,?
         WHERE (SELECT COUNT(*) FROM sponsored_ads WHERE status IN ('live','pending')) < ?`)
        .bind(phone,business,adText,mime,
          bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),
          settings.priceNgn,settings.days,settings.maxSlots).run();
      if(!(ins.meta?.changes)){
        const liveNow=(await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first())?.n||0;
        const fullNow=liveNow>=settings.maxSlots;
        return json({error:fullNow
          ?"All Sponsored slots are taken for a week ⛔ The posts leave automatically and payment will be available again when the countdown finishes."
          :"All Sponsored slots are spoken for right now ⛔ Applications ahead of you are waiting for approval — please check back when a slot opens, do not pay yet.",
          full:true,queueFull:!fullNow,nextSlotAt:null},409);
      }
    }catch(e){
      // Issue 112: unique active-phone index caught a concurrent apply.
      if(/unique|constraint/i.test(String(e)))
        return json({error:"Your Sponsored application is already waiting ⏳ Pay, then tap I have paid — TheBetCeo will check it."},409);
      throw e;
    }
    await notifyOwner(env,{key:`ad-apply:${ins.meta?.last_row_id}`,
      body:`New Sponsored ⭐ application ⏳\n“${business}” wants the top — check payment and approve in Admin.`,url:"/owner"});
    return json({ok:true,id:ins.meta?.last_row_id,status:"pending",
      priceNgn:settings.priceNgn,days:settings.days,
      message:`Application received ✅ Pay ₦${settings.priceNgn.toLocaleString("en-NG")} (OPay below or Paystack), tap I have paid — TheBetCeo approves and your ad goes to the very top for ${settings.days===7?"a week":settings.days+" days"}.`},201);
  }catch(e){return json({error:"server error"},500);}
}
