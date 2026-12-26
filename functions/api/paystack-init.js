// /api/paystack-init — start Premium checkout (settings price, default
// ₦1,000) or Sponsored checkout. POST {phone,purpose?}
// Needs Cloudflare Pages secret PAYSTACK_SECRET_KEY. Until Paystack approval +
// secret are set, returns 503 and the page falls back to OPay manual transfer.
// Audit fixes (Issue 92): fails closed when DB is unbound (no checkout
// that can never be fulfilled), per-IP rate limit, generated email only
// (arbitrary email/phone pairs rejected), Paystack fetch errors handled.
// The initialized transaction (reference, phone, purpose, amount, claim
// hash) is recorded so verify/webhook can check purpose+price against
// what was actually started, and only the claim holder gets the proof
// code back (Issues 81/82).
import {normalizePhone,ensureTables,isPremium} from "./contacts.js";
import {ensureSponsoredTables,sponsoredSettings} from "./sponsored.js";
import {getSettings} from "./settings.js";
import {rateLimited,writeGuard,sha256} from "./security.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export async function ensurePaystackInits(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS paystack_inits (reference TEXT PRIMARY KEY, phone TEXT NOT NULL, purpose TEXT NOT NULL, ad_id INTEGER, amount_kobo INTEGER NOT NULL, claim_hash TEXT, claimed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
}
export async function onRequest({request,env}){
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  if(!env.PAYSTACK_SECRET_KEY)return json({error:"paystack not configured yet",message:"Paystack automatic payment is coming soon. Use OPay transfer for now."},503);
  if(!env.DB)return json({error:"database not bound yet",message:"Payment is paused right now. Use OPay transfer for now."},503);
  let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
  const phone=normalizePhone(body.phone);
  if(!phone)return json({error:"Enter your WhatsApp number first"},400);
  if(await rateLimited(env,request,"paystack-init",10,3600))
    return json({error:"too many payment attempts, try again later"},429);
  const sponsored=body.purpose==="sponsored";
  const paused=await writeGuard(env,sponsored?"sponsored":"premium");
  if(paused)return json({error:paused},403);
  await ensureTables(env.DB);await ensurePaystackInits(env.DB);
  const ss=await getSettings(env.DB);
  let amountKobo=ss.premiumPriceNgn*100,adId=null;
  if(sponsored){await ensureSponsoredTables(env.DB);
    const ad=await env.DB.prepare("SELECT id,price_ngn FROM sponsored_ads WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(phone).first();
    if(!(await isPremium(env.DB,phone)))return json({error:"verified only",verified:false,message:"Only verified members can post Sponsored ads ⭐ Get verified first, then come back."},403);
    if(!ad)return json({error:"Apply for Sponsored ⭐ first, then pay."},404);
    adId=ad.id;amountKobo=(ad.price_ngn||(await sponsoredSettings(env.DB)).priceNgn)*100;
  }else if(await isPremium(env.DB,phone))return json({error:"Premium ⭐ is already active on this number — do not pay again.",premium:true},409);
  // Generated email only: the phone is the identity, never a supplied pair.
  const email=phone.replace("+","")+"@thebetceo-vcf-file.pages.dev";
  const origin=new URL(request.url).origin;
  let r,j;
  try{
    r=await fetch("https://api.paystack.co/transaction/initialize",{
      method:"POST",
      headers:{authorization:"Bearer "+env.PAYSTACK_SECRET_KEY,"content-type":"application/json"},
      body:JSON.stringify({email,amount:amountKobo,currency:"NGN",
        callback_url:origin+(sponsored?"/?sponsored=paid#sponsored":"/?premium=paid#premium"),
        metadata:{phone,purpose:sponsored?"sponsored":"TheBetCeo Premium one-time",adId}})});
    j=await r.json().catch(()=>({}));
  }catch(e){return json({error:"could not start payment, try OPay transfer"},502);}
  if(!r.ok||!j.data?.authorization_url||!j.data?.reference)
    return json({error:"could not start payment, try OPay transfer"},502);
  // Claim token: only the browser that started checkout can later
  // collect the phone + proof code from paystack-verify.
  const claimToken=[...crypto.getRandomValues(new Uint8Array(24))].map(x=>x.toString(16).padStart(2,"0")).join("");
  try{
    await env.DB.prepare("INSERT OR REPLACE INTO paystack_inits (reference,phone,purpose,ad_id,amount_kobo,claim_hash) VALUES (?,?,?,?,?,?)")
      .bind(String(j.data.reference),phone,sponsored?"sponsored":"premium",adId,amountKobo,await sha256(claimToken)).run();
  }catch(e){return json({error:"could not start payment, try OPay transfer"},502);}
  return json({ok:true,authorization_url:j.data.authorization_url,reference:j.data.reference,claimToken});
}
