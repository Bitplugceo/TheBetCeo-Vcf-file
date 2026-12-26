// /api/settings — public site settings Diana controls from admin.
// Stored key/value in D1 site_settings; defaults = current live behaviour.
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export const SETTING_DEFAULTS={
  premiumPriceNgn:1000,          // Premium one-time price
  dropDays:"1,3,5",              // Mon/Wed/Fri (JS UTC day numbers, Lagos = UTC+1 same day at 20:00)
  dropHourLagos:20,              // 8pm Lagos
  registrationOpen:true,
  premiumSalesOpen:true,
  taskOpen:true,
  sponsoredOpen:true,
  announcement:"",               // optional banner text (empty = none)
  maintenance:false,             // maintenance banner + blocks registration/premium/task/sponsored
};
const BOOLS=["registrationOpen","premiumSalesOpen","taskOpen","sponsoredOpen","maintenance"];
export async function ensureSettings(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
}
export async function getSettings(db){
  await ensureSettings(db);
  const {results}=await db.prepare("SELECT key,value FROM site_settings").all();
  const out={...SETTING_DEFAULTS};
  for(const r of results){
    if(!(r.key in SETTING_DEFAULTS))continue;
    try{out[r.key]=JSON.parse(r.value);}catch(e){}
  }
  return out;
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
export async function saveSettings(db,patch){
  await ensureSettings(db);
  const cur=await getSettings(db);const next={...cur};
  if(patch.premiumPriceNgn!=null){
    const v=Math.round(+patch.premiumPriceNgn);
    if(!(v>=100&&v<=1000000))throw new Error("Premium price must be ₦100 – ₦1,000,000");
    next.premiumPriceNgn=v;
  }
  if(patch.dropDays!=null){
    const days=parseDropDays(patch.dropDays);
    if(!days||!days.length)throw new Error("Pick at least one drop day (0=Sunday … 6=Saturday)");
    next.dropDays=days.join(",");
  }
  if(patch.dropHourLagos!=null){
    // Issue 121: hour 0 (midnight Lagos) is valid — only missing/invalid
    // values fall back, never a stored 0.
    if(patch.dropHourLagos===""||typeof patch.dropHourLagos==="boolean"||
       !Number.isFinite(+patch.dropHourLagos))
      throw new Error("Drop hour must be 0–23 (Lagos time)");
    const v=Math.round(+patch.dropHourLagos);
    if(!(v>=0&&v<=23))throw new Error("Drop hour must be 0–23 (Lagos time)");
    next.dropHourLagos=v;
  }
  for(const k of BOOLS)if(patch[k]!=null){
    const b=parseBool(patch[k]);
    if(b===null)throw new Error(k+" must be true or false");
    next[k]=b;
  }
  if(patch.announcement!=null)next.announcement=String(patch.announcement).replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,200);
  // Issue 123: one atomic batch — a failure applies NONE of the keys,
  // never a half-new/half-old combination.
  const stmts=Object.entries(next).map(([k,v])=>
    db.prepare("INSERT INTO site_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(k,JSON.stringify(v)));
  if(typeof db.batch==="function")await db.batch(stmts);
  else for(const st of stmts)await st.run();
  return next;
}
// Drop schedule from settings: days + Lagos hour (UTC = Lagos-1h).
export function dropTimesFrom(settings,now=new Date()){
  const parsed=parseDropDays(settings?.dropDays??"1,3,5");
  const days=parsed&&parsed.length?parsed:[1,3,5];
  const rawHour=settings?.dropHourLagos;
  const hourLagos=(rawHour!=null&&rawHour!==""&&Number.isFinite(+rawHour))
    ?Math.min(23,Math.max(0,Math.round(+rawHour))):20;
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
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  if(request.method!=="GET")return json({error:"method not allowed"},405);
  try{return json({settings:await getSettings(env.DB)});}
  catch(e){return json({error:"server error"},500);}
}
