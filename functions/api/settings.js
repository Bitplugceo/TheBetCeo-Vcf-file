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
export async function saveSettings(db,patch){
  await ensureSettings(db);
  const cur=await getSettings(db);const next={...cur};
  if(patch.premiumPriceNgn!=null){
    const v=Math.round(+patch.premiumPriceNgn);
    if(!(v>=100&&v<=1000000))throw new Error("Premium price must be ₦100 – ₦1,000,000");
    next.premiumPriceNgn=v;
  }
  if(patch.dropDays!=null){
    const days=[...new Set(String(patch.dropDays).split(/[,\s]+/).map(x=>+x).filter(x=>x>=0&&x<=6))].sort();
    if(!days.length)throw new Error("Pick at least one drop day");
    next.dropDays=days.join(",");
  }
  if(patch.dropHourLagos!=null){
    const v=Math.round(+patch.dropHourLagos);
    if(!(v>=0&&v<=23))throw new Error("Drop hour must be 0–23 (Lagos time)");
    next.dropHourLagos=v;
  }
  for(const k of BOOLS)if(patch[k]!=null)next[k]=!!patch[k];
  if(patch.announcement!=null)next.announcement=String(patch.announcement).replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,200);
  for(const [k,v] of Object.entries(next))
    await db.prepare("INSERT INTO site_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(k,JSON.stringify(v)).run();
  return next;
}
// Drop schedule from settings: days + Lagos hour (UTC = Lagos-1h).
export function dropTimesFrom(settings,now=new Date()){
  const days=String(settings?.dropDays||"1,3,5").split(",").map(x=>+x).filter(x=>x>=0&&x<=6);
  const hourUtc=((Math.round(+settings?.dropHourLagos)||20)+23)%24;
  const drops=[];
  for(let off=-10;off<=10;off++){
    const d=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+off,hourUtc,0,0));
    // Lagos day of that instant = UTC day shifted +1h; at 19:00 UTC it is same calendar day in Lagos.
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
