// /api/paystack-verify — fallback if webhook was missed. POST {reference,claimToken?}
// Verifies with Paystack directly, then fulfils through the SAME shared
// path as the webhook (fulfilPaystackPayment in paystack-webhook.js,
// round-2 Issue 88): revenue once at the price, excess refund-owed (90),
// premium request closed, event done, one push — whichever of verify /
// webhook arrives second is a duplicate that changes nothing.
// A bare reference returns status only — phone + proof code go only to
// the checkout claim-token holder. A fulfilled-then-deactivated or
// refunded reference can never re-activate Premium (85), and recorded
// init purpose/phone/amount beat metadata (86).
import {ensureTables,isPremium} from "./contacts.js";
import {ensureProofCode} from "./admin.js";
import {VERIFIED_MESSAGE} from "./verified.js";
import {ensurePaystackTables,parseJsonCapped,PAYSTACK_FETCH_TIMEOUT_MS} from "./paystack-init.js";
import {fulfilPaystackPayment} from "./paystack-webhook.js";
import {rateLimited,sha256} from "./security.js";
import {issueDeviceToken,deviceCookie} from "./device-token.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export async function onRequest({request,env}){
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  if(!env.PAYSTACK_SECRET_KEY||!env.DB)return json({error:"paystack not configured yet"},503);
  const parsed=await parseJsonCapped(request); // Issue 101 body cap
  if(parsed.error)return json({error:parsed.error},parsed.status);
  const body=parsed.body||{};
  const ref=String(body.reference||"").trim();
  if(!/^[A-Za-z0-9._-]{4,100}$/.test(ref))return json({error:"bad reference"},400);
  if(await rateLimited(env,request,"paystack-verify",20,3600))
    return json({error:"too many checks, try again later"},429);
  let r,j;
  try{
    r=await fetch("https://api.paystack.co/transaction/verify/"+encodeURIComponent(ref),
      {headers:{authorization:"Bearer "+env.PAYSTACK_SECRET_KEY},
       signal:AbortSignal.timeout(PAYSTACK_FETCH_TIMEOUT_MS)}); // Issue 101
    j=await r.json().catch(()=>({}));
  }catch(e){return json({error:"could not verify payment yet"},502);}
  const d=j.data||{};
  if(!r.ok||d.status!=="success")
    return json({error:"payment not successful yet",status:d.status||"unknown"},402);
  await ensureTables(env.DB);await ensurePaystackTables(env.DB);
  const result=await fulfilPaystackPayment(env,{ref,
    phone:d.metadata?.phone||d.customer?.phone||"",
    amountKobo:d.amount,
    currency:d.currency||"missing", // verify must prove NGN (recorded if not)
    metadata:d.metadata||{},
    refundedKobo:Math.round(+(d.refunded_amount??d.amount_refunded??0)||0),
    source:"verify"});
  if(!result.ok){
    // Sponsored money received but ad missing/terminal-mismatch keeps the
    // old truthful "will check" shape; everything else is its real error.
    if(result.outcome==="missing-ad")
      return json({ok:true,sponsored:true,paid:false,premium:false,
        message:"Payment received — TheBetCeo will check your Sponsored ad."});
    return json({error:result.error,outcome:result.outcome,
      premium:!!result.premium,sponsored:!!result.sponsored,
      alreadyFulfilled:!!result.alreadyFulfilled},
      result.httpStatus||422);
  }
  if(result.sponsored){
    return json({ok:true,sponsored:true,paid:!!result.paid,premium:false,
      adId:result.adId??null,adStatus:result.adStatus??null,
      duplicate:!!result.duplicate,excessNgn:result.excessNgn||0,
      refundOwed:!!result.refundOwed,
      message:result.message||"Sponsored ⭐ payment received ✅ TheBetCeo will check your ad."});
  }
  // Premium: phone + proof code only for the claim holder. The token is a
  // 24-byte secret held by the paying browser, so re-presenting it on a
  // retry is safe (a lost response must not lose the code) — including
  // on the duplicate path while Premium is still active.
  const phone=result.phone;
  const init=await env.DB.prepare("SELECT claim_hash FROM paystack_inits WHERE reference=?")
    .bind(ref).first();
  let claimed=false;
  if(body.claimToken&&init?.claim_hash&&await sha256(String(body.claimToken))===init.claim_hash){
    claimed=true;
    await env.DB.prepare("UPDATE paystack_inits SET claimed=1 WHERE reference=?")
      .bind(ref).run().catch(()=>{});
  }
  if(claimed&&await isPremium(env.DB,phone)){
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    try{await env.DB.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
    const code=await ensureProofCode(env.DB,phone);
    const deviceToken=await issueDeviceToken(env.DB,phone).catch(()=>null);
    const resp=json({ok:true,premium:true,phone,code,deviceToken,duplicate:!!result.duplicate,
      excessNgn:result.excessNgn||0,refundOwed:!!result.refundOwed,
      pendingCount:result.pendingCount??null,...(result.note||{})});
    if(deviceToken)resp.headers.set("set-cookie",deviceCookie(deviceToken));
    return resp;
  }
  return json({ok:true,premium:true,verified:true,duplicate:!!result.duplicate,
    excessNgn:result.excessNgn||0,message:VERIFIED_MESSAGE});
}
