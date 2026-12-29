// /api/member: what makes Premium ⭐ worth having (owner 2026-12-27).
//  GET ?phone=          -> my views (Premium only) and Premium of the day
// Only for a phone that is logged in, like every private place.
import {normalizePhone,ensureTables,ensureDownloadEvents,isPremium,contactName} from "./contacts.js";
import {adminSession} from "./security.js";
import {loggedIn,NEED_LOGIN} from "./device-token.js";
import {ensureOnce} from "./ensure-cache.js";
import {SAVED_SQL} from "./save-reminder.js";
import {getSettings,dropTimesFrom,OPENED_AT} from "./settings.js";
import {notifyUserEvent} from "./verified.js";
const OWNER="+2347069260719";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});

const ready=new WeakMap();
export const ensureMember=db=>ensureOnce(ready,db,async d=>{
  await d.prepare("CREATE TABLE IF NOT EXISTS spotlight (day TEXT PRIMARY KEY, phone TEXT NOT NULL)").run();
});

// ---- Premium of the day: one member each day from 8am, everybody gets a turn ----
export const spotlightDay=(now=Date.now())=>new Date(now-7*3600000).toISOString().slice(0,10); // 8am Lagos = 7am UTC
const TODAY=`SELECT s.phone,c.name,c.city FROM spotlight s JOIN premium p ON p.phone=s.phone JOIN contacts c ON c.phone=s.phone WHERE s.day=?`;
export async function todaysMember(env,now=Date.now()){
  const db=env.DB,day=spotlightDay(now);
  await ensureTables(db);await ensureMember(db);
  let row=await db.prepare(TODAY).bind(day).first();
  if(row)return row;
  // Nobody yet, or the one of today is not Premium any more: the next in the
  // line is who waited longest (never shown first, then the oldest turn).
  const next=await nextInLine(db);
  if(!next)return null;
  const put=await db.prepare(`INSERT INTO spotlight (day,phone) VALUES (?,?) ON CONFLICT(day) DO UPDATE SET phone=excluded.phone
    WHERE NOT EXISTS (SELECT 1 FROM premium WHERE phone=spotlight.phone) RETURNING phone`).bind(day,next.phone).first();
  row=await db.prepare(TODAY).bind(day).first();
  if(put){await db.prepare("DELETE FROM spotlight WHERE day='next' AND phone=?").bind(put.phone).run();await tellThem(env,put.phone,day);}
  return row;
}
const tellThem=async(env,phone,day)=>{try{await notifyUserEvent(env,phone,"You are Premium of the day ⭐\nYour name and WhatsApp button are at the top of the site until 8am tomorrow.","/",`spotlight:${day}:${phone}`);}catch(e){}};
// The line. Row day='next' is the one the owner chose (owner 2026-12-28): that
// person goes first, once, then the line goes on as before.
const nextInLine=async(db,not="")=>await db.prepare(`SELECT p.phone,c.name,n.phone IS NOT NULL AS chosen FROM premium p JOIN contacts c ON c.phone=p.phone
    LEFT JOIN spotlight n ON n.day='next' AND n.phone=p.phone
    LEFT JOIN (SELECT phone,MAX(day) AS last FROM spotlight WHERE day<>'next' GROUP BY phone) t ON t.phone=p.phone
    WHERE (p.phone<>? OR n.phone IS NOT NULL) AND p.phone<>? ORDER BY n.phone IS NULL,t.last IS NOT NULL,t.last,p.activated_at,p.phone LIMIT 1`).bind(OWNER,not).first();
// Admin: put this Premium member on top now, or keep them for the next turn.
// "" as next = no choice, the line decides. False = not a Premium member.
export async function chooseMember(env,phone,when,now=Date.now()){
  const db=env.DB,day=spotlightDay(now),cur=await todaysMember(env,now);
  if(when==="next"&&!phone){await db.prepare("DELETE FROM spotlight WHERE day='next'").run();return true;}
  if(!phone||!await db.prepare("SELECT 1 AS ok FROM premium p JOIN contacts c ON c.phone=p.phone WHERE p.phone=?").bind(phone).first())return false;
  if(when==="next"){await db.prepare("INSERT OR REPLACE INTO spotlight (day,phone) VALUES ('next',?)").bind(phone).run();return true;}
  if(cur?.phone===phone)return true;
  // Who stood there today had a turn, like with "Show the next one".
  await db.batch([
    db.prepare("UPDATE OR REPLACE spotlight SET day=day||' '||phone WHERE day=?").bind(day),
    db.prepare("INSERT OR REPLACE INTO spotlight (day,phone) VALUES (?,?)").bind(day,phone),
    db.prepare("DELETE FROM spotlight WHERE day='next' AND phone=?").bind(phone)]);
  await tellThem(env,phone,day);
  return true;
}
// For the Admin card: today, the next turn, and every Premium member to choose from.
export async function spotlightAdmin(env){
  const today=await spotlightView(env,""),db=env.DB,n=await nextInLine(db,today?today.phone:"");
  const all=(await db.prepare("SELECT p.phone,c.name FROM premium p JOIN contacts c ON c.phone=p.phone ORDER BY c.name COLLATE NOCASE,p.phone").all()).results||[];
  return {spotlight:today,next:n?{name:contactName(n.name,n.phone,true),phone:n.phone,chosen:!!n.chosen}:null,
    members:all.map(m=>({phone:m.phone,name:contactName(m.name,m.phone,true)}))};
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
  return {name:contactName(m.name,m.phone,true),phone:m.phone,city:m.city==="Unknown"?"":m.city||"",
    photo:pic?String(pic.updated_at||"1"):"",you:m.phone===me};
}

// ---- How many people saved a number ----
// LOCKED (owner 2026-12-28): a person counts when they tapped "Yes, I have saved it"
// for a file that held the number, or took such a file before that tap was the count
// (SAVED_SQL), one time, however many files they took. How many only downloaded is
// for the Admin and never sent to a member.
// download_events says who took which file and when. A number was in a file
// when it fits the file's state and gender and was out at that moment. Every
// person counts ONE time. The week goes by the day of the tap. A file cut short by a typed amount is left out,
// because nobody can say who was in it. So the count never says too much.
export const AT_ONCE_FROM=new Date("2026-12-27T14:42:00Z"); // from here a Premium number is in the free file at once
const ms=t=>Date.parse(String(t||"").replace(" ","T").replace(/Z?$/,"Z"));
const weekStart=now=>{const d=new Date(now+3600000);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-(d.getUTCDay()+6)%7)-3600000;}; // Monday 00:00 Lagos, as in the Admin
export function countViews(me,events,settings,now=Date.now()){
  const saved=ms(me.created_at),owner=me.phone===OWNER;
  if(!Number.isFinite(saved))return {thisWeek:0,all:0};
  const anytime=saved+60000; // the list may be a minute old
  let free=saved<=OPENED_AT.getTime()?anytime:dropTimesFrom(settings,new Date(saved)).next.getTime();
  const prem=ms(me.activated_at);
  if(Number.isFinite(prem))free=Math.min(free,Math.max(prem,AT_ONCE_FROM.getTime(),saved)+60000);
  const all=new Set(),first=new Map();
  for(const [w,premium,state,gender,min,said,tapped] of events.rows){
    const at=min*60000,who=events.who[w];
    if(who===me.phone||(!owner&&at<(premium?anytime:free)))continue;
    if(!owner){
      const [st,...marks]=state.split("|"),only=marks.includes("premium-only"),after=marks.find(x=>x.startsWith("after "));
      if(after&&!(me.created_at>after.slice(6)&&me.city!=="Unknown"))continue; // a file of who joined after that moment
      if(only&&!(Number.isFinite(prem)&&at>=prem))continue;
      if(st!=="all"&&!st.split(",").includes(me.city))continue;
      if(gender!=="all"&&gender!==me.gender)continue;
    }
    if(!said)continue;
    all.add(who);if(!tapped)continue;
    const tap=tapped*60000,had=first.get(who);if(had===undefined||tap<had)first.set(who,tap);
  }
  // This week: only real taps, each person in the week of the first one.
  const from=weekStart(now);let thisWeek=0;for(const at of first.values())if(at>=from)thisWeek++;
  return {thisWeek,all:all.size};
}
// One read for everybody, kept one hour: the count does not cost a table
// read per person.
let memo={at:0,rows:null,db:null};
const HOUR=3600000,KEY=()=>new Request("https://agg-cache.thebetceo.internal/downloads-v4");
async function downloads(env,ctx){
  const live=!!env.DB&&!env.DB._db; // test databases are always read fresh
  if(live&&memo.rows&&memo.db===env.DB&&Date.now()-memo.at<HOUR)return memo.rows;
  const cache=live&&typeof caches!=="undefined"?caches.default:null;
  if(cache)try{const r=await cache.match(KEY());if(r){memo={at:Date.now(),rows:await r.json(),db:env.DB};return memo.rows;}}catch(e){}
  // The first file of each person, and everything of the last 40 days: that
  // keeps the list small when the site is old, and the week stays right.
  const {results}=await env.DB.prepare(`WITH e AS (SELECT COALESCE(NULLIF(phone,''),'ip:'||ip_hash) AS who,premium,COALESCE(state,'all') AS state,COALESCE(gender,'all') AS gender,
      CAST(strftime('%s',created_at) AS INTEGER)/60 AS m,CAST(strftime('%s',${SAVED_SQL}) AS INTEGER)/60 AS said,CAST(strftime('%s',saved_at) AS INTEGER)/60 AS tap FROM download_events WHERE COALESCE(truncated,0)=0 AND n>1)
    SELECT who,premium,state,gender,MIN(m) AS m,MIN(said) AS said,MIN(tap) AS tap FROM e WHERE who IS NOT NULL GROUP BY who,premium,state,gender,said IS NULL,
      CASE WHEN m>CAST(strftime('%s','now','-40 days') AS INTEGER)/60 THEN m ELSE 0 END ORDER BY 5 DESC LIMIT 80000`).all()
    .catch(e=>{if(/no such (table|column)/i.test(String(e?.message||e)))return {results:[]};throw e;});
  const num=new Map(),who=[];
  const rows={who,rows:results.map(r=>{if(!num.has(r.who)){num.set(r.who,who.length);who.push(r.who);}
    return [num.get(r.who),r.premium?1:0,r.state,r.gender,r.m,r.said||0,r.tap||0];})};
  if(cache){memo={at:Date.now(),rows,db:env.DB};
    const put=cache.put(KEY(),new Response(JSON.stringify(rows),{headers:{"content-type":"application/json","cache-control":"public, max-age=3600"}})).catch(()=>{});
    if(ctx?.waitUntil)ctx.waitUntil(put);else await put;}
  return rows;
}

// How many people joined after this member did (owner 2026-12-29). The same
// people as in the file after=me; a list the owner put in did not join.
const afterMemo=new Map();
async function joinedAfter(env,me){
  const live=!env.DB._db,hit=live?afterMemo.get(me.phone):null;
  if(hit&&Date.now()-hit.at<300000)return hit.n;
  const n=(await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts WHERE created_at>? AND city<>'Unknown' AND phone NOT IN (?,?)").bind(me.created_at,OWNER,me.phone).first())?.n||0;
  if(afterMemo.size>500)afterMemo.clear();
  afterMemo.set(me.phone,{at:Date.now(),n});return n;
}

export async function onRequest(ctx){
  const {request,env}=ctx;
  if(!env.DB)return json({error:"database not bound yet"},503);
  try{
    const db=env.DB;await ensureTables(db);await ensureMember(db);await ensureDownloadEvents(db);
    if(request.method!=="GET")return json({error:"method not allowed"},405);
    const phone=normalizePhone(new URL(request.url).searchParams.get("phone")||"");
    if(!phone)return json({error:"bad phone"},400);
    if(!(await loggedIn(db,request,phone))&&!(phone===OWNER&&await adminSession(env,request)))return json(NEED_LOGIN,401);
    const premium=await isPremium(db,phone);
    const me=await db.prepare("SELECT c.phone,c.city,c.gender,c.created_at,p.activated_at FROM contacts c LEFT JOIN premium p ON p.phone=c.phone WHERE c.phone=?").bind(phone).first();
    // A free member hears only that the number is there, never the number.
    const views=!premium?{locked:true}:me?countViews(me,await downloads(env,ctx),await getSettings(db)):{thisWeek:0,all:0};
    return json({ok:true,premium,views,...(premium&&me?{after:await joinedAfter(env,me)}:{}),spotlight:await spotlightView(env,phone)});
  }catch(e){console.error("member",e);return json({error:"server error"},500);}
}
