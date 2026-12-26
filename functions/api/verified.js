// Verified/Premium activation message: the moment TheBetCeo approves/verifies an
// account (or a code is redeemed), the user must be told immediately — push
// notification to their own subscribed phone + a message the page can show
// live / on next open. Never activate silently again.
import {sendUserPush} from "./send-push.js";
import {notifyOwner} from "./notify.js";

export const VERIFIED_TITLE="TheBetCeo 📲";
export const VERIFIED_BODY="You have been verified ✅\nPremium ⭐ is now active forever. Download anytime, any state, Male/Female.";
export const VERIFIED_MESSAGE="🎉 You have been verified ✅ Premium ⭐ is now active forever — download anytime, any state, Male/Female. Your ✅ badge now shows after your name in every downloaded file.";

// Insert Premium; only on a genuinely new activation send the push, so
// re-approving / re-redeeming never spams the user. Push failure must never
// undo or block the verification itself.
// Push for every user event (task/payment rejected etc.) — never silent.
export async function notifyUserEvent(env,phone,body,url){
  try{return await sendUserPush(env,phone,{title:VERIFIED_TITLE,body,url:url||"/profile"});}catch(e){return 0;}
}
const EVENT_BODY={
  "task-earned":"Task approved ✅\nYou have been verified ✅ Premium ⭐ is now active forever.",
  "owner-approved":"Payment approved ✅\nYou have been verified ✅ Premium ⭐ is now active forever.",
  "manual-proof":"Payment approved ✅\nYou have been verified ✅ Premium ⭐ is now active forever.",
  "paystack":"Payment approved ✅\nYou have been verified ✅ Premium ⭐ is now active forever.",
};
export async function activatePremiumAndNotify(env,phone,method){
  const ins=await env.DB.prepare("INSERT INTO premium (phone,method) VALUES (?,?) ON CONFLICT(phone) DO NOTHING")
    .bind(phone,method).run();
  const newly=!!(ins.meta&&ins.meta.changes>0);
  let pushSent=0;
  if(newly){
    try{pushSent=await sendUserPush(env,phone,{title:VERIFIED_TITLE,body:EVENT_BODY[method]||VERIFIED_BODY,url:"/profile"});}catch(e){}
    // Best-effort only (Issue 86): an owner-notification failure must
    // never turn a completed activation into a 500 / lost claim.
    try{await notifyOwner(env,{key:`premium-new:${phone}`,
      body:"New Premium ⭐ member verified ✅\nOpen Admin to see your members and money.",url:"/owner"});}catch(e){}
  }
  return {newlyVerified:newly,pushSent,verified:true,message:VERIFIED_MESSAGE};
}
