// "Did you save it to your phone?" LOCKED (owner 2026-12-28): downloading alone
// is not enough, so whoever downloaded a file is told to save it: the first time
// some minutes after the file, then once a day, until they tap "I have saved it"
// or the file is a week old. A new file starts again. Everybody, not only Premium.
// Nobody is told twice on one day (Lagos). The daily one comes from the time the
// owner set (10am) until 9pm, or 3 hours for a later time, on the days the owner set.
import {ensureOnce} from "./ensure-cache.js";
const sql=d=>d.toISOString().slice(0,19).replace("T"," ");
// LOCKED (owner 2026-12-28): who downloaded before the tap was the count could not
// say it, so that file counts as saved. From here on only the tap counts.
export const TAP_COUNTS_FROM="2026-12-28 19:50:00";
export const SAVED_SQL=`COALESCE(saved_at,CASE WHEN created_at<'${TAP_COUNTS_FROM}' THEN created_at END)`;
const ready=new WeakMap();
export const ensureSaveReminders=db=>ensureOnce(ready,db,async d=>{
  await d.prepare("CREATE TABLE IF NOT EXISTS save_reminders (phone TEXT PRIMARY KEY, saved_at TEXT, told_at TEXT)").run();
});
export async function markFileSaved(db,phone){
  await ensureSaveReminders(db);
  // LOCKED (owner 2026-12-28): this tap is what counts as "saved my number" (member.js, Admin).
  await db.batch([db.prepare("INSERT INTO save_reminders (phone,saved_at) VALUES (?,datetime('now')) ON CONFLICT(phone) DO UPDATE SET saved_at=excluded.saved_at").bind(phone),
    db.prepare("UPDATE download_events SET saved_at=datetime('now') WHERE phone=? AND saved_at IS NULL").bind(phone)]);
}
// Writes down who is told now, in one command, so two runs at the same time
// never tell somebody twice. Answers the audience of this run, or null.
export async function claimSaveReminders(db,now=new Date(),set={on:true,days:"0,1,2,3,4,5,6",time:"10:00"}){
  if(!set.on)return null;
  await ensureSaveReminders(db);
  const ago=ms=>sql(new Date(now.getTime()-ms)),lagos=new Date(now.getTime()+3600e3);
  const from=+set.time.slice(0,2)*60+ +set.time.slice(3),min=lagos.getUTCHours()*60+lagos.getUTCMinutes();
  const slot=sql(new Date(Date.parse(lagos.toISOString().slice(0,10)+"T"+set.time+":00Z")-3600e3)); // today's time
  const stamp=sql(now),day=min>=from&&min<Math.max(1260,from+180)&&set.days.split(",").includes(String(lagos.getUTCDay()))&&
    (!set.since||slot>=set.since.slice(0,16))?1:0;
  const {results}=await db.prepare(
    `INSERT INTO save_reminders (phone,told_at)
     SELECT d.phone,? FROM (SELECT p.phone,(SELECT MAX(e.created_at) FROM download_events e WHERE e.phone=p.phone) AS last
         FROM (SELECT DISTINCT phone FROM push_subscriptions WHERE phone IS NOT NULL) p) d
       LEFT JOIN save_reminders r ON r.phone=d.phone
     WHERE d.last>=? AND d.last<=? AND (r.saved_at IS NULL OR r.saved_at<d.last)
       AND (r.told_at IS NULL OR date(r.told_at,'+1 hour')<>?)
       AND (?=1 OR (d.last>=? AND (r.told_at IS NULL OR r.told_at<d.last)))
     ON CONFLICT(phone) DO UPDATE SET told_at=excluded.told_at RETURNING phone`)
    .bind(stamp,ago(7*864e5),ago(10*60e3),lagos.toISOString().slice(0,10),day,ago(3*3600e3)).all();
  return results.length?{audience:"save:"+stamp,key:"save-file:"+stamp,people:results.length}:null;
}
