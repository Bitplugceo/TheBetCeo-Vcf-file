// /api/paystack-webhook — automatic Premium / Sponsored after Paystack payment.
// Set in Paystack dashboard (Developers → API Keys & Webhooks):
//   Webhook URL: https://thebetceo-vcf-file.pages.dev/api/paystack-webhook
// Cloudflare Pages secret needed: PAYSTACK_SECRET_KEY (live secret key, never in code/chat).
// Verifies x-paystack-signature = HMAC-SHA512(raw body, secret key).
// Audit fix (Issue 83): the reference is NOT consumed before fulfilment.
// Purpose/amount/ad are validated first; fulfilment steps are each
// idempotent; the event is marked done only after the writes succeed;
// transient failures return 5xx so Paystack retries and the retry
// re-runs fulfilment instead of hitting "duplicate" forever.
import {normalizePhone,ensureTables} from "./contacts.js";
import {ensureProofCode} from "./admin.js";
import {activatePremiumAndNotify,notifyUserEvent} from "./verified.js";
import {ensureSponsoredTables} from "./sponsored.js";
import {getSettings} from "./settings.js";
import {recordRevenue} from "./revenue.js";
import {ensurePaystackInits} from "./paystack-init.js";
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
  if(!d.reference)return json({ok:true,ignored:"no reference"});
  const ref=String(d.reference);
  const phone=normalizePhone(d.metadata?.phone||d.customer?.phone||"");
  if(!phone)return json({ok:true,ignored:"no phone in metadata"});
  if(d.status&&d.status!=="success")return json({ok:true,ignored:"not successful"});
  if(d.currency&&d.currency!=="NGN")return json({ok:true,ignored:"wrong currency"});
  try{
    await ensureTables(env.DB);await ensurePaystackInits(env.DB);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS paystack_events (reference TEXT PRIMARY KEY, phone TEXT, amount INTEGER, purpose TEXT, status TEXT NOT NULL DEFAULT 'processing', error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS paystack_payments (reference TEXT PRIMARY KEY, phone TEXT NOT NULL, amount INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    const done=await env.DB.prepare("SELECT status FROM paystack_events WHERE reference=?").bind(ref).first();
    if(done?.status==="done")return json({ok:true,duplicate:true});
    const init=await env.DB.prepare("SELECT * FROM paystack_inits WHERE reference=?").bind(ref).first();
    const purpose=d.metadata?.purpose;
    const sponsored=purpose==="sponsored"||init?.purpose==="sponsored";
    // ---- Validate BEFORE consuming the reference ----
    let ad=null;
    if(sponsored){
      await ensureSponsoredTables(env.DB);
      const adId=init?.ad_id||+d.metadata?.adId||0;
      ad=adId?await env.DB.prepare("SELECT id,price_ngn FROM sponsored_ads WHERE id=? AND phone=? AND status='pending'").bind(adId,phone).first()
        :await env.DB.prepare("SELECT id,price_ngn FROM sponsored_ads WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(phone).first();
      // Ad row may lag the payment: retryable, do not consume.
      if(!ad)return json({ok:false,retry:true,error:"no pending sponsored ad yet"},503);
      const dueKobo=init?.amount_kobo||(ad.price_ngn||2000)*100;
      if((d.amount||0)<dueKobo)return json({ok:true,ignored:"amount below sponsored price"});
    }else{
      if(purpose&&purpose!=="TheBetCeo Premium one-time"&&purpose!=="premium"&&init?.purpose!=="premium") // purpose-less = legacy premium checkout; sponsored always carries purpose
        return json({ok:true,ignored:"unknown purpose"});
      const priceKobo=init?.amount_kobo||(await getSettings(env.DB)).premiumPriceNgn*100;
      if((d.amount||0)<priceKobo)return json({ok:true,ignored:"amount below Premium price"});
    }
    // ---- Claim as processing (retry re-runs idempotent fulfilment) ----
    await env.DB.prepare(
      "INSERT INTO paystack_events (reference,phone,amount,purpose,status) VALUES (?,?,?,?, 'processing') ON CONFLICT(reference) DO UPDATE SET status='processing',updated_at=datetime('now') WHERE paystack_events.status<>'done'")
      .bind(ref,phone,d.amount||0,sponsored?"sponsored":"premium").run();
    // ---- Fulfil (every step idempotent) ----
    let note=null;
    if(sponsored){
      await env.DB.prepare("UPDATE sponsored_ads SET paid=1,payment_method='paystack' WHERE id=?").bind(ad.id).run();
      await recordRevenue(env.DB,{ref:`paystack:${ref}`,kind:"sponsored",method:"paystack",phone,adId:ad.id,amountNgn:Math.round((d.amount||0)/100)});
    }else{
      await recordRevenue(env.DB,{ref:`paystack:${ref}`,kind:"premium",method:"paystack",phone,amountNgn:Math.round((d.amount||0)/100)});
      note=await activatePremiumAndNotify(env,phone,"paystack");
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
      try{await env.DB.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
      await ensureProofCode(env.DB,phone);
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
      await env.DB.prepare("UPDATE premium_requests SET status='approved',decided_at=datetime('now') WHERE phone=? AND status='pending'").bind(phone).run();
    }
    try{await env.DB.prepare("INSERT INTO paystack_payments (reference,phone,amount) VALUES (?,?,?)").bind(ref,phone,d.amount).run();}catch(e){}
    // ---- Only now mark done ----
    await env.DB.prepare("UPDATE paystack_events SET status='done',error=NULL,updated_at=datetime('now') WHERE reference=?").bind(ref).run();
    if(sponsored){
      await notifyUserEvent(env,phone,"Sponsored ⭐ payment received ✅\nTheBetCeo will check your ad and put it at the very top.","/#sponsored");
      return json({ok:true,sponsored:true,paid:true,adId:ad.id});
    }
    return json({ok:true,premium:true,...note});
  }catch(e){
    // Transient failure: 5xx so Paystack retries; the event stays
    // 'processing' and the retry fulfils instead of duplicating.
    try{await env.DB.prepare("UPDATE paystack_events SET error=?,updated_at=datetime('now') WHERE reference=? AND status<>'done'")
      .bind(String(e?.message||e).slice(0,200),ref).run();}catch(_){}
    return json({ok:false,retry:true,error:"fulfilment failed, retry"},500);
  }
}
