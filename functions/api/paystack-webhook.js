// /api/paystack-webhook — automatic Premium / Sponsored after Paystack payment.
// Set in Paystack dashboard (Developers → API Keys & Webhooks):
//   Webhook URL: https://thebetceo-vcf-file.pages.dev/api/paystack-webhook
// Cloudflare Pages secret needed: PAYSTACK_SECRET_KEY (live secret key, never in code/chat).
// Verifies x-paystack-signature = HMAC-SHA512(raw body, secret key).
//
// fulfilPaystackPayment() below is the ONE fulfilment path shared by this
// webhook and paystack-verify (round-2 Issue 88), so both converge to the
// same final state: revenue once, Premium/ad fulfilled once, premium
// request closed, event marked done, user pushed once.
// Round-2 fixes here: 85 fulfilled/refunded references never re-activate,
// refund.processed deactivates/unpays + reverses revenue; 86 recorded init
// is authoritative, metadata disagreement is refused; 87 live/rejected ads
// still record revenue with a truthful status; 89 every signed
// charge.success leaves an auditable paystack_events row + owner alert on
// money-without-fulfilment (no hopeless 503 retries); 90 overpayment
// records the price as revenue and the excess as refund-owed; 91 a manual
// sponsored tick already in the ledger is never double-counted;
// 101 raw body size cap before signature check.
import {normalizePhone,ensureTables,isPremium} from "./contacts.js";
import {ensureProofCode} from "./admin.js";
import {activatePremiumAndNotify,notifyUserEvent} from "./verified.js";
import {ensureSponsoredTables,sponsoredSettings} from "./sponsored.js";
import {getSettings} from "./settings.js";
import {recordRevenue,ensureRevenueTables} from "./revenue.js";
import {ensurePaystackTables,recordPaystackOutcome,alertOwnerPaystack,
  logPaystackSecurity,readBodyCapped} from "./paystack-init.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const MAX_WEBHOOK_BYTES=65536;
const ngn=kobo=>Math.round((kobo||0)/100);

function metaPurposeOf(metadata){
  const raw=metadata?.purpose;
  if(raw===undefined||raw===null||raw==="")return null;
  if(raw==="sponsored")return "sponsored";
  if(raw==="premium"||raw==="TheBetCeo Premium one-time")return "premium";
  return "unknown";
}
async function revenueRow(db,ref){
  await ensureRevenueTables(db);
  return db.prepare("SELECT ref,kind,method,phone,ad_id,amount_ngn FROM revenue_events WHERE ref=?")
    .bind(ref).first();
}
async function refundedKoboFor(db,ref){
  const r=await db.prepare(
    "SELECT COALESCE(SUM(amount_kobo),0) AS total FROM paystack_refunds WHERE reference=? AND status='processed'")
    .bind(ref).first();
  return r?.total||0;
}
async function pendingCount(db){
  try{
    await db.prepare("CREATE TABLE IF NOT EXISTS premium_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
    const r=await db.prepare(
      `SELECT (SELECT COUNT(*) FROM premium_requests WHERE status='pending')
             +(SELECT COUNT(*) FROM task_submissions WHERE status='pending')
             +(SELECT COUNT(*) FROM sponsored_ads WHERE status='pending') AS n`).first();
    return r?.n??0;
  }catch(e){return null;}
}

// Shared fulfilment. Input is a CONFIRMED successful Paystack charge
// (webhook signature verified, or verify endpoint re-checked with
// Paystack). Returns a result object; callers map it to their response
// shape. Never throws for business-rule refusals — those are recorded
// outcomes; throws only on transient DB failure so the webhook can 500
// and Paystack retries into the same idempotent path.
export async function fulfilPaystackPayment(env,{ref,phone:rawPhone,amountKobo,
  currency=null,metadata={},refundedKobo=0,source="webhook"}){
  const db=env.DB;
  await ensureTables(db);await ensurePaystackTables(db);
  const amount=Math.round(+amountKobo||0);
  const init=await db.prepare("SELECT * FROM paystack_inits WHERE reference=?").bind(ref).first();
  const event=await db.prepare("SELECT * FROM paystack_events WHERE reference=?").bind(ref).first();
  const payment=await db.prepare("SELECT * FROM paystack_payments WHERE reference=?").bind(ref).first();
  const metaPhone=normalizePhone(metadata?.phone||rawPhone||"");
  // Issue 86: the recorded init is authoritative for phone/purpose/ad/
  // amount. Metadata that disagrees is refused, never OR-ed together —
  // a ₦1,000 Premium payment can never mark a ₦2,000 ad paid.
  const phone=init?.phone||metaPhone;
  const metaPurpose=metaPurposeOf(metadata);
  const refuse=async(outcome,error,httpStatus,extra={})=>{
    await recordPaystackOutcome(db,{ref,phone:phone||null,amountKobo:amount,
      purpose:init?.purpose||(metaPurpose&&metaPurpose!=="unknown"?metaPurpose:null),
      status:"unfulfilled",outcome,adId:init?.ad_id??extra.adId??null,currency});
    await alertOwnerPaystack(env,`paystack-unfulfilled:${ref}:${outcome}`,
      `⚠️ Paystack money received but NOT fulfilled (${outcome}).\nAmount ₦${ngn(amount)}${phone?`\nNumber ${phone}`:""}\nCheck Admin — refund may be owed.`);
    if(extra.security)await logPaystackSecurity(db,"paystack-"+outcome,
      `${source} refused reference for ${init?.purpose||metaPurpose||"unknown"}`,phone);
    return {ok:false,outcome,error,httpStatus,phone:phone||null,
      purpose:init?.purpose||null,amountKobo:amount,...extra};
  };
  if(init&&metaPhone&&metaPhone!==init.phone)
    return refuse("phone-mismatch","payment phone mismatch, message the owner",422,{security:true});
  if(init&&metaPurpose&&metaPurpose!==init.purpose)
    return refuse("purpose-mismatch","payment purpose mismatch, message the owner",422,{security:true});
  if(init?.purpose==="sponsored"&&metadata?.adId!=null&&+metadata.adId!==+init.ad_id)
    return refuse("ad-mismatch","payment ad mismatch, message the owner",422,{security:true});
  if(!phone)return refuse("no-phone","no phone on payment, message the owner",422);
  if(currency&&currency!=="NGN")
    return refuse("wrong-currency","wrong currency",402);
  if(!init&&metaPurpose==="unknown")
    return refuse("unknown-purpose","unknown payment purpose, message the owner",422,{security:true});
  const purpose=init?.purpose||metaPurpose||"premium"; // purpose-less = legacy Premium
  const sponsored=purpose==="sponsored";
  if(amount<=0)return refuse("bad-amount","amount below price",402);

  // Issue 85/88: a reference that already fulfilled is consumed forever.
  // Duplicate webhook/verify returns the CURRENT truth (still Premium, or
  // deactivated since — never silently re-activated) with no new revenue,
  // no new push, no re-activation.
  const strongFulfilled=event?.status==="done"||!!payment||init?.status==="fulfilled";
  if(strongFulfilled){
    if(sponsored){
      await ensureSponsoredTables(db);
      const adId=init?.ad_id||payment?.ad_id||event?.ad_id||+metadata?.adId||0;
      const ad=adId?await db.prepare("SELECT id,status,paid FROM sponsored_ads WHERE id=?").bind(adId).first():null;
      return {ok:true,duplicate:true,alreadyFulfilled:true,sponsored:true,
        paid:!!ad?.paid,adId:ad?.id??adId??null,adStatus:ad?.status||null,
        premium:false,phone,purpose,outcome:"already-fulfilled"};
    }
    const premium=await isPremium(db,phone);
    return {ok:premium,duplicate:true,alreadyFulfilled:true,sponsored:false,
      premium,phone,purpose,outcome:"already-fulfilled",
      httpStatus:premium?200:409,
      error:premium?null:"this payment was already used and Premium is no longer active on this number. Message TheBetCeo if this is a mistake."};
  }

  // Issue 85: refunded money never fulfils. A refund recorded by the
  // refund webhook (or reported by Paystack verify) blocks re-activation
  // even if the charge itself still reads "success".
  const alreadyRefunded=await refundedKoboFor(db,ref);
  if(alreadyRefunded>0||refundedKobo>0||init?.status==="refunded"){
    if(refundedKobo>0&&alreadyRefunded===0){
      await db.prepare(
        "INSERT OR IGNORE INTO paystack_refunds (refund_key,reference,phone,amount_kobo,status) VALUES (?,?,?,?, 'processed')")
        .bind(`verify:${ref}:${Math.round(refundedKobo)}`,ref,phone,Math.round(refundedKobo)).run();
    }
    await recordPaystackOutcome(db,{ref,phone,amountKobo:amount,purpose,
      status:"refunded",outcome:"refunded",adId:init?.ad_id??null,currency});
    return {ok:false,outcome:"refunded",error:"this payment was refunded — it cannot activate Premium again. Message TheBetCeo if this is a mistake.",
      httpStatus:409,phone,purpose,premium:sponsored?false:await isPremium(db,phone),sponsored};
  }

  // Resolve what is due. Recorded init amount wins; otherwise the current
  // settings/ad price. A superseded init (82) only fulfils if the amount
  // paid still covers the CURRENT price — an expired old-price link is
  // recorded as refund-owed, never fulfilled cheap.
  let ad=null,dueKobo=null;
  if(sponsored){
    await ensureSponsoredTables(db);
    const adId=init?.ad_id||+metadata?.adId||0;
    if(adId)ad=await db.prepare("SELECT id,phone,status,paid,payment_method,price_ngn FROM sponsored_ads WHERE id=?")
      .bind(adId).first();
    else ad=await db.prepare(
      "SELECT id,phone,status,paid,payment_method,price_ngn FROM sponsored_ads WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1")
      .bind(phone).first();
    if(ad&&ad.phone!==phone)
      return refuse("ad-phone-mismatch","payment ad mismatch, message the owner",422,{security:true,adId:ad.id});
    if(!ad)return refuse("missing-ad","Payment received — TheBetCeo will check your Sponsored ad.",422,
      {adId:adId||null});
    dueKobo=init?.amount_kobo||(ad.price_ngn||(await sponsoredSettings(db)).priceNgn)*100;
    if(init?.status==="superseded")
      dueKobo=(ad.price_ngn||(await sponsoredSettings(db)).priceNgn)*100;
  }else{
    dueKobo=init?.amount_kobo||(await getSettings(db)).premiumPriceNgn*100;
    if(init?.status==="superseded")
      dueKobo=(await getSettings(db)).premiumPriceNgn*100;
  }
  if(amount<dueKobo){
    const outcome=init?.status==="superseded"?"superseded-underpaid"
      :sponsored?"amount-below-sponsored-price":"amount-below-premium-price";
    return refuse(outcome,
      sponsored?"amount below Sponsored price":"amount below Premium price",402,
      {adId:ad?.id??null});
  }
  const excessKobo=Math.max(0,amount-dueKobo);

  // Claim as processing (retry after a transient failure re-runs the
  // idempotent steps below; the event is marked done only at the end).
  await recordPaystackOutcome(db,{ref,phone,amountKobo:amount,purpose,
    status:"processing",outcome:"fulfilling",adId:ad?.id??null,excessKobo,currency});

  let note=null,alreadyPremium=false,duplicatePayment=false,revenueSkipped=false;
  if(sponsored){
    // Issue 91 (reverse order): if Diana already ticked this ad's
    // collected payment into the ledger (ref sponsored:<adId>), the same
    // money must not be recorded a second time under the Paystack ref.
    // (Forward order — Paystack first, tick second — is the admin
    // approve path's guard: skip the tick when paid via Paystack.)
    const tick=await revenueRow(db,`sponsored:${ad.id}`);
    duplicatePayment=!!ad.paid&&ad.payment_method&&ad.payment_method!=="paystack";
    if(tick)revenueSkipped=true;
    else await recordRevenue(db,{ref:`paystack:${ref}`,kind:"sponsored",method:"paystack",
      phone,adId:ad.id,amountNgn:ngn(dueKobo)}); // price only (90)
    // Issue 87: mark paid whatever the ad status (pending/live/rejected/
    // expired/removed) — the money is real and the ledger must show it.
    // Keep an existing non-Paystack method (that payment happened too;
    // this one is flagged duplicate/refund-owed below).
    if(!duplicatePayment)
      await db.prepare("UPDATE sponsored_ads SET paid=1,payment_method='paystack' WHERE id=?")
        .bind(ad.id).run();
    else
      await db.prepare("UPDATE sponsored_ads SET paid=1 WHERE id=?").bind(ad.id).run();
  }else{
    alreadyPremium=await isPremium(db,phone);
    await recordRevenue(db,{ref:`paystack:${ref}`,kind:"premium",method:"paystack",
      phone,amountNgn:ngn(dueKobo)}); // price only (90)
    note=await activatePremiumAndNotify(env,phone,"paystack");
    await db.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    try{await db.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
    await ensureProofCode(db,phone);
    await db.prepare("CREATE TABLE IF NOT EXISTS premium_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
    // Issue 88: verify closes the queue exactly like the webhook did.
    await db.prepare("UPDATE premium_requests SET status='approved',decided_at=datetime('now') WHERE phone=? AND status='pending'")
      .bind(phone).run();
  }
  // Final markers together: payment row + init fulfilled + event done.
  const outcome=excessKobo>0?"fulfilled-excess-refund-owed"
    :duplicatePayment?"fulfilled-duplicate-payment"
    :alreadyPremium?"fulfilled-already-premium":"fulfilled";
  const markers=[
    db.prepare("INSERT OR IGNORE INTO paystack_payments (reference,phone,amount,purpose,ad_id,excess_kobo) VALUES (?,?,?,?,?,?)")
      .bind(ref,phone,amount,purpose,ad?.id??null,excessKobo),
    db.prepare("UPDATE paystack_inits SET status='fulfilled',fulfilled_at=datetime('now') WHERE reference=?")
      .bind(ref),
  ];
  if(typeof db.batch==="function")await db.batch(markers);
  else for(const m of markers)await m.run();
  await recordPaystackOutcome(db,{ref,phone,amountKobo:amount,purpose,
    status:"done",outcome,adId:ad?.id??null,excessKobo,currency});

  if(excessKobo>0||duplicatePayment||alreadyPremium||revenueSkipped||
     (sponsored&&["rejected","removed","expired"].includes(ad.status))){
    await alertOwnerPaystack(env,`paystack-attention:${ref}:${outcome}`,
      `⚠️ Paystack payment needs your check (${outcome}).\nAmount ₦${ngn(amount)}${excessKobo>0?`, excess ₦${ngn(excessKobo)} owed back`:""}\nNumber ${phone}${sponsored?`\nAd #${ad.id} (${ad.status})`:""}\nCheck Admin.`);
  }
  if(sponsored){
    // Pushed once, here in the shared path — verify-then-webhook and
    // webhook-then-verify both send exactly one (88).
    const terminal=["rejected","removed","expired"].includes(ad.status);
    await notifyUserEvent(env,phone,terminal
      ?"Sponsored ⭐ payment received ✅\nTheBetCeo will check your ad and message you."
      :"Sponsored ⭐ payment received ✅\nTheBetCeo will check your ad and put it at the very top.",
      "/#sponsored");
    return {ok:true,sponsored:true,paid:true,premium:false,phone,purpose,
      adId:ad.id,adStatus:ad.status,excessKobo,excessNgn:ngn(excessKobo),
      refundOwed:excessKobo>0||duplicatePayment,outcome,
      message:terminal
        ?"Payment received — TheBetCeo will check your Sponsored ad."
        :"Sponsored ⭐ payment received ✅ TheBetCeo will check your ad."};
  }
  return {ok:true,sponsored:false,premium:true,phone,purpose,note,
    excessKobo,excessNgn:ngn(excessKobo),refundOwed:excessKobo>0||alreadyPremium,
    outcome,pendingCount:await pendingCount(db)};
}

// Issue 85: refund.processed — reverse the money exactly once and undo
// what the payment bought (Premium off / ad unpaid+unlisted), but only
// when the current Premium/ad state still came from this Paystack
// payment, so a later manual re-activation is never undone by an old
// refund event arriving late.
export async function handlePaystackRefund(env,d,eventName){
  const db=env.DB;
  await ensureTables(db);await ensurePaystackTables(db);
  const txn=d.transaction&&typeof d.transaction==="object"?d.transaction:{};
  const ref=String(d.transaction_reference||txn.reference||d.reference||"");
  const metadata=d.metadata||txn.metadata||{};
  const refundKobo=Math.round(+(d.amount??d.refunded_amount??txn.amount??0)||0);
  const status=eventName==="refund.processed"?"processed"
    :eventName==="refund.pending"?"pending":"failed";
  if(!ref){
    await recordPaystackOutcome(db,{ref:`refund-no-reference:${await shaOf(JSON.stringify(d))}`,
      phone:normalizePhone(metadata.phone||"")||null,amountKobo:refundKobo||null,
      status:"unfulfilled",outcome:"refund-no-reference"});
    await alertOwnerPaystack(env,`paystack-refund-noref:${Date.now()}`,
      "⚠️ A Paystack refund arrived with no transaction reference. Check your Paystack dashboard.");
    return {ok:true,refund:true,ignored:"refund no reference"};
  }
  const init=await db.prepare("SELECT * FROM paystack_inits WHERE reference=?").bind(ref).first();
  const payment=await db.prepare("SELECT * FROM paystack_payments WHERE reference=?").bind(ref).first();
  const phone=init?.phone||payment?.phone||normalizePhone(metadata.phone||"")||null;
  const purpose=init?.purpose||payment?.purpose||
    (metaPurposeOf(metadata)==="sponsored"?"sponsored":"premium");
  const adId=init?.ad_id||payment?.ad_id||+metadata.adId||null;
  const refundId=d.id??d.refund_id??null;
  const refundKey=refundId!=null?`id:${refundId}`:`${ref}:${refundKobo}:${status}`;
  const ins=await db.prepare(
    "INSERT OR IGNORE INTO paystack_refunds (refund_key,reference,phone,amount_kobo,status) VALUES (?,?,?,?,?)")
    .bind(refundKey,ref,phone,refundKobo||null,status).run();
  if(!(ins.meta&&ins.meta.changes>0))
    return {ok:true,refund:true,duplicate:true,reference:ref};
  if(status!=="processed"){
    await alertOwnerPaystack(env,`paystack-refund-${status}:${refundKey}`,
      `Paystack refund ${status} for ₦${ngn(refundKobo)}${phone?` (${phone})`:""}. No change made yet.`);
    return {ok:true,refund:true,status,reference:ref};
  }
  // Reverse revenue once, capped at what was recorded for this reference
  // across all partial refunds. Kind carries "refund" so the ledger
  // accepts the negative entry; collected-only totals must include it.
  const recorded=await revenueRow(db,`paystack:${ref}`);
  const totalRefunded=await refundedKoboFor(db,ref);
  const originalKobo=payment?.amount||init?.amount_kobo||
    (recorded?recorded.amount_ngn*100:refundKobo);
  const full=originalKobo>0&&totalRefunded>=originalKobo;
  let reversedNgn=0;
  if(recorded){
    const priorReversed=await db.prepare(
      "SELECT COALESCE(SUM(amount_ngn),0) AS total FROM revenue_events WHERE ref LIKE ?")
      .bind(`paystack-refund:${ref}:%`).first();
    const capNgn=recorded.amount_ngn+(priorReversed?.total||0); // prior is negative
    reversedNgn=Math.max(0,Math.min(ngn(refundKobo),capNgn));
    if(reversedNgn>0)await recordRevenue(db,{
      ref:`paystack-refund:${ref}:${refundKey.replace(/[^A-Za-z0-9._-]/g,"_")}`,
      kind:`${purpose}-refund`,method:"paystack-refund",phone,adId,
      amountNgn:-reversedNgn});
  }
  let deactivated=false,unpaid=false;
  if(full){
    if(purpose==="sponsored"&&adId){
      await ensureSponsoredTables(db);
      const ad=await db.prepare("SELECT id,status,paid,payment_method FROM sponsored_ads WHERE id=?")
        .bind(adId).first();
      if(ad?.paid&&ad.payment_method==="paystack"){
        await db.prepare(
          `UPDATE sponsored_ads SET paid=0,payment_method=NULL,
             status=CASE WHEN status='live' THEN 'removed' ELSE status END,
             decided_at=datetime('now') WHERE id=?`).bind(adId).run();
        unpaid=true;
      }
    }else if(phone){
      const prem=await db.prepare("SELECT method FROM premium WHERE phone=?").bind(phone).first();
      if(prem?.method==="paystack"){
        await db.prepare("DELETE FROM premium WHERE phone=?").bind(phone).run();
        deactivated=true;
        // Old proof code must not reactivate after a refund either.
        try{await db.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
        await db.prepare("UPDATE premium_codes SET revoked=1 WHERE used_by=?").bind(phone).run().catch(()=>{});
        try{await db.prepare("UPDATE premium_codes SET revoked=1 WHERE bound_phone=?").bind(phone).run();}catch(e){}
        await db.prepare("UPDATE premium_requests SET status='rejected',decided_at=datetime('now') WHERE phone=? AND status='pending'")
          .bind(phone).run().catch(()=>{});
      }
    }
    await db.prepare("UPDATE paystack_inits SET status='refunded' WHERE reference=?").bind(ref).run();
    await recordPaystackOutcome(db,{ref,phone,amountKobo:originalKobo,purpose,
      status:"refunded",outcome:"refunded",adId});
  }else if(payment||init?.status==="fulfilled"){
    await recordPaystackOutcome(db,{ref,phone,amountKobo:originalKobo,purpose,
      status:"done",outcome:"partial-refund",adId});
  }else{
    // Refund arrived before fulfilment: recorded, but never "done" —
    // the charge path stays blocked by the refund ledger, not consumed.
    await recordPaystackOutcome(db,{ref,phone,amountKobo:originalKobo,purpose,
      status:"unfulfilled",outcome:"partial-refund-before-fulfilment",adId});
  }
  await alertOwnerPaystack(env,`paystack-refund:${refundKey}`,
    `↩️ Paystack refund processed: ₦${ngn(refundKobo)}${phone?` for ${phone}`:""}${full?" (full — Premium/ad undone)":" (partial)"}. Revenue reversed ₦${reversedNgn}.`);
  return {ok:true,refund:true,reference:ref,full,deactivated,unpaid,reversedNgn};
}
async function shaOf(s){
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)))]
    .map(b=>b.toString(16).padStart(2,"0")).join("").slice(0,32);
}
function timingSafeEqual(a,b){
  if(a.length!==b.length)return false;
  let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}

export async function onRequest({request,env}){
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  if(!env.PAYSTACK_SECRET_KEY)return json({error:"paystack not configured yet"},503);
  if(!env.DB)return json({error:"database not bound yet"},503);
  // Issue 101: cap the raw body before buffering/signature work.
  const bodyRead=await readBodyCapped(request,MAX_WEBHOOK_BYTES);
  if(bodyRead.tooLarge)return json({error:"request too large"},413);
  const raw=bodyRead.text;
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(env.PAYSTACK_SECRET_KEY),
    {name:"HMAC",hash:"SHA-512"},false,["sign"]);
  const sig=[...new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(raw)))]
    .map(b=>b.toString(16).padStart(2,"0")).join("");
  if(!timingSafeEqual(sig,(request.headers.get("x-paystack-signature")||"").toLowerCase()))
    return json({error:"bad signature"},401);
  let evt;try{evt=JSON.parse(raw);}catch{return json({error:"bad json"},400);}
  const d=evt.data||{};
  try{
    if(String(evt.event||"").startsWith("refund."))
      return json(await handlePaystackRefund(env,d,evt.event));
    if(evt.event!=="charge.success")return json({ok:true,ignored:evt.event||""});
    // Issue 89: every signed charge.success leaves a record, even one
    // with no reference/phone or a failed status — money Diana cannot
    // see is money she cannot refund.
    if(!d.reference){
      await ensureTables(env.DB);await ensurePaystackTables(env.DB);
      await recordPaystackOutcome(env.DB,{
        ref:`no-reference:${await shaOf(raw)}`,
        phone:normalizePhone(d.metadata?.phone||d.customer?.phone||"")||null,
        amountKobo:Math.round(+d.amount||0)||null,status:"unfulfilled",
        outcome:"no-reference",currency:d.currency||null});
      await alertOwnerPaystack(env,`paystack-noref:${await shaOf(raw)}`,
        "⚠️ A successful Paystack charge arrived with no reference. Check your Paystack dashboard.");
      return json({ok:true,ignored:"no reference"});
    }
    const ref=String(d.reference);
    if(d.status&&d.status!=="success"){
      await ensureTables(env.DB);await ensurePaystackTables(env.DB);
      await recordPaystackOutcome(env.DB,{ref,
        phone:normalizePhone(d.metadata?.phone||d.customer?.phone||"")||null,
        amountKobo:Math.round(+d.amount||0)||null,status:"unfulfilled",
        outcome:"not-successful",currency:d.currency||null});
      return json({ok:true,ignored:"not successful"});
    }
    const result=await fulfilPaystackPayment(env,{ref,
      phone:d.metadata?.phone||d.customer?.phone||"",
      amountKobo:d.amount,currency:d.currency||null,
      metadata:d.metadata||{},source:"webhook"});
    if(result.duplicate)return json({ok:true,duplicate:true,
      premium:!!result.premium,sponsored:!!result.sponsored,paid:!!result.paid});
    if(!result.ok){
      // Recorded + alerted inside fulfil; 200 stops Paystack retrying a
      // refusal that retrying cannot fix (89). Verify can still fulfil
      // later if the missing piece (e.g. the ad) appears.
      const ignored={"wrong-currency":"wrong currency","no-phone":"no phone in metadata",
        "unknown-purpose":"unknown purpose",
        "amount-below-premium-price":"amount below Premium price",
        "amount-below-sponsored-price":"amount below sponsored price",
        "superseded-underpaid":"superseded checkout below current price",
        "missing-ad":"no sponsored ad for payment",
        "refunded":"refunded"}[result.outcome]||result.outcome;
      return json({ok:true,ignored,outcome:result.outcome});
    }
    if(result.sponsored)return json({ok:true,sponsored:true,paid:true,adId:result.adId,
      adStatus:result.adStatus,excessNgn:result.excessNgn||0});
    return json({ok:true,premium:true,excessNgn:result.excessNgn||0,...(result.note||{})});
  }catch(e){
    // Transient failure: 5xx so Paystack retries; the event stays
    // 'processing'/'unfulfilled' and the retry fulfils idempotently.
    try{
      const ref=d.reference?String(d.reference):null;
      if(ref)await env.DB.prepare(
        "UPDATE paystack_events SET error=?,updated_at=datetime('now') WHERE reference=? AND status NOT IN ('done','refunded')")
        .bind(String(e?.message||e).slice(0,200),ref).run();
    }catch(_){}
    return json({ok:false,retry:true,error:"fulfilment failed, retry"},500);
  }
}
