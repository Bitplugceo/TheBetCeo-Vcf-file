// What makes Premium worth having (owner 2026-12-27): my views, Premium of
// the day, and a Premium number in the free file at once.
import assert from "node:assert/strict";
import {mockDB,ownerPhone,logIn,sqlTime,validJpegBytes,readPage,openHours} from "./helpers.test.mjs";
import {onRequest as member,countViews,spotlightDay,AT_ONCE_FROM} from "../functions/api/member.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as photo} from "../functions/api/profile-photo.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {dropTimesFrom,OPENED_AT} from "../functions/api/settings.js";

const env={DB:mockDB(),ADMIN_CODE:"73519248"},db=env.DB._db,HOURS=openHours(db);
const ADE="+2348031234567",BOB="+2348039876543",CHI="+2348051112223",DAN="+2348061112223";
const KEY={};
for(const [p,n,c,g] of [[ADE,"Ade","Lagos","male"],[BOB,"Bob","Kano","male"],[CHI,"Chi","Oyo","female"],[DAN,"Dan","Lagos","male"]])
  KEY[p]=await logIn(env,p,{name:n,city:c,gender:g});
const get=async(p,q="",key=KEY[p])=>{const r=await member({request:new Request("https://x/api/member?phone="+encodeURIComponent(p)+q,{headers:key?{"x-device-token":key}:{}}),env});return {status:r.status,...await r.json()};};
const premium=(p,at="2026-12-20 10:00:00")=>db.prepare("INSERT INTO premium (phone,method,activated_at) VALUES (?,'paystack',?)").run(p,at);

// ---- only for who is logged in, as that person ----
for(const key of ["","f".repeat(64),KEY[BOB]]){assert.strictEqual((await get(ADE,"",key)).status,401);}
assert.strictEqual((await member({request:new Request("https://x/api/member?phone=x"),env})).status,400);

// ---- views: hand-counted ----
{
  const settings={dropDays:"1,3,5",dropHourLagos:20},now=Date.parse("2027-01-08T12:00:00Z"); // Friday
  const at=t=>Date.parse(t)/60000,E=(...rows)=>({who:["a","b","c","d",ADE],rows:rows.map(r=>r.length>6?r:r.length>5?[...r,r[5]]:[...r,r[4]+1,r[4]+1])}); // saved one minute after the file
  const me={phone:ADE,city:"Lagos",gender:"male",created_at:"2026-12-29 10:00:00",activated_at:null}; // Tuesday; free drop Wednesday 30 December 19:00 UTC
  const n=(rows,extra={})=>countViews({...me,...extra},E(...rows),settings,now);
  assert.deepStrictEqual(n([]),{thisWeek:0,all:0});
  assert.deepStrictEqual(n([[0,0,"all","all",at("2026-12-30T18:59:00Z")]]),{thisWeek:0,all:0},"before the drop it was not in the free file");
  assert.deepStrictEqual(n([[0,0,"all","all",at("2026-12-30T19:00:00Z")]]),{thisWeek:0,all:1},"in the file, nine days ago");
  assert.deepStrictEqual(n([[0,1,"all","all",at("2026-12-29T11:00:00Z")]]),{thisWeek:0,all:1},"Premium takes it at any time");
  assert.deepStrictEqual(n([[0,0,"all","all",at("2027-01-04T20:00:00Z")],[0,0,"all","all",at("2027-01-06T20:00:00Z")],[1,0,"all","all",at("2027-01-06T20:00:00Z")]]),{thisWeek:2,all:2},"one person counts one time");
  assert.deepStrictEqual(n([[0,0,"all","all",at("2026-12-30T20:00:00Z")],[0,0,"all","all",at("2027-01-06T20:00:00Z")]]),{thisWeek:0,all:1},"who had it before did not get it this week");
  assert.deepStrictEqual(n([[4,1,"all","all",at("2027-01-06T20:00:00Z")]]),{thisWeek:0,all:0},"my own download is no view");
  assert.deepStrictEqual(n([[0,1,"Kano","all",at("2027-01-06T20:00:00Z")],[1,1,"Lagos,Oyo","all",at("2027-01-06T20:00:00Z")],[2,1,"all","female",at("2027-01-06T20:00:00Z")],[3,1,"Lagos","male",at("2027-01-06T20:00:00Z")]]),{thisWeek:2,all:2},"state and gender must fit");
  const only=[[0,1,"all|premium-only","all",at("2027-01-06T20:00:00Z")]];
  assert.strictEqual(n(only).all,0);assert.strictEqual(n(only,{activated_at:"2027-01-05 10:00:00"}).all,1);assert.strictEqual(n(only,{activated_at:"2027-01-07 10:00:00"}).all,0,"not Premium yet at that moment");
  // A file "joined after me": only who joined after that person's moment was in it.
  const late=t=>[[0,1,"all|after "+t,"all",at("2027-01-06T20:00:00Z")]];
  assert.strictEqual(n(late("2026-12-29 09:59:59")).all,1);assert.strictEqual(n(late("2026-12-29 10:00:00")).all,0);assert.strictEqual(n(late("2026-12-28 10:00:00"),{city:"Unknown"}).all,0);
  assert.strictEqual(n([[0,1,"Kano,Lagos|premium-only|after 2026-12-28 10:00:00","all",at("2027-01-06T20:00:00Z")]],{activated_at:"2027-01-05 10:00:00"}).all,1);
  // Only who tapped "I have saved it" counts.
  const v=rows=>countViews(me,E(...rows),settings,now),d5=at("2027-01-05T20:00:00Z");
  assert.deepStrictEqual(v([[0,0,"all","all",d5,0],[1,0,"all","all",d5,d5+3],[1,0,"Lagos","all",d5+9,0]]),{thisWeek:1,all:1});
  assert.deepStrictEqual(v([[0,0,"all","all",at("2026-12-30T20:00:00Z"),d5]]),{thisWeek:1,all:1},"the week goes by the tap");
  assert.deepStrictEqual(v([[0,0,"all","all",d5,d5,0],[1,0,"all","all",d5,d5,d5+9]]),{thisWeek:1,all:2},"counts as saved without a tap: in all, never as this week");
  assert.deepStrictEqual(v([[0,0,"all","all",at("2026-12-31T09:00:00Z")],[0,0,"all","all",d5]]),{thisWeek:0,all:1},"tapped before, taps again for a new file: not new");
  assert.deepStrictEqual([at("2027-01-03T22:59:00Z"),at("2027-01-03T23:00:00Z")].map(t=>v([[0,0,"all","all",at("2026-12-31T09:00:00Z"),t]]).thisWeek),[0,1],"a week starts on Monday in Lagos");
  assert.deepStrictEqual(v([[0,0,"Kano","all",d5,d5+1],[0,0,"all","all",d5,0]]),{thisWeek:0,all:0},"saved a file without me");
  // A Premium number is in the free file from the minute after it became Premium.
  const early=[[0,0,"all","all",at("2026-12-29T15:00:00Z")]];
  assert.strictEqual(n(early).all,0);assert.strictEqual(n(early,{activated_at:"2026-12-29 14:00:00"}).all,1);assert.strictEqual(n(early,{activated_at:"2026-12-29 14:59:30"}).all,0);
  assert.ok(AT_ONCE_FROM>OPENED_AT);
  assert.strictEqual(countViews({...me,created_at:"rubbish"},E(...only),settings,now).all,0);
}
// From the database: a typed amount (cut short) and a file of one person say nothing.
{
  const ev=(p,ip,at,o={})=>db.prepare("INSERT INTO download_events (phone,premium,state,gender,n,created_at,ip_hash,truncated) VALUES (?,?,?,?,?,?,?,?)").run(p,o.premium??1,o.state||"all","all",o.n??100,at,ip,o.cut?1:0);
  assert.deepStrictEqual((await get(BOB)).views,{locked:true},"free: no number, only that it is there");
  premium(ADE);assert.deepStrictEqual((await get(ADE)).views,{thisWeek:0,all:0},"no download was ever made: no error");
  // The list of downloads is made by the first download.
  await contacts({request:new Request("https://x/api/contacts?action=list&phone="+encodeURIComponent(ADE),{headers:{"x-device-token":KEY[ADE]}}),env});
  db.prepare("DELETE FROM download_events").run();db.prepare("UPDATE contacts SET created_at='2026-12-01 10:00:00'").run();
  const EARLY="2026-12-28 19:49:59",LATER="2026-12-28 19:50:00",D=EARLY,all=async()=>(await get(ADE)).views.all;
  ev(DAN,"i4",D,{cut:true});ev(DAN,"i4",D,{n:1});ev(ADE,"i5",D);ev(DAN,"i4",D,{state:"Kano"});
  assert.strictEqual(await all(),0,"cut short, one person, my own, another state");
  ev(BOB,"i1",LATER);ev(BOB,"i1","2026-12-28 20:10:00");assert.strictEqual(await all(),0,"from the button on, a download alone is no save");
  ev(CHI,"i2",EARLY);ev(CHI,"i2","2026-12-20 10:00:00");ev(null,"i3",EARLY);assert.strictEqual(await all(),2,"Chi (two files) and a phone without a number were there before the button: saved");
  const tap=(p,k=KEY[p])=>contacts({request:new Request("https://x/api/contacts",{method:"POST",headers:{"content-type":"application/json","x-device-token":k||""},body:JSON.stringify({action:"file-saved",phone:p})}),env});
  assert.strictEqual((await tap(BOB,"wrong")).status,401);assert.strictEqual(await all(),2);
  assert.strictEqual((await tap(BOB)).status,200);assert.strictEqual((await tap(BOB)).status,200);
  assert.strictEqual(await all(),3,"Bob took two files and tapped twice: one person");
  assert.strictEqual((await get(ADE)).views.thisWeek,1,"only the one who tapped");
  await tap(CHI);assert.strictEqual(await all(),3,"an early one who taps too is still one person");
  assert.deepStrictEqual(Object.keys((await get(ADE)).views).sort(),["all","thisWeek"],"how many only downloaded is for the Admin");
  const free=JSON.stringify(await get(BOB));assert.ok(!/"thisWeek"|"all"/.test(free),"the server does not send the number to a free member");
}
// ---- the business line is gone (owner 2026-12-27): nothing saves it, finds it or shows it ----
{
  assert.strictEqual((await member({request:new Request("https://x/api/member",{method:"POST",headers:{"content-type":"application/json","x-device-token":KEY[ADE]},body:JSON.stringify({phone:ADE,business:"I sell shoes"})}),env})).status,405);
  assert.ok(!/business|members/.test(JSON.stringify(await get(ADE,"&find=shoes"))));
  for(const f of ["index.html","profile.html","admin-panel.html"])assert.ok(!/Find a business|My business|Your business 🛍|find-biz|biz-box|What they sell/.test(readPage(f)),f);
}
// ---- Premium of the day ----
assert.strictEqual(spotlightDay(Date.parse("2026-12-28T06:59:59Z")),"2026-12-27");assert.strictEqual(spotlightDay(Date.parse("2026-12-28T07:00:00Z")),"2026-12-28","8am in Lagos");
{
  const turn=()=>db.prepare("SELECT phone FROM spotlight WHERE day=?").get(spotlightDay())?.phone;
  let s=(await get(BOB)).spotlight;
  assert.deepStrictEqual(s,{name:"Ade ⭐️",phone:ADE,city:"Lagos",photo:"",you:false});assert.strictEqual((await get(ADE)).spotlight.you,true);
  premium(CHI,"2026-12-21 10:00:00");premium(DAN,"2026-12-22 10:00:00");premium(ownerPhone(),"2026-12-01 10:00:00");
  assert.strictEqual((await get(BOB)).spotlight.phone,ADE,"the whole day the same one");
  const order=[];for(let i=0;i<7;i++){ // seven days: everybody gets a turn, then again from the start, never the owner
    db.prepare("UPDATE spotlight SET day=date(day,'-1 day')").run();await get(BOB);order.push(turn());}
  assert.deepStrictEqual(order,[CHI,DAN,ADE,CHI,DAN,ADE,CHI]);
  // Not Premium any more: gone at once, the next one stands there.
  db.prepare("DELETE FROM premium WHERE phone=?").run(CHI);assert.strictEqual((await get(BOB)).spotlight.phone,DAN);
  // Two people open the page at the same moment: one member, not two.
  db.prepare("UPDATE spotlight SET day=date(day,'-1 day')").run();
  const two=await Promise.all([get(BOB),get(ADE),get(DAN)]);assert.strictEqual(new Set(two.map(x=>x.spotlight.phone)).size,1);
  // The picture: everybody who is logged in, that day, that member. Nobody else's.
  const today=turn(),other=today===ADE?DAN:ADE;
  const put=async p=>{const f=new FormData();f.append("phone",p);f.append("photo",new File([validJpegBytes()],"a.jpg",{type:"image/jpeg"}));return (await photo({request:new Request("https://x/api/profile-photo",{method:"POST",headers:{"x-device-token":KEY[p]},body:f}),env})).status;};
  assert.strictEqual(await put(today),200);assert.strictEqual(await put(other),200);
  const see=async(p,head)=>(await photo({request:new Request("https://x/api/profile-photo?phone="+encodeURIComponent(p),{headers:head}),env})).status;
  const bob={cookie:"tbc-device-token="+KEY[BOB]};
  assert.strictEqual(await see(today,bob),200);assert.strictEqual(await see(today,{}),401,"not logged in");assert.strictEqual(await see(other,bob),401,"private");
  assert.ok((await get(BOB)).spotlight.photo);
  // Admin takes one off and sees the next.
  const A=async(b,cookie="")=>admin({request:new Request("https://x/api/admin",{method:"POST",headers:{"content-type":"application/json",...(cookie?{cookie}:{})},body:JSON.stringify(b)}),env});
  assert.strictEqual((await A({action:"spotlight-next"})).status,401);
  const tok=(await (await A({action:"login",code:"73519248"})).json()).token;assert.ok(tok);
  const B=async b=>{const r=await admin({request:new Request("https://x/api/admin",{method:"POST",headers:{"content-type":"application/json","x-admin-token":tok},body:JSON.stringify(b)}),env});return {status:r.status,...await r.json()};};
  assert.strictEqual((await B({action:"spotlight"})).spotlight.phone,today);
  assert.strictEqual((await B({action:"spotlight-next"})).spotlight.phone,other);assert.strictEqual((await get(BOB)).spotlight.phone,other);
  assert.strictEqual((await B({action:"spotlight-next"})).spotlight.phone,today,"who was taken off waits in the line");
  // The owner chooses: now, or for the next turn (owner 2026-12-28).
  const again=today===ADE?DAN:ADE,choose=(phone,when)=>B({action:"spotlight-choose",phone,when}),night=()=>db.prepare("UPDATE spotlight SET day=date(day,'-1 day') WHERE day<>'next' AND day NOT LIKE '% %'").run();
  let r=await choose(again,"now");assert.strictEqual(r.spotlight.phone,again);assert.strictEqual((await get(BOB)).spotlight.phone,again,"at once, for everybody");
  assert.deepStrictEqual(r.members.map(m=>m.phone).sort(),[ADE,DAN].sort(),"every Premium member can be chosen");
  premium(CHI,"2026-12-23 10:00:00");
  r=await choose(again,"next");assert.strictEqual(r.spotlight.phone,again);
  r=await choose(DAN,"next");r=await choose(ADE,"next");assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM spotlight WHERE day='next'").get().n,1,"one choice");
  r=await choose("","next");assert.strictEqual(r.next.chosen,false,"undone: the line decides");
  const byLine=r.next.phone,mine=[ADE,DAN,CHI].find(p=>p!==byLine&&p!==again);
  r=await choose(mine,"next");assert.deepStrictEqual([r.spotlight.phone,r.next.phone,r.next.chosen],[again,mine,true]);
  night();assert.strictEqual((await get(BOB)).spotlight.phone,mine,"8am: the chosen one");
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM spotlight WHERE day='next'").get().n,0,"once only");
  night();assert.strictEqual((await get(BOB)).spotlight.phone,byLine,"then the line goes on");
  for(const [phone,when] of [[BOB,"now"],[BOB,"next"],["123","next"],["","now"],[ADE,"later"],[undefined,"next"]])assert.strictEqual((await choose(phone,when)).status,400,phone+when);
  assert.strictEqual((await get(BOB)).spotlight.phone,byLine,"a wrong choice changes nothing");
  assert.strictEqual((await A({action:"spotlight-choose",phone:ADE,when:"now"})).status,401);
  db.prepare("DELETE FROM premium").run();assert.strictEqual((await get(BOB)).spotlight,null,"no Premium member: no card");
}
// ---- a Premium number is in the free file at once, and never twice ----
{
  const {last,next}=dropTimesFrom(HOURS),drop=last>OPENED_AT?last:OPENED_AT;
  const soon=sqlTime(Math.max(drop.getTime()+60000,Date.now()-60000));
  db.prepare("UPDATE contacts SET created_at=? WHERE phone IN (?,?)").run(sqlTime(drop.getTime()+1000),CHI,DAN);premium(CHI,soon);
  db.prepare("DELETE FROM download_events").run(); // Bob took nothing yet
  const list=async(q="")=>(await (await contacts({request:new Request("https://x/api/contacts?action=list&mode=new&phone="+encodeURIComponent(BOB)+q,{headers:{"x-device-token":KEY[BOB]}}),env})).json());
  const names=j=>j.contacts.map(c=>c.phone).filter(p=>p!==ownerPhone()).sort();
  const first=await list();assert.deepStrictEqual(names(first),[ADE,BOB,CHI].sort(),"Chi is Premium: at once. Dan waits for the drop.");
  const count=await (await contacts({request:new Request("https://x/api/contacts?action=count"),env})).json();
  assert.strictEqual(count.waitingCount,1,"only Dan waits");
  await contacts({request:new Request("https://x/api/contacts",{method:"POST",headers:{"content-type":"application/json","x-device-token":KEY[BOB]},body:JSON.stringify({action:"mark-seen",phone:BOB,phones:first.contacts.map(c=>c.phone),watermark:{filter:"all||all|0",cutoff:first.lastDrop,total:first.total}})}),env});
  assert.deepStrictEqual(names(await list()),[]);
  assert.deepStrictEqual(db.prepare("SELECT contact_phone p FROM download_seen WHERE phone=?").all(BOB).map(x=>x.p),[CHI],"kept by name; the others are held by the drop time");
  // The next drop: Dan is new, Chi is not new a second time.
  const RealDate=Date,shift=next.getTime()+60000-Date.now();
  globalThis.Date=class extends RealDate{constructor(...a){super(...(a.length?a:[RealDate.now()+shift]));}static now(){return RealDate.now()+shift;}};
  try{assert.deepStrictEqual(names(await list()),[DAN]);}finally{globalThis.Date=RealDate;}
}
// ---- the pages say it honestly ----
{
  const page=readPage("index.html"),mine=readPage("profile.html");
  assert.match(page,/Take the screenshot|take the screenshot\.<\/b> It must show your post with its time, and the clock at the top of your phone: <b>10 minutes or more between the two/);
  assert.match(page,/x\.lastModified<opensAt-60000/,"a picture made too early is asked about");
  for(const id of ["premium-top","spot","views"])assert.ok(page.includes('id="'+id+'"'),id);
  assert.match(page,/Premium of the day: for one day, everybody who is logged in sees their name, profile picture, state and WhatsApp button\./);
  assert.match(mine,/id="my-views"/);
  assert.match(page,/" saved your number 🔥"/);assert.doesNotMatch(page,/downloaded your number|downloaded it\./);
}
console.log("member.test.mjs OK");
