// /api/paystack-init — start ₦1,000 Premium checkout. POST {phone,email?}
// Needs Cloudflare Pages secret PAYSTACK_SECRET_KEY. Until Paystack approval +
// secret are set, returns 503 and the page falls back to OPay manual transfer.
import {normalizePhone,ensureTables,isPremium} from "./contacts.js";
import {ensureSponsoredTables,sponsoredSettings} from "./sponsored.js";
import {getSettings} from "./settings.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export async function onRequest({request,env}){
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  if(!env.PAYSTACK_SECRET_KEY)return json({error:"paystack not configured yet",message:"Paystack automatic payment is coming soon. Use OPay transfer for now."},503);
  let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
  const phone=normalizePhone(body.phone);
  if(!phone)return json({error:"Enter your WhatsApp number first"},400);
  const sponsored=body.purpose==="sponsored";
  let amountKobo=100000,adId=null;
  if(env.DB){await ensureTables(env.DB);const ss=await getSettings(env.DB);amountKobo=ss.premiumPriceNgn*100;
    if(ss.maintenance||(!sponsored&&!ss.premiumSalesOpen)||(sponsored&&!ss.sponsoredOpen))return json({error:"Payments are paused right now ⏸️"},403);
    if(sponsored){await ensureSponsoredTables(env.DB);
      const ad=await env.DB.prepare("SELECT id,price_ngn FROM sponsored_ads WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(phone).first();
      if(!(await isPremium(env.DB,phone)))return json({error:"verified only",verified:false,message:"Only verified members can post Sponsored ads ⭐ Get verified first, then come back."},403);
      if(!ad)return json({error:"Apply for Sponsored ⭐ first, then pay."},404);
      adId=ad.id;amountKobo=(ad.price_ngn||(await sponsoredSettings(env.DB)).priceNgn)*100;
    }else if(await isPremium(env.DB,phone))return json({error:"Premium ⭐ is already active on this number — do not pay again.",premium:true},409);}
  const email=/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email||"")?body.email:phone.replace("+","")+"@thebetceo-vcf-file.pages.dev";
  const origin=new URL(request.url).origin;
  const r=await fetch("https://api.paystack.co/transaction/initialize",{
    method:"POST",
    headers:{authorization:"Bearer "+env.PAYSTACK_SECRET_KEY,"content-type":"application/json"},
    body:JSON.stringify({email,amount:amountKobo,currency:"NGN",
      callback_url:origin+(sponsored?"/?sponsored=paid#sponsored":"/?premium=paid#premium"),
      metadata:{phone,purpose:sponsored?"sponsored":"TheBetCeo Premium one-time",adId}})});
  const j=await r.json().catch(()=>({}));
  if(!r.ok||!j.data?.authorization_url)return json({error:"could not start payment, try OPay transfer"},502);
  return json({ok:true,authorization_url:j.data.authorization_url,reference:j.data.reference});
}
