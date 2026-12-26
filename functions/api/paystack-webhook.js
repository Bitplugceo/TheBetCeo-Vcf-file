// /api/paystack-webhook — automatic Premium after Paystack payment.
// Set in Paystack dashboard (Developers → API Keys & Webhooks):
//   Webhook URL: https://thebetceo-vcf-file.pages.dev/api/paystack-webhook
// Cloudflare Pages secret needed: PAYSTACK_SECRET_KEY (live secret key, never in code/chat).
// Verifies x-paystack-signature = HMAC-SHA512(raw body, secret key), then on
// charge.success >= ₦1,000 activates Premium for metadata.phone. Idempotent by reference.
import {normalizePhone,ensureTables} from "./contacts.js";
import {ensureProofCode} from "./admin.js";
import {activatePremiumAndNotify,notifyUserEvent} from "./verified.js";
import {ensureSponsoredTables} from "./sponsored.js";
import {getSettings} from "./settings.js";
import {recordRevenue} from "./revenue.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export async function onRequest({request,env}){
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  if(!env.PAYSTACK_SECRET_KEY)return json({error:"paystack not configured yet"},503);
  if(!env.DB)return json({error:"database not bound yet"},503);
  const raw=await request.text();
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(env.PAYSTACK_SECRET_KEY),
    {name:"HMAC",hash:"SHA-512"},false,["sign"]);
  const sig=[...new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(raw)))]
    .map(b=>b.toString(16).padStart(2,"0")).join("");
  if(sig!==(request.headers.get("x-paystack-signature")||"").toLowerCase())
    return json({error:"bad signature"},401);
  let evt;try{evt=JSON.parse(raw);}catch{return json({error:"bad json"},400);}
  if(evt.event!=="charge.success")return json({ok:true,ignored:evt.event||""});
  const d=evt.data||{};
  const phone=normalizePhone(d.metadata?.phone||d.customer?.phone||"");
  if(!phone)return json({ok:true,ignored:"no phone in metadata"});
  if(d.status&&d.status!=="success")return json({ok:true,ignored:"not successful"});
  if(d.currency&&d.currency!=="NGN")return json({ok:true,ignored:"wrong currency"});
  const sponsored=d.metadata?.purpose==="sponsored";
  const premiumPrice=env.DB?(await getSettings(env.DB)).premiumPriceNgn:1000;
  if(!sponsored&&(d.amount||0)<premiumPrice*100)return json({ok:true,ignored:"amount below Premium price"});
  if(!d.reference)return json({ok:true,ignored:"no reference"});
  await ensureTables(env.DB);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS paystack_payments (reference TEXT PRIMARY KEY, phone TEXT NOT NULL, amount INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  const ref=String(d.reference);
  const seen=await env.DB.prepare("SELECT reference FROM paystack_payments WHERE reference=?").bind(ref).first();
  if(seen)return json({ok:true,duplicate:true});
  try{await env.DB.prepare("INSERT INTO paystack_payments (reference,phone,amount) VALUES (?,?,?)").bind(ref,phone,d.amount).run();}
  catch(e){return json({ok:true,duplicate:true});} // concurrent retry won the race
  if(sponsored){ // Sponsored ⭐ paid by Paystack: mark paid, TheBetCeo still approves the ad
    await ensureSponsoredTables(env.DB);
    const adId=+d.metadata?.adId||0;
    const ad=adId?await env.DB.prepare("SELECT id,price_ngn FROM sponsored_ads WHERE id=? AND phone=? AND status='pending'").bind(adId,phone).first()
      :await env.DB.prepare("SELECT id,price_ngn FROM sponsored_ads WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(phone).first();
    if(!ad)return json({ok:true,ignored:"no pending sponsored ad"});
    if((d.amount||0)<(ad.price_ngn||2000)*100)return json({ok:true,ignored:"amount below sponsored price"});
    await env.DB.prepare("UPDATE sponsored_ads SET paid=1,payment_method='paystack' WHERE id=?").bind(ad.id).run();
    await recordRevenue(env.DB,{ref:`paystack:${ref}`,kind:"sponsored",method:"paystack",phone,adId:ad.id,amountNgn:Math.round((d.amount||0)/100)});
    await notifyUserEvent(env,phone,"Sponsored ⭐ payment received ✅\nTheBetCeo will check your ad and put it at the very top.","/#sponsored");
    return json({ok:true,sponsored:true,paid:true,adId:ad.id});
  }
  await recordRevenue(env.DB,{ref:`paystack:${ref}`,kind:"premium",method:"paystack",phone,amountNgn:Math.round((d.amount||0)/100)});
  const note=await activatePremiumAndNotify(env,phone,"paystack");
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await ensureProofCode(env.DB,phone);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
  await env.DB.prepare("UPDATE premium_requests SET status='approved',decided_at=datetime('now') WHERE phone=? AND status='pending'").bind(phone).run();
  return json({ok:true,premium:true,...note});
}
