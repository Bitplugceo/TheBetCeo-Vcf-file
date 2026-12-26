// /api/sponsored — Sponsored ⭐ ads at the very top of the page.
// Only VERIFIED (Premium) members already saved on the site can apply
// picture). Default ₦2,000 for a week, configurable in admin (price/days/
// max slots). Pay by OPay transfer (proof on WhatsApp) or Paystack when
// live keys are set; TheBetCeo approves/rejects/extends/removes in admin.
// Live ads auto-expire; owner is push-notified on approve/reject/expire.
import {normalizePhone,ensureTables,contactName,isPremium} from "./contacts.js";
import {rateLimited} from "./security.js";
import {notifyUserEvent} from "./verified.js";
import {notifySlotFree,notifyOwner} from "./notify.js";
import {getSettings} from "./settings.js";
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
  // Preview mode (default ON): the 5 EXAMPLE ads count as 5/5 full —
  // Slots Full + countdown, apply/payment removed — so the full look
  // shows before any real ad. Admin toggles Preview/Live.
  try{await db.prepare("ALTER TABLE sponsored_settings ADD COLUMN preview_full INTEGER NOT NULL DEFAULT 1").run();}catch(e){}
  try{await db.prepare("ALTER TABLE sponsored_settings ADD COLUMN preview_ends_at TEXT").run();}catch(e){}
}
export async function sponsoredSettings(db){
  await ensureSponsoredTables(db);
  let r=await db.prepare("SELECT price_ngn,days,max_slots,show_example,preview_full,preview_ends_at FROM sponsored_settings WHERE id=1").first();
  let previewFull=r?.preview_full!==0,previewEndsAt=r?.preview_ends_at||null;
  const days=r?.days??7;
  if(previewFull&&!previewEndsAt){ // start the preview week countdown
    previewEndsAt=new Date(Date.now()+days*864e5).toISOString().slice(0,19).replace("T"," ");
    await db.prepare("UPDATE sponsored_settings SET preview_ends_at=? WHERE id=1").bind(previewEndsAt).run();
  }else if(previewFull&&previewEndsAt<=sqlNow()){ // preview week finished: go live, payment returns
    previewFull=false;previewEndsAt=null;
    await db.prepare("UPDATE sponsored_settings SET preview_full=0,preview_ends_at=NULL WHERE id=1").run();
  }
  const showExample=r?.show_example!==0;
  // Preview only with EXAMPLES visible (also normalizes old DB state).
  if(!showExample){previewFull=false;previewEndsAt=null;}
  return {priceNgn:r?.price_ngn??2000,days,maxSlots:r?.max_slots??5,showExample,
    previewFull,previewEndsAt};
}
const sqlNow=()=>new Date().toISOString().slice(0,19).replace("T"," ");
// Auto-expire: live ads past ends_at leave the top section by themselves,
// and the advertiser gets one push. Called on every public/admin read.
export async function sweepExpired(env){
  await ensureSponsoredTables(env.DB);
  const now=sqlNow();
  const {results}=await env.DB.prepare(
    "SELECT id,phone,business FROM sponsored_ads WHERE status='live' AND ends_at IS NOT NULL AND ends_at<=?").bind(now).all();
  for(const ad of results){
    const r=await env.DB.prepare(
      "UPDATE sponsored_ads SET status='expired',expired_notified=1 WHERE id=? AND status='live'").bind(ad.id).run();
    if(r.meta?.changes){
      await notifyUserEvent(env,ad.phone,
        `Sponsored ⭐ finished\nYour ad “${ad.business}” has ended and left the top of the page. Apply again to come back.`,"/#sponsored");
      const cfg=await sponsoredSettings(env.DB);
      const left=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first();
      await notifySlotFree(env,{key:`slot-free:expired:${ad.id}`,slotsLeft:cfg.maxSlots-(left?.n||0),maxSlots:cfg.maxSlots});
    }
  }
  return results.length;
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
      const imageId=url.searchParams.get("image");
      if(imageId){ // ad picture: public only while the ad is live at the top
        await sweepExpired(env);
        const row=await env.DB.prepare(
          "SELECT image_mime,image_data FROM sponsored_ads WHERE id=? AND status='live'").bind(+imageId||0).first();
        if(!row||!row.image_data)return json({error:"not found"},404);
        return new Response(row.image_data,{headers:{"content-type":row.image_mime||"image/jpeg",
          "cache-control":"public, max-age=300","x-content-type-options":"nosniff"}});
      }
      await sweepExpired(env);
      const settings=await sponsoredSettings(env.DB);
      const {results}=await env.DB.prepare(
        `SELECT a.id,a.phone,a.business,a.ad_text,a.ends_at,c.name,c.city,
           EXISTS(SELECT 1 FROM premium p WHERE p.phone=a.phone) AS is_premium,
           (a.image_data IS NOT NULL) AS has_image
         FROM sponsored_ads a LEFT JOIN contacts c ON c.phone=a.phone
         WHERE a.status='live' ORDER BY a.starts_at ASC, a.id ASC LIMIT ?`)
        .bind(settings.maxSlots).all();
      const ads=results.map(a=>({id:a.id,business:a.business,text:a.ad_text,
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
        if(row)mine={id:row.id,status:row.status,paid:!!row.paid,business:row.business,
          priceNgn:row.price_ngn,days:row.days,endsAt:row.ends_at,appliedAt:row.created_at};
      }
      // EXAMPLE ads: 5 varied examples show only while no real ad is live;
      // the first real ad replaces all of them. Admin can remove them.
      const exampleWa=biz=>"https://wa.me/2347069260719?text="+
        encodeURIComponent("Hello TheBetCeo, I want my business at the top like the EXAMPLE Sponsored ad ⭐ ("+biz+")");
      const examples=settings.showExample&&ads.length===0?[
        {example:true,business:"TheBetCeo 📲",emoji:"📲",color:"linear-gradient(135deg,#06231f,#0a7a5c)",
         text:"This is how your business will look at the very top ⭐ Everybody who opens this page sees you first.",
         name:"TheBetCeo ✅",city:"Nigeria",
         image:"/api/icon?size=full",whatsapp:exampleWa("TheBetCeo")},
        {example:true,business:"Ada Fashion Store",emoji:"👗",color:"linear-gradient(135deg,#7c2d12,#db2777)",
         text:"Quality clothes & shoes 👠 New arrivals every week — Lagos delivery, pay on delivery.",
         name:"Ada ✅",city:"Lagos",whatsapp:exampleWa("Ada Fashion Store")},
        {example:true,business:"Tunde Phones",emoji:"📱",color:"linear-gradient(135deg,#1e3a8a,#0891b2)",
         text:"UK-used iPhones & Samsung 📱 Tested, warranty included. Swap deals available.",
         name:"Tunde",city:"Abuja",whatsapp:exampleWa("Tunde Phones")},
        {example:true,business:"Glow by Bisi",emoji:"💄",color:"linear-gradient(135deg,#581c87,#c026d3)",
         text:"Hair, wigs & makeup 💄 Home service available. Book your slot today ✨",
         name:"Bisi ✅",city:"Ibadan",whatsapp:exampleWa("Glow by Bisi")},
        {example:true,business:"Mama Nkechi Kitchen",emoji:"🍲",color:"linear-gradient(135deg,#7f1d1d,#ea580c)",
         text:"Hot party jollof & small chops 🍲 Events and daily orders — taste the difference!",
         name:"Nkechi",city:"Port Harcourt",whatsapp:exampleWa("Mama Nkechi Kitchen")},
      ]:[];
      const ends=ads.map(a=>a.endsAt).filter(Boolean).sort();
      // Preview: examples count as full (5/5) until admin switches to Live.
      const preview=settings.previewFull&&examples.length>0;
      // Hide examples = whole Sponsored section gone, unless a real ad is
      // live. Preview only exists while examples are visible.
      const visible=ads.length>0||examples.length>0;
      return json({ads,example:examples[0]||null,examples,settings,preview,visible,
        slotsLeft:preview?0:Math.max(0,settings.maxSlots-ads.length),
        full:preview||ads.length>=settings.maxSlots,
        nextSlotAt:preview?settings.previewEndsAt:(ends[0]||null),mine});
    }
    if(request.method!=="POST")return json({error:"method not allowed"},405);
    const ct=request.headers.get("content-type")||"";
    if(ct.includes("application/json")){ // "I have paid" claim for OPay manual
      let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
      if(body.action!=="paid-claim")return json({error:"bad action"},400);
      if(await rateLimited(env,request,"sponsored-claim",10,3600))
        return json({error:"too many requests, try again later"},429);
      const phone=normalizePhone(body.phone);
      if(!phone)return json({error:"Enter your WhatsApp number first."},400);
      const ad=await env.DB.prepare(
        "SELECT id FROM sponsored_ads WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(phone).first();
      if(!ad)return json({error:"Apply for Sponsored ⭐ first, then pay."},404);
      if(!(await isPremium(env.DB,phone)))return json({error:"verified only",verified:false,
        message:"Only verified members can post Sponsored ads ⭐ Get verified first (Premium ₦1,000 once, or earn it free by task), then come back."},403);
      await env.DB.prepare("UPDATE sponsored_ads SET paid=1,payment_method='opay-claim' WHERE id=?").bind(ad.id).run();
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
    const business=clean(form.get("business"),60);
    const adText=clean(form.get("text"),180);
    if(business.length<2)return json({error:"Write your business name."},400);
    if(adText.length<5)return json({error:"Write a short ad text — what you sell / offer."},400);
    await sweepExpired(env);
    const fullSettings=await sponsoredSettings(env.DB);
    const liveCount=await env.DB.prepare("SELECT COUNT(*) AS n,MIN(ends_at) AS next_at FROM sponsored_ads WHERE status='live'").first();
    if(fullSettings.previewFull&&fullSettings.showExample&&(liveCount?.n||0)===0)
      return json({error:"Slots Full — Check back next week ⛔ The posts leave automatically and payment will be available again when the countdown finishes.",
        full:true,preview:true,nextSlotAt:fullSettings.previewEndsAt},409);
    if((liveCount?.n||0)>=fullSettings.maxSlots)
      return json({error:"All Sponsored slots are taken for a week ⛔ The posts leave automatically and payment will be available again when the countdown finishes.",
        full:true,nextSlotAt:liveCount?.next_at||null},409);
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
    const settings=await sponsoredSettings(env.DB);
    const ins=await env.DB.prepare(
      "INSERT INTO sponsored_ads (phone,business,ad_text,image_mime,image_data,price_ngn,days) VALUES (?,?,?,?,?,?,?)")
      .bind(phone,business,adText,mime,bytes,settings.priceNgn,settings.days).run();
    await notifyOwner(env,{key:`ad-apply:${ins.meta?.last_row_id}`,
      body:`New Sponsored ⭐ application ⏳\n“${business}” wants the top — check payment and approve in Admin.`,url:"/owner"});
    return json({ok:true,id:ins.meta?.last_row_id,status:"pending",
      priceNgn:settings.priceNgn,days:settings.days,
      message:`Application received ✅ Pay ₦${settings.priceNgn.toLocaleString("en-NG")} (OPay below or Paystack), send proof on WhatsApp — TheBetCeo approves and your ad goes to the very top for ${settings.days===7?"a week":settings.days+" days"}.`},201);
  }catch(e){return json({error:"server error"},500);}
}
