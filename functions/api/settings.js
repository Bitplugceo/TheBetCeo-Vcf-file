import {ensureOnce,cacheGet,cacheSet,cacheDelete} from "./ensure-cache.js";
// /api/settings — public site settings Diana controls from admin.
// Stored key/value in D1 site_settings; defaults = current live behaviour.
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export const SETTING_DEFAULTS={
  premiumPriceNgn:1000,          // Premium one-time price
  dropDays:"1,4",                // Mon/Thu (Diana 2026-12-28) (JS UTC day numbers, Lagos = UTC+1 same day at 20:00)
  dropHourLagos:20,              // 8pm Lagos
  registrationOpen:true,
  premiumSalesOpen:true,
  taskOpen:true,
  sponsoredOpen:true,
  dropChangedAt:"",              // when days or hour were changed last (set by the server)
  announcement:"",               // optional banner text (empty = none)
  maintenance:false,             // maintenance banner + blocks registration/premium/task/sponsored
};
const BOOLS=["registrationOpen","premiumSalesOpen","taskOpen","sponsoredOpen","maintenance"];
// LOCKED (owner 2026-12-27): there is no launch any more. Downloads are open
// for everybody; everyone saved before this moment is in the free file, who
// joins after it comes with the next normal drop (first one Monday 8pm).
export const OPENED_AT=new Date("2026-12-27T11:04:00Z");
export const releasedAt=last=>last>OPENED_AT?last:OPENED_AT;
const RETIRED=["downloadsOpen","launchAt"]; // an Admin page opened before may still send them
const settingsEnsured=new WeakMap();
export function ensureSettings(db){
  return ensureOnce(settingsEnsured,db,()=>
    db.prepare("CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run());
}
// D1 rows_read emergency (2026-12-26): settings are read by almost every
// endpoint; cache per isolate 30s. saveSettings invalidates immediately,
// so Diana's own save is never stale on the isolate that saved it.
const settingsCache=new WeakMap();
export function invalidateSettings(db){cacheDelete(settingsCache,db);}
export async function getSettings(db){
  const hit=cacheGet(settingsCache,db);
  if(hit&&Date.now()-hit.at<120000)return {...hit.value}; // D1 survival: 120s isolate (save invalidates)
  try{await ensureSettings(db);}catch(e){console.error("getSettings ensure failed (continuing)",e);}
  const {results}=await db.prepare("SELECT key,value FROM site_settings").all();
  const out={...SETTING_DEFAULTS};
  for(const r of results){
    if(!(r.key in SETTING_DEFAULTS))continue;
    let v;try{v=JSON.parse(r.value);}catch(e){continue;}
    // Round-2 113: stored values are validated/clamped on READ exactly as
    // on save — a corrupt/legacy row (negative price, "false" string
    // switch, hour 99, object announcement) falls back per key instead
    // of silently reconfiguring the live site for every consumer.
    const clean=validateSetting(r.key,v);
    if(clean!==undefined)out[r.key]=clean;
  }
  cacheSet(settingsCache,db,{at:Date.now(),value:out});
  return {...out};
}
// Issue 122: empty tokens are dropped BEFORE parsing ("" must never become
// day 0/Sunday) and every token must be a single digit 0-6.
export function parseDropDays(raw){
  const parts=Array.isArray(raw)?raw:String(raw??"").split(/[,\s]+/);
  const days=[];
  for(const part of parts){
    const t=String(part).trim();
    if(t==="")continue;
    if(!/^[0-6]$/.test(t))return null;
    if(!days.includes(+t))days.push(+t);
  }
  return days.sort();
}
function parseBool(v){
  if(v===true||v===1||v==="1"||v==="true")return true;
  if(v===false||v===0||v==="0"||v==="false")return false;
  return null;
}
// Round-2 115: only a real number or a numeric string is a number.
// [] (+[]===0), true, {} and null must never coerce into midnight/₦1.
function strictNumber(v){
  if(typeof v==="number")return Number.isFinite(v)?v:null;
  if(typeof v==="string"&&/^-?\d+(\.\d+)?$/.test(v.trim()))return +v.trim();
  return null;
}
export const ANNOUNCEMENT_MAX=300;
const tidyAnnouncement=v=>v.replace(/\r\n?/g,"\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g," ").replace(/\n\s*\n\s*/g,"\n\n").trim();
const cleanAnnouncement=v=>typeof v==="string"?tidyAnnouncement(v).slice(0,ANNOUNCEMENT_MAX):undefined;
// Validated value for one key, or undefined when the stored value is
// corrupt and the default must stand. Used by getSettings (read path).
function validateSetting(key,v){
  if(key==="premiumPriceNgn"){
    const n=strictNumber(v);
    if(n===null)return undefined;
    const r=Math.round(n);
    return r>=100&&r<=1000000?r:undefined;
  }
  if(key==="dropHourLagos"){
    const n=strictNumber(v);
    if(n===null)return undefined;
    const r=Math.round(n);
    return r>=0&&r<=23?r:undefined;
  }
  if(key==="dropDays"){
    const days=parseDropDays(v);
    return days&&days.length?days.join(","):undefined;
  }
  if(BOOLS.includes(key)){
    const b=parseBool(v);
    return b===null?undefined:b;
  }
  if(key==="announcement")return cleanAnnouncement(v);
  if(key==="dropChangedAt"){const d=new Date(v);return Number.isFinite(d.getTime())?d.toISOString():undefined;}
  return undefined;
}
export async function saveSettings(db,patch){
  // Round-2 115: a null/array/non-object patch is a clean validation
  // error, never a raw TypeError 500.
  if(!patch||typeof patch!=="object"||Array.isArray(patch))
    throw new Error("Settings must be an object");
  // A setting nobody knows is a mistake, and 99.6 is not 100.
  const odd=Object.keys(patch).find(k=>!RETIRED.includes(k)&&(!(k in SETTING_DEFAULTS)||k==="dropChangedAt"));
  if(odd)throw new Error("Unknown setting: "+String(odd).slice(0,40));
  await ensureSettings(db);
  // Round-2 114: validate into ONLY the patched keys and batch-write
  // just those — concurrent disjoint saves (price in one tab,
  // announcement in another) can no longer revert each other from a
  // stale whole-settings snapshot. Same-key races are last-writer-wins.
  const entries={};
  if(patch.premiumPriceNgn!=null){
    const n=strictNumber(patch.premiumPriceNgn);
    const v=Number.isInteger(n)?n:NaN;
    if(!(v>=100&&v<=1000000))throw new Error("Premium price must be ₦100 – ₦1,000,000");
    entries.premiumPriceNgn=v;
  }
  if(patch.dropDays!=null){
    const days=parseDropDays(patch.dropDays);
    if(!days||!days.length)throw new Error("Pick at least one drop day (0=Sunday … 6=Saturday)");
    entries.dropDays=days.join(",");
  }
  if(patch.dropHourLagos!=null){
    // Issue 121: hour 0 (midnight Lagos) is valid — only missing/invalid
    // values fall back, never a stored 0. Round-2 115: []/true/{} reject.
    const n=strictNumber(patch.dropHourLagos);
    const v=Number.isInteger(n)?n:NaN;
    if(!(v>=0&&v<=23))throw new Error("Drop hour must be 0–23 (Lagos time)");
    entries.dropHourLagos=v;
  }
  for(const k of BOOLS)if(patch[k]!=null){
    const b=parseBool(patch[k]);
    if(b===null)throw new Error(k+" must be true or false");
    entries[k]=b;
  }
  if(patch.announcement!=null){
    const a=cleanAnnouncement(patch.announcement);
    if(a===undefined)throw new Error("Announcement must be text");
    if(tidyAnnouncement(patch.announcement).length>ANNOUNCEMENT_MAX) // never cut in the middle of a word without a word
      throw new Error("The announcement is too long: "+ANNOUNCEMENT_MAX+" letters at most.");
    entries.announcement=a;
  }
  // New days or a new hour count from now: no drop is told that only the
  // new days would have had in the past.
  if("dropDays" in entries||"dropHourLagos" in entries){
    const was=await getSettings(db);
    if(["dropDays","dropHourLagos"].some(k=>k in entries&&String(entries[k])!==String(was[k])))
      entries.dropChangedAt=new Date().toISOString();
  }
  // Issue 123: one atomic batch — a failure applies NONE of the patched
  // keys, never a half-new/half-old combination.
  const stmts=Object.entries(entries).map(([k,v])=>
    db.prepare("INSERT INTO site_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(k,JSON.stringify(v)));
  if(stmts.length){
    if(typeof db.batch==="function")await db.batch(stmts);
    else for(const st of stmts)await st.run();
  }
  invalidateSettings(db);
  // Return the re-read truth (includes any concurrent disjoint save).
  return getSettings(db);
}
// Drop schedule from settings: days + Lagos hour (UTC = Lagos-1h).
export function dropTimesFrom(settings,now=new Date()){
  const parsed=parseDropDays(settings?.dropDays??"1,4");
  const days=parsed&&parsed.length?parsed:[1,4];
  const rawHour=strictNumber(settings?.dropHourLagos);
  const hourLagos=rawHour!==null
    ?Math.min(23,Math.max(0,Math.round(rawHour))):20;
  const hourUtc=(hourLagos+23)%24; // 0 Lagos -> 23 UTC previous day; 20 -> 19
  const drops=[];
  for(let off=-10;off<=10;off++){
    const d=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+off,hourUtc,0,0));
    // Lagos day of that instant = UTC day shifted +1h.
    const lagosDay=new Date(d.getTime()+3600000).getUTCDay();
    if(days.includes(lagosDay))drops.push(d);
  }
  drops.sort((a,b)=>a-b);
  const last=[...drops].reverse().find(d=>d<=now)||drops[0];
  const next=drops.find(d=>d>now);
  return {last,next};
}
// Diana 2026-12-28: free open as-is until Mon 20:00 Lagos drop, then
// strict: Mon & Thu 8pm-8am next morning Lagos (12h). Premium never gated.
export const FREE_GATE_FROM=new Date("2026-12-28T19:00:00.000Z");
export function freeDropState(settings,now=new Date()){
  const {last,next}=dropTimesFrom(settings,now);
  if(now<FREE_GATE_FROM)return {open:true,legacy:true,last,next};
  const open=!!last&&now-last>=0&&now-last<12*3600000;
  return {open,legacy:false,last,next};
}
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  if(request.method!=="GET")return json({error:"method not allowed"},405);
  // launchAt: only for a page that was opened before the launch went away;
  // it opens its download button. Nothing on the server reads it.
  try{return json({settings:{...await getSettings(env.DB),launchAt:OPENED_AT.toISOString()}});}
  catch(e){return json({error:"server error"},500);}
}
