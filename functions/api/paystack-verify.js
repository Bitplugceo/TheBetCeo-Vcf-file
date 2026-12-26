// /api/paystack-verify — fallback if webhook was missed. POST {reference,claimToken?}
// Verifies with Paystack directly and fulfils idempotently.
// Audit fixes: purpose must match (a Sponsored payment never activates
// Premium, Issue 81); amount must meet the CURRENT settings price /
// recorded initialized amount, not a hard-coded ₦1,000 (Issue 81); a
// bare reference returns status only — phone + reusable proof code are
// given only to the checkout claim-token holder (Issue 82).
import {normalizePhone,ensureTables,isPremium} from "./contacts.js";
import {ensureProofCode} from "./admin.js";
import {activatePremiumAndNotify,VERIFIED_MESSAGE} from "./verified.js";
import {recordRevenue} from "./revenue.js";
import {getSettings} from "./settings.js";
import {ensureSponsoredTables} from "./sponsored.js";
import {ensurePaystackInits} from "./paystack-init.js";
import {rateLimited,sha256} from "./security.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export async function onRequest({request,env}){
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  if(!env.PAYSTACK_SECRET_KEY||!env.DB)return json({error:"paystack not configured yet"},503);
  let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
  const ref=String(body.reference||"").trim();
  if(!/^[A-Za-z0-9._-]{4,100}$/.test(ref))return json({error:"bad reference"},400);
  if(await rateLimited(env,request,"paystack-verify",20,3600))
    return json({error:"too many checks, try again later"},429);
  let r,j;
  try{
    r=await fetch("https://api.paystack.co/transaction/verify/"+encodeURIComponent(ref),
      {headers:{authorization:"Bearer "+env.PAYSTACK_SECRET_KEY}});
    j=await r.json().catch(()=>({}));
  }catch(e){return json({error:"could not verify payment yet"},502);}
  const d=j.data||{};
  if(!r.ok||d.status!=="success")return json({error:"payment not successful yet",status:d.status||"unknown"},402);
  if(d.currency!=="NGN")return json({error:"wrong currency"},402);
  const phone=normalizePhone(d.metadata?.phone||d.customer?.phone||"");
  if(!phone)return json({error:"no phone on payment, message the owner"},422);
  await ensureTables(env.DB);await ensurePaystackInits(env.DB);
  const init=await env.DB.prepare("SELECT * FROM paystack_inits WHERE reference=?").bind(ref).first();
  const purpose=d.metadata?.purpose;
  const sponsored=purpose==="sponsored"||init?.purpose==="sponsored";
  // Recorded transaction wins over metadata when both exist.
  if(init&&init.phone!==phone)return json({error:"payment phone mismatch, message the owner"},422);
  if(sponsored){
    // Route to Sponsored only: mark the ad paid, never Premium.
    await ensureSponsoredTables(env.DB);
    const adId=init?.ad_id||+d.metadata?.adId||0;
    const ad=adId?await env.DB.prepare("SELECT id,price_ngn FROM sponsored_ads WHERE id=? AND phone=? AND status='pending'").bind(adId,phone).first()
      :await env.DB.prepare("SELECT id,price_ngn FROM sponsored_ads WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(phone).first();
    if(!ad)return json({ok:true,sponsored:true,paid:false,premium:false,message:"Payment received — TheBetCeo will check your Sponsored ad."});
    const dueKobo=init?.amount_kobo||(ad.price_ngn||2000)*100;
    if((d.amount||0)<dueKobo)return json({error:"amount below Sponsored price"},402);
    await env.DB.prepare("UPDATE sponsored_ads SET paid=1,payment_method='paystack' WHERE id=?").bind(ad.id).run();
    await recordRevenue(env.DB,{ref:`paystack:${ref}`,kind:"sponsored",method:"paystack",phone,adId:ad.id,amountNgn:Math.round((d.amount||0)/100)});
    return json({ok:true,sponsored:true,paid:true,premium:false,
      message:"Sponsored ⭐ payment received ✅ TheBetCeo will check your ad."});
  }
  if(purpose&&purpose!=="TheBetCeo Premium one-time"&&purpose!=="premium"&&init?.purpose!=="premium") // purpose-less = legacy premium checkout; sponsored always carries purpose
    return json({error:"unknown payment purpose, message the owner"},422);
  const priceKobo=init?.amount_kobo||(await getSettings(env.DB)).premiumPriceNgn*100;
  if((d.amount||0)<priceKobo)return json({error:"amount below Premium price"},402);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS paystack_payments (reference TEXT PRIMARY KEY, phone TEXT NOT NULL, amount INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await env.DB.prepare("INSERT INTO paystack_payments (reference,phone,amount) VALUES (?,?,?)").bind(ref,phone,d.amount).run();}catch(e){}
  await recordRevenue(env.DB,{ref:`paystack:${ref}`,kind:"premium",method:"paystack",phone,amountNgn:Math.round((d.amount||0)/100)});
  const note=await activatePremiumAndNotify(env,phone,"paystack");
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await env.DB.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  const code=await ensureProofCode(env.DB,phone);
  // Phone + proof code only for the claim holder. The token is a
  // 24-byte secret held by the paying browser, so re-presenting it on
  // a retry is safe (a lost response must not lose the code).
  let claimed=false;
  if(body.claimToken&&init?.claim_hash&&await sha256(String(body.claimToken))===init.claim_hash){
    claimed=true;
    await env.DB.prepare("UPDATE paystack_inits SET claimed=1 WHERE reference=?").bind(ref).run().catch(()=>{});
  }
  if(claimed)return json({ok:true,premium:true,phone,code,...note});
  return json({ok:true,premium:true,verified:true,message:VERIFIED_MESSAGE});
}
