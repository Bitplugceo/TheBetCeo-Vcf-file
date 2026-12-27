// /api/member: what makes Premium ⭐ worth having (owner 2026-12-27).
//  GET ?phone=          -> my views (Premium only), my business line, Premium of the day
//  GET ?phone=&find=x   -> members with a business line; every logged-in person may search
//  POST {phone,business}-> save my business line (Premium only; empty = take it off)
// Only for a phone that is logged in, like every private place.
import {normalizePhone,ensureTables,isPremium,contactName} from "./contacts.js";
import {rateLimited,adminSession} from "./security.js";
import {parseJsonCapped} from "./paystack-init.js";
import {loggedIn,NEED_LOGIN} from "./device-token.js";
import {ensureOnce} from "./ensure-cache.js";
import {getSettings,dropTimesFrom,OPENED_AT} from "./settings.js";
import {notifyUserEvent} from "./verified.js";
const OWNER="+2347069260719";
const isPlainObject=v=>!!v&&typeof v==="object"&&!Array.isArray(v);
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});

const ready=new WeakMap();
export const ensureMember=db=>ensureOnce(ready,db,async d=>{
  await d.prepare("CREATE TABLE IF NOT EXISTS spotlight (day TEXT PRIMARY KEY, phone TEXT NOT NULL)").run();
});

// ---- One line that says what a member sells ----
export const BUSINESS_MAX=60;
export function businessLine(raw){
  const text=String(raw??"").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff<>]/g," ").replace(/\s+/g," ").trim();
  if(!text)return {text:""};
  if([...text].length>BUSINESS_MAX)return {error:"Make it shorter: "+BUSINESS_MAX+" letters or less."};
  if([...text].length<3)return {error:"Write what you sell, e.g. I sell shoes, Lagos."};
  if(/https?:|www\.|wa\.me|t\.me|@|\.(com|ng|net|org|co|me|link|shop|store|dev|app)\b/i.test(text)||/\d(?:[\s().+-]*\d){6}/.test(text))
    return {error:"No links and no numbers here. People reach you with the WhatsApp button."};
  return {text};
}

// ---- Premium of the day: one member each day from 8am, everybody gets a turn ----
export const spotlightDay=(now=Date.now())=>new Date(now-7*3600000).toISOString().slice(0,10); // 8am Lagos = 7am UTC
const TODAY=`SELECT s.phone,c.name,c.city,c.business FROM spotlight s JOIN premium p ON p.phone=s.phone JOIN contacts c ON c.phone=s.phone WHERE s.day=?`;
export async function todaysMember(env,now=Date.now()){
  const db=env.DB,day=spotlightDay(now);
  await ensureTables(db);await ensureMember(db);
  let row=await db.prepare(TODAY).bind(day).first();
  if(row)return row;
  // Nobody yet, or the one of today is not Premium any more: the next in the
  // line is who waited longest (never shown first, then the oldest turn).
  const next=await db.prepare(`SELECT p.phone FROM premium p JOIN contacts c ON c.phone=p.phone
    LEFT JOIN (SELECT phone,MAX(day) AS last FROM spotlight GROUP BY phone) t ON t.phone=p.phone
    WHERE p.phone<>? ORDER BY t.last IS NOT NULL,t.last,p.activated_at,p.phone LIMIT 1`).bind(OWNER).first();
  if(!next)return null;
  const put=await db.prepare(`INSERT INTO spotlight (day,phone) VALUES (?,?) ON CONFLICT(day) DO UPDATE SET phone=excluded.phone
    WHERE NOT EXISTS (SELECT 1 FROM premium WHERE phone=spotlight.phone) RETURNING phone`).bind(day,next.phone).first();
  row=await db.prepare(TODAY).bind(day).first();
  if(put)try{await notifyUserEvent(env,put.phone,"You are Premium of the day ⭐\nYour name and WhatsApp button are at the top of the site until 8am tomorrow.","/",`spotlight:${day}:${put.phone}`);}catch(e){}
  return row;
}
// Only looks, never chooses.
export async function isToday(env,phone){
  await ensureMember(env.DB);
  return (await env.DB.prepare(TODAY).bind(spotlightDay()).first())?.phone===phone;
}
// Admin "Show the next one": today's turn is over, and it counts as a turn.
export async function skipToday(env,now=Date.now()){
  const day=spotlightDay(now);await todaysMember(env,now);
  await env.DB.prepare("UPDATE OR REPLACE spotlight SET day=day||' '||phone WHERE day=?").bind(day).run();
  return await todaysMember(env,now);
}
export async function spotlightView(env,me){
  const m=await todaysMember(env);if(!m)return null;
  const pic=await env.DB.prepare("SELECT updated_at FROM profile_photos WHERE phone=?").bind(m.phone).first().catch(()=>null);
  return {name:contactName(m.name,m.phone,true),phone:m.phone,city:m.city==="Unknown"?"":m.city||"",business:m.business||"",
    photo:pic?String(pic.updated_at||"1"):"",you:m.phone===me};
}

// ---- How many people downloaded a number ----
// download_events says who took which file and when. A number was in a file
// when it fits the file's state and gender and was out at that moment. Every
// person counts ONE time: the first file that held the number (New contacts
// never repeats somebody). A file cut short by a typed amount is left out,
// because nobody can say who was in it. So the count never says too much.
export const AT_ONCE_FROM=new Date("2026-12-27T14:42:00Z"); // from here a Premium number is in the free file at once
const ms=t=>Date.parse(String(t||"").replace(" ","T").replace(/Z?$/,"Z"));
export function countViews(me,events,settings,now=Date.now()){
  const saved=ms(me.created_at),owner=me.phone===OWNER;
  if(!Number.isFinite(saved))return {week:0,all:0};
  const anytime=saved+60000; // the list may be a minute old
  let free=saved<=OPENED_AT.getTime()?anytime:dropTimesFrom(settings,new Date(saved)).next.getTime();
  const prem=ms(me.activated_at);
  if(Number.isFinite(prem))free=Math.min(free,Math.max(prem,AT_ONCE_FROM.getTime(),saved)+60000);
  const first=new Map();
  for(const [w,premium,state,gender,min] of events.rows){
    const at=min*60000,who=events.who[w];
    if(who===me.phone||(!owner&&at<(premium?anytime:free)))continue;
    if(!owner){
      const only=state.endsWith("|premium-only"),st=only?state.slice(0,-13):state;
      if(only&&!(Number.isFinite(prem)&&at>=prem))continue;
      if(st!=="all"&&!st.split(",").includes(me.city))continue;
      if(gender!=="all"&&gender!==me.gender)continue;
    }
    const had=first.get(who);if(had===undefined||at<had)first.set(who,at);
  }
  let week=0;for(const at of first.values())if(at>=now-7*86400000)week++;
  return {week,all:first.size};
}
// One read for everybody, kept one hour: the count does not cost a table
// read per person.
let memo={at:0,rows:null,db:null};
const HOUR=3600000,KEY=()=>new Request("https://agg-cache.thebetceo.internal/downloads-v1");
async function downloads(env,ctx){
  const live=!!env.DB&&!env.DB._db; // test databases are always read fresh
  if(live&&memo.rows&&memo.db===env.DB&&Date.now()-memo.at<HOUR)return memo.rows;
  const cache=live&&typeof caches!=="undefined"?caches.default:null;
  if(cache)try{const r=await cache.match(KEY());if(r){memo={at:Date.now(),rows:await r.json(),db:env.DB};return memo.rows;}}catch(e){}
  // The first file of each person, and everything of the last 40 days: that
  // keeps the list small when the site is old, and the week stays right.
  const {results}=await env.DB.prepare(`WITH e AS (SELECT COALESCE(NULLIF(phone,''),'ip:'||ip_hash) AS who,premium,COALESCE(state,'all') AS state,COALESCE(gender,'all') AS gender,
      CAST(strftime('%s',created_at) AS INTEGER)/60 AS m FROM download_events WHERE COALESCE(truncated,0)=0 AND n>1)
    SELECT who,premium,state,gender,MIN(m) AS m FROM e WHERE who IS NOT NULL GROUP BY who,premium,state,gender,
      CASE WHEN m>CAST(strftime('%s','now','-40 days') AS INTEGER)/60 THEN m ELSE 0 END ORDER BY 5 DESC LIMIT 80000`).all()
    .catch(e=>{if(/no such (table|column)/i.test(String(e?.message||e)))return {results:[]};throw e;});
  const num=new Map(),who=[];
  const rows={who,rows:results.map(r=>{if(!num.has(r.who)){num.set(r.who,who.length);who.push(r.who);}
    return [num.get(r.who),r.premium?1:0,r.state,r.gender,r.m];})};
  if(cache){memo={at:Date.now(),rows,db:env.DB};
    const put=cache.put(KEY(),new Response(JSON.stringify(rows),{headers:{"content-type":"application/json","cache-control":"public, max-age=3600"}})).catch(()=>{});
    if(ctx?.waitUntil)ctx.waitUntil(put);else await put;}
  return rows;
}

const like=q=>"%"+q.replace(/[\\%_]/g,"\\$&")+"%";
export async function onRequest(ctx){
  const {request,env}=ctx;
  if(!env.DB)return json({error:"database not bound yet"},503);
  try{
    const db=env.DB;await ensureTables(db);await ensureMember(db);
    const q=new URL(request.url).searchParams;let body={};
    if(request.method==="POST"){
      const got=await parseJsonCapped(request,4096);if(got.error)return json({error:got.error},got.status);
      if(!isPlainObject(got.body))return json({error:"bad json"},400);body=got.body;
    }else if(request.method!=="GET")return json({error:"method not allowed"},405);
    const phone=normalizePhone(request.method==="POST"?body.phone:q.get("phone")||"");
    if(!phone)return json({error:"bad phone"},400);
    if(!(await loggedIn(db,request,phone,body))&&!(phone===OWNER&&await adminSession(env,request)))return json(NEED_LOGIN,401);
    const premium=await isPremium(db,phone);

    if(request.method==="POST"){
      if(!premium)return json({error:"premium only",message:"The business line is for Premium ⭐ members."},403);
      if(await rateLimited(env,request,"business",300,3600))return json({error:"too many",message:"Too many changes from this connection. Try again later."},429);
      const line=businessLine(body.business);if(line.error)return json({error:"bad line",message:line.error},400);
      const saved=await db.prepare("UPDATE contacts SET business=? WHERE phone=? RETURNING business").bind(line.text||null,phone).first();
      if(!saved)return json({error:"not saved",message:"Save your contact first."},404);
      return json({ok:true,business:saved.business||""});
    }
    if(q.has("find")){
      if(await rateLimited(env,request,"find-business",600,3600))return json({error:"too many",message:"Too many searches from this connection. Try again later."},429);
      const words=(q.get("find")||"").trim().slice(0,40).split(/\s+/).filter(Boolean).slice(0,4);
      const cond=words.map(()=>"AND (c.business LIKE ? ESCAPE '\\' OR c.city LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')").join(" ");
      const {results}=await db.prepare(`SELECT c.name,c.phone,c.city,c.business FROM premium p JOIN contacts c ON c.phone=p.phone
        WHERE c.business IS NOT NULL AND c.business<>'' ${cond} ORDER BY RANDOM() LIMIT 30`).bind(...words.flatMap(w=>[like(w),like(w),like(w)])).all();
      return json({ok:true,members:results.map(c=>({name:contactName(c.name,c.phone,true),phone:c.phone,city:c.city==="Unknown"?"":c.city,business:c.business}))});
    }
    const me=await db.prepare("SELECT c.phone,c.city,c.gender,c.created_at,c.business,p.activated_at FROM contacts c LEFT JOIN premium p ON p.phone=c.phone WHERE c.phone=?").bind(phone).first();
    // A free member hears only that the number is there, never the number.
    const views=!premium?{locked:true}:me?countViews(me,await downloads(env,ctx),await getSettings(db)):{week:0,all:0};
    return json({ok:true,premium,views,business:premium&&me?.business||"",spotlight:await spotlightView(env,phone)});
  }catch(e){console.error("member",e);return json({error:"server error"},500);}
}
