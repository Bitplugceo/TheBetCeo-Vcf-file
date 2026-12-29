// Verified/Premium activation message: the moment TheBetCeo approves/verifies an
// account (or a code is redeemed), the user must be told immediately — push
// notification to their own subscribed phone + a message the page can show
// live / on next open. Never activate silently again.
import {notifyOwner,notifyPhone} from "./notify.js";
import {closeCheck} from "./task-check.js";

export const VERIFIED_TITLE=""; // body-only push (Diana 2026-12-26)
export const VERIFIED_BODY="You have been verified ✅\nPremium ⭐ is now active forever. Download anytime, any state, Male/Female.";
export const VERIFIED_MESSAGE="🎉 You have been verified ✅ Premium ⭐ is now active forever — download anytime, any state, Male/Female. People now save your name with ⭐️ and you are first in the file.";

// By task (owner 2026-12-29): forever only after the 24-hour check.
export const AGAIN_MESSAGE="🎉 You have been verified ✅ Premium ⭐ is active now. Leave your post in the 2 groups: after 24 hours you send one new screenshot, then Premium is yours forever.";
const AGAIN_BODY="Task approved ✅ Premium ⭐ is active now.\nDo not delete your post! After 24 hours you send one new screenshot, then Premium is yours forever.";
// Insert Premium; only on a genuinely new activation send the push, so
// re-approving / re-redeeming never spams the user. Push failure must never
// undo or block the verification itself.
// Push for every user event (task/payment rejected etc.) — never silent.
export async function notifyUserEvent(env,phone,body,url,key){
  // With a key, so a message that failed goes out again.
  const id=[...crypto.getRandomValues(new Uint8Array(6))].map(x=>x.toString(16).padStart(2,"0")).join("");
  try{return (await notifyPhone(env,{key:key||`user:${phone}:${id}`,phone,body,url:url||"/profile"})).sent||0;}catch(e){return 0;}
}
const EVENT_BODY={
  "task-earned":"Task approved ✅\nYou have been verified ✅ Premium ⭐ is now active forever.",
  "owner-approved":"Payment approved ✅\nYou have been verified ✅ Premium ⭐ is now active forever.",
  "manual-proof":"Payment approved ✅\nYou have been verified ✅ Premium ⭐ is now active forever.",
  "paystack":"Payment approved ✅\nYou have been verified ✅ Premium ⭐ is now active forever.",
};
export async function activatePremiumAndNotify(env,phone,method,check=false){
  let newly=false,active=false,activatedAt=null;
  // Loop covers a concurrent remove between the insert attempt and
  // the re-read: the second pass inserts the genuinely new row.
  for(let attempt=0;attempt<3&&!active;attempt++){
    const ins=await env.DB.prepare(
      "INSERT INTO premium (phone,method) VALUES (?,?) ON CONFLICT(phone) DO NOTHING RETURNING activated_at")
      .bind(phone,method).first();
    if(ins){newly=active=true;activatedAt=ins.activated_at;break;}
    const cur=await env.DB.prepare("SELECT activated_at FROM premium WHERE phone=?").bind(phone).first();
    if(cur){active=true;activatedAt=cur.activated_at;}
  }
  if(!active)throw new Error("premium row could not be saved"); // never say verified when nothing is saved
  // Paid or given by hand while the 24-hour check was open: nothing more is asked.
  if(method!=="task-earned")try{await closeCheck(env,phone,"done");}catch(e){}
  // Once verified by ANY route (receipt approve, Paystack, direct
  // verify, task), stale pending queues for this number are closed:
  // a member who paid after uploading task proof must not stay in
  // Diana's Approvals queue, and their private screenshots are
  // deleted (Diana 2026-12-27 test run). Best-effort, never blocks.
  try{
    const {results:pend}=await env.DB.prepare(
      "SELECT id,storage,r2_key FROM task_submissions WHERE phone=? AND status IN ('pending','uploading')")
      .bind(phone).all();
    if(pend.length){
      try{await env.DB.prepare(
        "UPDATE task_submissions SET status='approved',decided_at=datetime('now') WHERE phone=? AND status IN ('pending','uploading')")
        .bind(phone).run();}
      catch(e){await env.DB.prepare(
        "UPDATE task_submissions SET status='approved' WHERE phone=? AND status IN ('pending','uploading')")
        .bind(phone).run();}
      for(const s of pend){
        try{await env.DB.prepare("DELETE FROM task_chunks WHERE sub_id=?").bind(s.id).run();}catch(e){}
        if(s.storage==="r2"&&env.PROOFS&&s.r2_key)
          try{await env.PROOFS.delete(s.r2_key);}catch(e){}
        try{await env.DB.prepare("UPDATE task_submissions SET proof_deleted=1 WHERE id=?").bind(s.id).run();}catch(e){}
      }
    }
  }catch(e){}
  try{await env.DB.prepare(
    "UPDATE premium_requests SET status='approved',decided_at=datetime('now'),proof_data=NULL WHERE phone=? AND status='pending'")
    .bind(phone).run();}
  catch(e){try{await env.DB.prepare(
    "UPDATE premium_requests SET status='approved' WHERE phone=? AND status='pending'")
    .bind(phone).run();}catch(e2){}}
  let pushSent=0;
  if(newly){
    try{pushSent=await notifyUserEvent(env,phone,check?AGAIN_BODY:EVENT_BODY[method]||VERIFIED_BODY,"/profile",`verified:${phone}:${activatedAt||""}`);}catch(e){}
    // Best-effort only (Issue 86): an owner-notification failure must
    // never turn a completed activation into a 500 / lost claim.
    // Issue 98: the key carries this activation episode (activated_at +
    // a per-activation id), so deactivate-then-reactivate alerts Diana
    // again, while the atomic insert above means a retry of the SAME
    // activation is never newly=true twice and cannot double-alert.
    const episode=[...crypto.getRandomValues(new Uint8Array(6))].map(x=>x.toString(16).padStart(2,"0")).join("");
    try{await notifyOwner(env,{key:`premium-new:${phone}:${activatedAt||""}:${episode}`,
      body:"New Premium ⭐ member verified ✅ ("+(method||"premium")+")\nOpen Admin to see your members and money.",url:"/owner"});}catch(e){}
  }
  return {newlyVerified:newly,pushSent,verified:true,check,message:check?AGAIN_MESSAGE:VERIFIED_MESSAGE};
}
