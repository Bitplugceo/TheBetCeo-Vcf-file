// /api/paystack-verify — fallback if webhook was missed. POST {reference}
// Verifies with Paystack directly, activates Premium, returns proof code for hide/show.
import {normalizePhone,ensureTables} from "./contacts.js";
import {ensureProofCode} from "./admin.js";
import {activatePremiumAndNotify} from "./verified.js";
import {recordRevenue} from "./revenue.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export async function onRequest({request,env}){
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  if(!env.PAYSTACK_SECRET_KEY||!env.DB)return json({error:"paystack not configured yet"},503);
  let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
  const ref=String(body.reference||"").trim();
  if(!/^[A-Za-z0-9._-]{4,100}$/.test(ref))return json({error:"bad reference"},400);
  const r=await fetch("https://api.paystack.co/transaction/verify/"+encodeURIComponent(ref),
    {headers:{authorization:"Bearer "+env.PAYSTACK_SECRET_KEY}});
  const j=await r.json().catch(()=>({}));
  const d=j.data||{};
  if(!r.ok||d.status!=="success")return json({error:"payment not successful yet",status:d.status||"unknown"},402);
  if(d.currency!=="NGN"||(d.amount||0)<100000)return json({error:"amount below ₦1,000"},402);
  const phone=normalizePhone(d.metadata?.phone||d.customer?.phone||"");
  if(!phone)return json({error:"no phone on payment, message the owner"},422);
  await ensureTables(env.DB);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS paystack_payments (reference TEXT PRIMARY KEY, phone TEXT NOT NULL, amount INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await env.DB.prepare("INSERT INTO paystack_payments (reference,phone,amount) VALUES (?,?,?)").bind(ref,phone,d.amount).run();}catch(e){}
  await recordRevenue(env.DB,{ref:`paystack:${ref}`,kind:"premium",method:"paystack",phone,amountNgn:Math.round((d.amount||0)/100)});
  const note=await activatePremiumAndNotify(env,phone,"paystack");
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  const code=await ensureProofCode(env.DB,phone);
  return json({ok:true,premium:true,phone,code,...note});
}
