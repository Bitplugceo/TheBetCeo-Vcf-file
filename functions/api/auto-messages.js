// The notifications the site sends by itself, set by the owner in the Admin.
// LOCKED (owner 2026-12-28): every one can be switched off, gets the owner's own
// words, days and time, and the owner can add own ones: every day, on chosen days,
// or once on a date. All times are Lagos time. Without a saved row a message runs
// as it always did (AUTO below).
import {ensureOnce,cacheGet,cacheSet,cacheDelete} from "./ensure-cache.js";
import {parseDropDays,dropTimesFrom} from "./settings.js";
export const LATE_MS=3*3600e3; // nobody was on the site at that minute: up to 3 hours later, then never
export const MAX_OWN=10;
const ALL_DAYS="0,1,2,3,4,5,6",GROUPS=["all","premium","free"];
export const AUTO={
  save:{days:ALL_DAYS,time:"10:00",fields:["body","days","time"],
    body:"Did you save your contacts to your phone? 📲\nDownloading alone is not enough. Open the file and save everybody."},
  "drop-soon":{before:60,audience:"premium",fields:["body","audience","before"],
    body:"New file drops in {time} ⏰\nYou are Premium ⭐, so we tell you first."},
  "drop-live":{audience:"premium",fields:["body","audience"],
    body:"New file just dropped 🔥\nOpen and download your new contacts now."},
  digest:{days:null,time:"12:00",audience:"premium",fields:["body","audience","days","time"],
    body:"{n} new contacts since the last drop 🔥\nPremium ⭐ download anytime, anyday — free waits till {drop}."},
  ads:{fields:[]},
};
const sql=d=>d.toISOString().slice(0,19).replace("T"," ");
const ready=new WeakMap(),cache=new WeakMap();
export const ensureAuto=db=>ensureOnce(ready,db,async d=>{
  await d.prepare(`CREATE TABLE IF NOT EXISTS auto_messages (id TEXT PRIMARY KEY, is_on INTEGER NOT NULL DEFAULT 1,
    repeat TEXT, days TEXT, time TEXT, date TEXT, before INTEGER, audience TEXT, body TEXT,
    since TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
});
async function rows(db){
  const hit=cacheGet(cache,db);if(hit&&Date.now()-hit.at<60000)return hit.rows;
  await ensureAuto(db);
  const r=(await db.prepare("SELECT * FROM auto_messages ORDER BY created_at,id").all()).results;
  cacheSet(cache,db,{at:Date.now(),rows:r});return r;
}
// Every message as it runs now. The words of a built-in one that was not changed
// leave out "You are Premium" when it goes to others too.
export async function autoMessages(db,settings){
  const saved=await rows(db),out={};
  for(const [id,d] of Object.entries(AUTO)){
    const r=saved.find(x=>x.id===id)||{},audience=r.audience||d.audience||null;
    const normal=id==="drop-soon"&&audience!=="premium"?d.body.split("\n")[0]:d.body||"";
    out[id]={id,built:true,on:r.is_on!==0,audience,days:r.days||d.days||String(settings?.dropDays||"1,4"),
      time:r.time||d.time||null,before:r.before||d.before||null,body:r.body||normal,normal,since:r.since||null,
      fields:d.fields,changed:!!(r.audience||r.days||r.time||r.before||r.body)};
  }
  out.own=saved.filter(x=>x.id.startsWith("own-")).map(r=>({id:r.id,built:false,on:!!r.is_on,repeat:r.repeat,days:r.days,
    time:r.time,date:r.date,audience:r.audience,body:r.body,since:r.since}));
  return out;
}
const minutes=t=>+t.slice(0,2)*60+ +t.slice(3);
// The moment a day/time message is due: the newest slot that is not older than
// LATE_MS and was not set after it had passed already. null = nothing is due.
export function dueSlot(m,now=new Date(),lateMs=LATE_MS){
  for(const back of [0,1]){
    const day=new Date(now.getTime()+3600e3-back*864e5),date=day.toISOString().slice(0,10);
    if(m.repeat==="once"?m.date!==date:!String(m.days).split(",").includes(String(day.getUTCDay())))continue;
    const at=new Date(Date.parse(date+"T00:00:00Z")+minutes(m.time)*60e3-3600e3);
    if(at<=now&&now-at<lateMs&&(!m.since||sql(at)>=m.since.slice(0,16)))return {at,key:date+"T"+m.time};
  }
  return null;
}
export function fill(body,words){
  return String(body).replace(/\{(n|time|drop)\}/g,(all,k)=>words[k]??all).replace(/(^|\D)1 new contacts/,(all,b)=>b+"1 new contact");
}
const bad=m=>{throw Object.assign(new Error(m),{user:true});};
export async function saveAuto(db,settings,x,now=new Date()){
  const built=Object.hasOwn(AUTO,x.id)?AUTO[x.id]:null,all=await rows(db),old=all.find(r=>r.id===x.id);
  if(!built&&x.id!=="new"&&!(old&&old.id.startsWith("own-")))bad("This message is not there any more.");
  if(built&&x.reset===true){
    await db.prepare("DELETE FROM auto_messages WHERE id=?").bind(x.id).run();cacheDelete(cache,db);return x.id;}
  if(typeof x.on!=="boolean")bad("On or off?");
  const has=f=>built?built.fields.includes(f):f!=="before",r={is_on:x.on?1:0,repeat:null,days:null,time:null,date:null,before:null,audience:null,body:null};
  if(has("body")){
    const b=String(x.body??"").replace(/\r/g,"").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g," ").trim();
    if(!b)bad("Write the message first.");if([...b].length>180)bad("The message is too long: 180 letters at most.");
    r.body=b;
  }
  if(has("audience")){if(!GROUPS.includes(x.audience))bad("Choose who gets it.");r.audience=x.audience;}
  if(has("time")){if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(x.time||"")))bad("Choose the time.");r.time=x.time;}
  if(has("before")){if(![30,60,120,180,360,720,1440].includes(x.before))bad("Choose how long before.");r.before=x.before;}
  if(!built){if(!["daily","weekly","once"].includes(x.repeat))bad("Choose how often.");r.repeat=x.repeat;}
  if(r.repeat==="once"){
    const at=/^\d{4}-\d{2}-\d{2}$/.test(String(x.date||""))?Date.parse(x.date+"T"+r.time+":00Z")-3600e3:NaN;
    if(!Number.isFinite(at)||new Date(at+3600e3).toISOString().slice(0,10)!==x.date)bad("Choose the day.");
    if(x.on&&at<now-60e3)bad("This day and time is over already.");
    r.date=x.date;
  }else if(has("days")){
    const d=r.repeat==="daily"?parseDropDays(ALL_DAYS):parseDropDays(x.days);
    if(!d||!d.length)bad("Pick at least one day.");r.days=d.join(",");
  }
  if(built){ // what is as it always was is not kept: it goes on following the drop days
    const normal=x.id==="drop-soon"&&r.audience!=="premium"?built.body.split("\n")[0]:built.body;
    if(r.body===normal)r.body=null;
    if(r.days===(built.days||String(settings?.dropDays||"1,4")))r.days=null;
    for(const k of ["time","before","audience"])if(r[k]===(built[k]??null))r[k]=null;
  }
  // New days or a new time count from now: nothing goes out at once for a time that is over.
  const was=old||(built?{is_on:1}:null);
  const same=was&&!!was.is_on===x.on&&["repeat","days","time","date","before"].every(k=>(was[k]??null)===r[k]);
  const since=same?was.since??null:sql(now);
  const id=x.id==="new"?"own-"+[...crypto.getRandomValues(new Uint8Array(6))].map(v=>v.toString(16).padStart(2,"0")).join(""):x.id;
  const done=await db.prepare(`INSERT INTO auto_messages (id,is_on,repeat,days,time,date,before,audience,body,since)
      SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10 WHERE ?11=0 OR (SELECT COUNT(*) FROM auto_messages WHERE id LIKE 'own-%')<?12
      ON CONFLICT(id) DO UPDATE SET is_on=excluded.is_on,repeat=excluded.repeat,days=excluded.days,time=excluded.time,
        date=excluded.date,before=excluded.before,audience=excluded.audience,body=excluded.body,since=excluded.since`)
    .bind(id,r.is_on,r.repeat,r.days,r.time,r.date,r.before,r.audience,r.body,since,x.id==="new"?1:0,MAX_OWN).run();
  cacheDelete(cache,db);
  if(!done.meta?.changes)bad("You have "+MAX_OWN+" own messages. Delete one first.");
  return id;
}
export async function deleteAuto(db,id){
  await ensureAuto(db);
  const r=/^own-/.test(String(id))?await db.prepare("DELETE FROM auto_messages WHERE id=?").bind(id).run():null;
  cacheDelete(cache,db);return !!r?.meta?.changes;
}
// When each one went out last and to how many phones, for the Admin.
export async function lastSent(db){
  const {results}=await db.prepare(`SELECT id,sent,MAX(created_at) AS at FROM (SELECT sent,created_at,
      CASE WHEN event_key LIKE 'save-file:%' THEN 'save' WHEN event_key LIKE 'drop-reminder:%' THEN 'drop-soon'
        WHEN event_key LIKE 'drop-live:%' THEN 'drop-live' WHEN event_key LIKE 'premium-drop-digest:%' THEN 'digest'
        WHEN event_key LIKE 'auto:%' THEN substr(event_key,6,instr(substr(event_key,6),':')-1) ELSE 'ads' END AS id
      FROM notify_events WHERE sent>0 AND (event_key LIKE 'save-file:%' OR event_key LIKE 'drop-%' OR event_key LIKE 'premium-drop-digest:%'
        OR event_key LIKE 'auto:%' OR event_key LIKE 'slot%' OR event_key LIKE 'ad-live:%')) GROUP BY id`).all();
  return Object.fromEntries(results.map(r=>[r.id,{at:r.at,sent:r.sent}]));
}
export const isDropDay=(settings,now)=>{const {next}=dropTimesFrom(settings,now);
  return !!next&&new Date(next.getTime()+3600e3).toISOString().slice(0,10)===new Date(now.getTime()+3600e3).toISOString().slice(0,10);};
