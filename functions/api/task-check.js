// The 24-hour check of the free task (owner 2026-12-29): "What if they wait
// 10 minutes, then delete it back?" After the approval Premium starts at once.
// 24 hours later the same person sends a NEW screenshot of the same post in the
// same 2 groups. Sent and approved: Premium is theirs forever. Not sent within
// 24 hours, or not approved: Premium is paused until they do the task again or pay.
//  wait   -> approved, the second screenshot has not come
//  sent   -> it is here, Premium goes on until the owner decides
//  done / missed / failed / ended -> over
// The first screenshots are kept until then, so the owner sees both.
import {notifyUserEvent} from "./verified.js";
import {deleteProof,ensureTaskTables} from "./task.js";
export const AGAIN_FROM="2026-12-28 23:00:00"; // 29 December, midnight in Lagos (owner: "apply to the two people who just did the task today too"); before it: "forever" for one proof
export const AGAIN_OPENS=24*3600,AGAIN_TIME=24*3600,AGAIN_WARN=18*3600; // seconds
export const needsCheck=sub=>sub?.kind==="group"&&String(sub.started_at||sub.created_at||"")>=AGAIN_FROM;
const age=col=>`CAST(strftime('%s','now') AS INTEGER)-CAST(strftime('%s',${col}) AS INTEGER)`;

export async function startCheck(db,sub){ // the same approval two times changes nothing
  await db.prepare(`INSERT INTO task_checks (phone,first_id) VALUES (?,?) ON CONFLICT(phone) DO UPDATE SET first_id=excluded.first_id,again_id=NULL,
    state='wait',approved_at=datetime('now'),opened_at=NULL,warned=0,ended_at=NULL WHERE task_checks.first_id<>excluded.first_id`).bind(sub.phone,sub.id).run();
}
export async function openCheck(db,phone){ // {first_id,left}: left = seconds until the upload opens
  const r=await db.prepare(`SELECT first_id,approved_at,${age("approved_at")} AS age FROM task_checks WHERE phone=? AND state='wait'`).bind(phone).first();
  return r?{first_id:r.first_id,approved_at:r.approved_at,left:Math.max(0,AGAIN_OPENS-r.age)}:null;
}
// What the member's own page shows. lastId: their newest proof.
export async function checkView(db,phone,premium,lastId){
  const r=await db.prepare(`SELECT state,first_id,${age("approved_at")} AS a,${age("opened_at")} AS o,(SELECT proof_deleted FROM task_submissions WHERE id=first_id) AS gone FROM task_checks WHERE phone=?`).bind(phone).first();
  if(!r)return null;
  if(!premium)return r.state==="missed"&&r.first_id===lastId?{state:"missed"}:null;
  if(r.state==="sent")return {state:"sent"};
  if(r.state!=="wait")return null;
  const opensIn=Math.max(0,AGAIN_OPENS-r.a);
  return {state:opensIn?"wait":"open",opensIn,...(r.gone?{told_late:true}:{}),closesIn:Math.max(0,r.o===null?AGAIN_OPENS+AGAIN_TIME-Math.max(r.a,AGAIN_OPENS):AGAIN_TIME-r.o)};
}
async function dropFirst(env,id){
  const sub=await env.DB.prepare("SELECT * FROM task_submissions WHERE id=?").bind(id).first();
  if(sub&&!sub.proof_deleted)await deleteProof(env,sub);
}
// Paid, given by hand, or taken off by the owner: nothing more is asked.
export async function closeCheck(env,phone,state){
  const r=await env.DB.prepare("UPDATE task_checks SET state=?,ended_at=datetime('now') WHERE phone=? AND state IN ('wait','sent') RETURNING first_id,again_id").bind(state,phone).first();
  if(!r)return false;
  await dropFirst(env,r.first_id);
  if(r.again_id){
    const again=await env.DB.prepare("UPDATE task_submissions SET status=?,decided_at=datetime('now') WHERE id=? AND status='pending' RETURNING *").bind(state==="done"?"approved":"removed",r.again_id).first();
    if(again)await deleteProof(env,again);
  }
  return true;
}
// The same as when the owner takes Premium off: no ad, and no old code brings it back.
async function afterPause(env,phone){
  await env.DB.prepare("UPDATE premium_codes SET revoked=1 WHERE used_by=? OR bound_phone=?").bind(phone,phone).run().catch(()=>{});
  await env.DB.prepare("UPDATE sponsored_ads SET status='removed',decided_at=datetime('now') WHERE phone=? AND status IN ('live','pending')").bind(phone).run().catch(()=>{});
}
const BACK="Do the task again or pay one time, and it comes back.";
// The owner looked at the second screenshot. One step for the database, so it
// can not stop half-way: the proof, the check and Premium change together.
export async function decideCheck(env,sub,yes,reason){
  const db=env.DB,res=await db.batch([
    db.prepare("UPDATE task_submissions SET status=?,reason=?,decided_at=datetime('now') WHERE id=? AND status='pending' RETURNING id").bind(yes?"approved":"rejected",yes?null:reason||null,sub.id),
    db.prepare("UPDATE task_checks SET state=?,ended_at=datetime('now') WHERE phone=? AND again_id=? AND state='sent' RETURNING first_id").bind(yes?"done":"failed",sub.phone,sub.id),
    ...(yes?[]:[db.prepare("DELETE FROM premium WHERE phone=? AND method='task-earned' AND EXISTS (SELECT 1 FROM task_checks WHERE phone=? AND again_id=? AND state='failed') RETURNING phone").bind(sub.phone,sub.phone,sub.id)])]);
  if(!res[0].results?.length)return null; // decided a moment ago
  const paused=!!res[2]?.results?.length,first=res[1].results?.[0]?.first_id;
  if(paused)await afterPause(env,sub.phone);
  const del=await deleteProof(env,sub);if(first)await dropFirst(env,first);
  const pushSent=yes?await notifyUserEvent(env,sub.phone,"24-hour check passed ✅\nPremium ⭐ is yours forever. You can delete the post now if you want.","/#premium",`task-again-ok:${sub.id}`)
    :paused?await notifyUserEvent(env,sub.phone,"Premium ⭐ paused ❌\n"+(reason?"Reason: "+reason+"\n":"")+BACK,"/#premium",`task-again-no:${sub.id}`):0;
  return {paused,pushSent,del};
}
// Every 15 minutes: tell who can send now, warn 6 hours before the end, and
// pause who did not send. The 24 hours count from the moment the site opened it
// (opened_at), so nobody loses Premium because this did not run for a while.
// Two people in one run, because the server may only ask the database so often.
export async function sweepChecks(env){
  await ensureTaskTables(env.DB);
  const db=env.DB,fired=[];
  // Did the task on the first day and was approved before this check was built:
  // their first screenshots are gone and nobody told them to leave the post, so
  // their 24 hours begin now, with a message. One time for each.
  const {results:first}=await db.prepare(`SELECT t.phone,MAX(t.id) AS id FROM task_submissions t JOIN premium p ON p.phone=t.phone AND p.method='task-earned'
    WHERE t.kind='group' AND t.status='approved' AND t.created_at>=? AND t.created_at<datetime(?,'+1 day') AND NOT EXISTS (SELECT 1 FROM task_checks k WHERE k.phone=t.phone) GROUP BY t.phone LIMIT 3`).bind(AGAIN_FROM,AGAIN_FROM).all();
  for(const k of first.slice(0,2)){
    if(!await db.prepare("INSERT INTO task_checks (phone,first_id) VALUES (?,?) ON CONFLICT DO NOTHING RETURNING phone").bind(k.phone,k.id).first())continue;
    fired.push({event:"task-again-new",sent:await notifyUserEvent(env,k.phone,"One more step for your Premium ⭐\nLeave your post in the 2 groups. Deleted it? Post it again now. After 24 hours you send one new screenshot, then Premium is yours forever.","/#again",`task-again-new:${k.id}`),more:first.length>2});
  }
  if(fired.length)return fired;
  const {results}=await db.prepare(`SELECT phone,first_id,CASE WHEN opened_at IS NULL THEN 'open' WHEN ${age("opened_at")}>=${AGAIN_TIME} THEN 'over' ELSE 'warn' END AS what
    FROM task_checks k WHERE state='wait' AND ((opened_at IS NULL AND ${age("approved_at")}>=${AGAIN_OPENS}) OR ${age("opened_at")}>=${AGAIN_TIME} OR (warned=0 AND ${age("opened_at")}>=${AGAIN_WARN}))
      AND NOT EXISTS (SELECT 1 FROM task_submissions t WHERE t.phone=k.phone AND t.status='uploading' AND t.created_at>datetime('now','-30 minutes'))
    ORDER BY approved_at,phone LIMIT 3`).all();
  for(const k of results.slice(0,2)){
    let text="",url="/#again";
    if(k.what==="open"){
      if(!await db.prepare("UPDATE task_checks SET opened_at=datetime('now') WHERE phone=? AND state='wait' AND opened_at IS NULL RETURNING phone").bind(k.phone).first())continue;
      text="Your 24-hour check is open 📸\nTake new screenshots of your post in the same 2 groups and upload them. You have 24 hours.";
    }else if(k.what==="warn"){
      if(!await db.prepare("UPDATE task_checks SET warned=1 WHERE phone=? AND state='wait' AND warned=0 RETURNING phone").bind(k.phone).first())continue;
      text="Only 6 hours left ⏳\nUpload the new screenshots of your post now, or your Premium ⭐ is paused.";
    }else{
      const late=`phone=? AND state='wait' AND ${age("opened_at")}>=${AGAIN_TIME}`,res=await db.batch([
        db.prepare(`DELETE FROM premium WHERE phone=? AND method='task-earned' AND EXISTS (SELECT 1 FROM task_checks WHERE ${late}) RETURNING phone`).bind(k.phone,k.phone),
        db.prepare(`UPDATE task_checks SET state='missed',ended_at=datetime('now') WHERE ${late} RETURNING phone`).bind(k.phone)]);
      if(!res[1].results?.length)continue; // sent at the last second
      await dropFirst(env,k.first_id);
      if(!res[0].results?.length)continue;
      await afterPause(env,k.phone);
      text="Premium ⭐ paused\nYour 24-hour screenshot did not come. "+BACK;url="/#premium";
    }
    fired.push({event:"task-again-"+k.what,sent:await notifyUserEvent(env,k.phone,text,url,`task-again-${k.what}:${k.first_id}`),more:results.length>2});
  }
  return fired;
}
