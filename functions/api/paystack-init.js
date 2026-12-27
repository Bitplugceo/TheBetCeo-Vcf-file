// /api/paystack-init — start Premium checkout (settings price, default
// ₦1,000) or Sponsored checkout (₦2,000/week default, verified only).
// POST {phone,purpose?}  purpose ∈ {undefined,"premium","sponsored"}
// Needs Cloudflare Pages secret PAYSTACK_SECRET_KEY. Until Paystack approval +
// secret are set, returns 503 and the page falls back to OPay manual transfer.
// The initialized transaction (reference, phone, purpose, amount, claim
// hash) is recorded so verify/webhook check purpose+price against what was
// actually started, and only the claim holder gets the proof code back.
// Round-2 fixes: 82 already-paid ad refused + prior unpaid inits superseded,
// 83 unknown purpose is 400 (never silently Premium), 84 plain INSERT (a
// duplicate reference never overwrites the first payer), 101 body cap +
// fetch timeout. This file also owns the shared Paystack ledger tables so
// verify/webhook record every outcome in one place (89/90).
import {normalizePhone,ensureTables,isPremium} from "./contacts.js";
import {ensureSponsoredTables,sponsoredSettings,hasOwnershipProof,credsFrom} from "./sponsored.js";
import {getSettings} from "./settings.js";
import {rateLimited,writeGuard,sha256,ensureSecurity} from "./security.js";
import {notifyOwner} from "./notify.js";
import {ensureOnce} from "./ensure-cache.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export const PAYSTACK_FETCH_TIMEOUT_MS=10000;
const MAX_JSON_BYTES=8192;

// ---- Shared Paystack ledger schema (additive only, safe on live D1) ----
const ensurePaystackTablesCache=new WeakMap();
export function ensurePaystackTables(db){
  return ensureOnce(ensurePaystackTablesCache,db,ensurePaystackTablesOnce);
}
async function ensurePaystackTablesOnce(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS paystack_inits (reference TEXT PRIMARY KEY, phone TEXT NOT NULL, purpose TEXT NOT NULL, ad_id INTEGER, amount_kobo INTEGER NOT NULL, claim_hash TEXT, claimed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  // status: active | superseded (82) | fulfilled (85) | refunded (85)
  try{await db.prepare("ALTER TABLE paystack_inits ADD COLUMN status TEXT NOT NULL DEFAULT 'active'").run();}catch(e){}
  try{await db.prepare("ALTER TABLE paystack_inits ADD COLUMN fulfilled_at TEXT").run();}catch(e){}
  await db.prepare("CREATE TABLE IF NOT EXISTS paystack_events (reference TEXT PRIMARY KEY, phone TEXT, amount INTEGER, purpose TEXT, status TEXT NOT NULL DEFAULT 'processing', error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  // outcome/excess: every signed charge.success leaves an auditable row,
  // including money that could not be fulfilled (89) and overpayment
  // excess owed back to the payer (90) — excess is NOT revenue.
  try{await db.prepare("ALTER TABLE paystack_events ADD COLUMN outcome TEXT").run();}catch(e){}
  try{await db.prepare("ALTER TABLE paystack_events ADD COLUMN ad_id INTEGER").run();}catch(e){}
  try{await db.prepare("ALTER TABLE paystack_events ADD COLUMN excess_kobo INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  try{await db.prepare("ALTER TABLE paystack_events ADD COLUMN currency TEXT").run();}catch(e){}
  await db.prepare("CREATE TABLE IF NOT EXISTS paystack_payments (reference TEXT PRIMARY KEY, phone TEXT NOT NULL, amount INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await db.prepare("ALTER TABLE paystack_payments ADD COLUMN purpose TEXT").run();}catch(e){}
  try{await db.prepare("ALTER TABLE paystack_payments ADD COLUMN ad_id INTEGER").run();}catch(e){}
  try{await db.prepare("ALTER TABLE paystack_payments ADD COLUMN excess_kobo INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  // Refund ledger (85): a fulfilled reference that was refunded can never
  // re-activate Premium / re-pay an ad, and each refund reverses revenue
  // exactly once (refund_key is the idempotency key).
  await db.prepare("CREATE TABLE IF NOT EXISTS paystack_refunds (refund_key TEXT PRIMARY KEY, reference TEXT NOT NULL, phone TEXT, amount_kobo INTEGER, status TEXT NOT NULL DEFAULT 'processed', created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await db.prepare("CREATE INDEX IF NOT EXISTS idx_paystack_inits_phone ON paystack_inits(phone,purpose,status)").run();}catch(e){}
  try{await db.prepare("CREATE INDEX IF NOT EXISTS idx_paystack_events_status ON paystack_events(status,created_at)").run();}catch(e){}
  try{await db.prepare("CREATE INDEX IF NOT EXISTS idx_paystack_refunds_ref ON paystack_refunds(reference)").run();}catch(e){}
  // One ACTIVE checkout per phone+purpose, enforced by the DB (82). If
  // legacy duplicate actives block creation, the supersede UPDATE in the
  // init flow still keeps sequential inits to one active reference.
  try{await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_paystack_one_active ON paystack_inits(phone,purpose) WHERE status='active'").run();}catch(e){}
}
export async function ensurePaystackInits(db){await ensurePaystackTables(db);}

// Record/refresh the outcome row for a reference. A 'done' or 'refunded'
// row is never downgraded by a later duplicate/unfulfilled attempt; an
// 'unfulfilled' row CAN move to done when a later correct payment for the
// same reference fulfils (underpay-then-exact retry).
export async function recordPaystackOutcome(db,{ref,phone=null,amountKobo=null,purpose=null,
  status,outcome=null,adId=null,excessKobo=0,currency=null}){
  await ensurePaystackTables(db);
  await db.prepare(
    `INSERT INTO paystack_events (reference,phone,amount,purpose,status,error,outcome,ad_id,excess_kobo,currency)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(reference) DO UPDATE SET
       phone=COALESCE(excluded.phone,paystack_events.phone),
       amount=COALESCE(excluded.amount,paystack_events.amount),
       purpose=COALESCE(excluded.purpose,paystack_events.purpose),
       status=excluded.status,error=excluded.error,outcome=excluded.outcome,
       ad_id=COALESCE(excluded.ad_id,paystack_events.ad_id),
       excess_kobo=excluded.excess_kobo,
       currency=COALESCE(excluded.currency,paystack_events.currency),
       updated_at=datetime('now')
     WHERE paystack_events.status NOT IN ('done','refunded')
        OR excluded.status IN ('done','refunded')`)
    .bind(String(ref),phone,amountKobo,purpose,status,
      status==="done"?null:outcome,outcome,adId,Math.max(0,Math.round(excessKobo||0)),currency).run();
}
// Owner alert for money-without-fulfilment / excess / refunds (89/90).
// Deduped by key in notify_events; failure never blocks fulfilment.
export async function alertOwnerPaystack(env,key,body){
  try{await notifyOwner(env,{key,body,url:"/owner"});}catch(e){}
}
export async function logPaystackSecurity(db,kind,detail,phone){
  try{
    await ensureSecurity(db);
    await db.prepare("INSERT INTO security_events (kind,detail,phone) VALUES (?,?,?)")
      .bind(kind,String(detail||"").slice(0,300),phone||null).run();
  }catch(e){}
}
// Issue 101: read a request body with a hard byte cap BEFORE parsing.
// Content-Length is checked first; the stream is then read chunk by chunk
// and aborted as soon as the cap is exceeded, so a chunked oversized body
// is never fully buffered either.
export async function readBodyCapped(request,maxBytes){
  const declared=Number(request.headers.get("content-length")||0);
  if(declared>maxBytes)return {tooLarge:true};
  if(!request.body)return {text:""};
  const reader=request.body.getReader();
  const chunks=[];let total=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    total+=value.byteLength;
    if(total>maxBytes){try{await reader.cancel();}catch(e){}return {tooLarge:true};}
    chunks.push(value);
  }
  const buf=new Uint8Array(total);let off=0;
  for(const c of chunks){buf.set(c,off);off+=c.byteLength;}
  return {bytes:buf,get text(){return new TextDecoder().decode(buf);}};
}
// The same for forms with pictures: reading stops at the limit, whatever
// size the request says it has.
export async function formCapped(request,maxBytes){
  const r=await readBodyCapped(request,maxBytes);
  if(r.tooLarge)return {tooLarge:true};
  try{return {form:await new Response(r.bytes||"",{headers:{"content-type":request.headers.get("content-type")||""}}).formData()};}
  catch{return {form:null};}
}
export async function parseJsonCapped(request,maxBytes=MAX_JSON_BYTES){
  const r=await readBodyCapped(request,maxBytes);
  if(r.tooLarge)return {error:"request too large",status:413};
  try{return {body:JSON.parse(r.text||"{}")};}
  catch{return {error:"bad json",status:400};}
}

export async function onRequest({request,env}){
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  if(!env.PAYSTACK_SECRET_KEY)return json({error:"paystack not configured yet",message:"Paystack automatic payment is coming soon. Use OPay transfer for now."},503);
  if(!env.DB)return json({error:"database not bound yet",message:"Payment is paused right now. Use OPay transfer for now."},503);
  const parsed=await parseJsonCapped(request);
  if(parsed.error)return json({error:parsed.error},parsed.status);
  const body=parsed.body||{};
  await ensureTables(env.DB);await ensurePaystackTables(env.DB);
  // Issue 83: whitelist purpose. A typo/future purpose is a 400, never a
  // silent Premium checkout at the Premium price.
  if(body.purpose!==undefined&&body.purpose!=="premium"&&body.purpose!=="sponsored")
    return json({error:"unknown purpose"},400);
  const sponsored=body.purpose==="sponsored";
  const phone=normalizePhone(body.phone);
  if(!phone)return json({error:"Enter your WhatsApp number first"},400);
  if(await rateLimited(env,request,"paystack-init",10,3600))
    return json({error:"too many payment attempts, try again later"},429);
  const paused=await writeGuard(env,sponsored?"sponsored":"premium");
  if(paused)return json({error:paused},403);
  const ss=await getSettings(env.DB);
  let amountKobo=ss.premiumPriceNgn*100,adId=null;
  if(sponsored){await ensureSponsoredTables(env.DB);
    // Sponsored is verified-only (locked): check before revealing ad state.
    if(!(await isPremium(env.DB,phone)))return json({error:"verified only",verified:false,message:"Only verified members can post Sponsored ads ⭐ Get verified first, then come back."},403);
    if(!(await sponsoredSettings(env.DB)).sectionVisible)
      return json({error:"Sponsored ads are paused right now ⏸️"},403);
    if(!(await hasOwnershipProof(env.DB,phone,credsFrom(request,body))))
      return json({error:"proof required",message:"Open your profile page on this phone first so we know this number is yours, then pay."},403);
    const ad=await env.DB.prepare("SELECT id,price_ngn,paid,payment_method FROM sponsored_ads WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(phone).first();
    if(!ad)return json({error:"Apply for Sponsored ⭐ first, then pay."},404);
    // Issue 82: never sell the same ad twice.
    if(ad.paid&&ad.payment_method!=="opay-claim")return json({error:"Sponsored ⭐ payment already received for this ad — do not pay again.",paid:true,alreadyPaid:true,adId:ad.id},409);
    adId=ad.id;amountKobo=(ad.price_ngn||(await sponsoredSettings(env.DB)).priceNgn)*100;
  }else if(await isPremium(env.DB,phone))return json({error:"Premium ⭐ is already active on this number — do not pay again.",premium:true},409);
  // Generated email only: the phone is the identity, never a supplied pair.
  const email=phone.replace("+","")+"@thebetceo-vcf-file.pages.dev";
  const origin=new URL(request.url).origin;
  let r,j;
  try{
    r=await fetch("https://api.paystack.co/transaction/initialize",{
      method:"POST",
      signal:AbortSignal.timeout(PAYSTACK_FETCH_TIMEOUT_MS),
      headers:{authorization:"Bearer "+env.PAYSTACK_SECRET_KEY,"content-type":"application/json"},
      body:JSON.stringify({email,amount:amountKobo,currency:"NGN",
        callback_url:origin+(sponsored?"/?sponsored=paid#sponsored":"/?premium=paid#premium"),
        metadata:{phone,purpose:sponsored?"sponsored":"TheBetCeo Premium one-time",adId}})});
    j=await r.json().catch(()=>({}));
  }catch(e){return json({error:"could not start payment, try OPay transfer"},502);}
  if(!r.ok||!j.data?.authorization_url||!j.data?.reference)
    return json({error:"could not start payment, try OPay transfer"},502);
  const reference=String(j.data.reference).slice(0,100);
  // Claim token: only the browser that started checkout can later
  // collect the phone + proof code from paystack-verify.
  const claimToken=[...crypto.getRandomValues(new Uint8Array(24))].map(x=>x.toString(16).padStart(2,"0")).join("");
  const claimHash=await sha256(claimToken);
  const purpose=sponsored?"sponsored":"premium";
  // Issues 82+84 in one transaction: supersede every prior ACTIVE unpaid
  // init for this phone+purpose (old checkout links expire, so an old
  // price cannot be paid after a rise) and plain-INSERT the new reference.
  // If Paystack ever returns a reference that already exists, the INSERT
  // conflicts, the batch rolls back (priors stay active), the first
  // payer's row is untouched, and Diana is alerted — never REPLACE.
  const supersede=env.DB.prepare(
    "UPDATE paystack_inits SET status='superseded' WHERE phone=? AND purpose=? AND status='active' AND reference<>?")
    .bind(phone,purpose,reference);
  const insert=env.DB.prepare(
    "INSERT INTO paystack_inits (reference,phone,purpose,ad_id,amount_kobo,claim_hash,status) VALUES (?,?,?,?,?,?,'active')")
    .bind(reference,phone,purpose,adId,amountKobo,claimHash);
  try{
    if(typeof env.DB.batch==="function")await env.DB.batch([supersede,insert]);
    else{await insert.run();await supersede.run();}
  }catch(e){
    await logPaystackSecurity(env.DB,"paystack-reference-conflict",
      `init reference already recorded; second checkout refused for ${purpose}`,phone);
    await alertOwnerPaystack(env,`paystack-ref-conflict:${reference}`,
      "⚠️ Paystack returned a payment reference that was already recorded. The new checkout was refused and the first payer's record kept. Check Admin.");
    return json({error:"could not start payment, try OPay transfer"},502);
  }
  // Echo purpose+amount so the page can assert what it is about to pay (83).
  return json({ok:true,authorization_url:j.data.authorization_url,reference,claimToken,
    purpose,amountKobo,amountNgn:Math.round(amountKobo/100),adId});
}
