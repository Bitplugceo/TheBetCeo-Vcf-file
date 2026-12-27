// What makes Premium worth having (owner 2026-12-27): my views, Premium of
// the day, the business line, and a Premium number in the free file at once.
import assert from "node:assert/strict";
import {mockDB,ownerPhone,logIn,sqlTime,validJpegBytes,readPage} from "./helpers.test.mjs";
import {onRequest as member,businessLine,countViews,spotlightDay,AT_ONCE_FROM} from "../functions/api/member.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as photo} from "../functions/api/profile-photo.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {dropTimesFrom,OPENED_AT} from "../functions/api/settings.js";

const env={DB:mockDB(),ADMIN_CODE:"73519248"},db=env.DB._db;
const ADE="+2348031234567",BOB="+2348039876543",CHI="+2348051112223",DAN="+2348061112223";
const KEY={};
for(const [p,n,c,g] of [[ADE,"Ade","Lagos","male"],[BOB,"Bob","Kano","male"],[CHI,"Chi","Oyo","female"],[DAN,"Dan","Lagos","male"]])
  KEY[p]=await logIn(env,p,{name:n,city:c,gender:g});
const get=async(p,q="",key=KEY[p])=>{const r=await member({request:new Request("https://x/api/member?phone="+encodeURIComponent(p)+q,{headers:key?{"x-device-token":key}:{}}),env});return {status:r.status,...await r.json()};};
const say=async(p,business,key=KEY[p])=>{const r=await member({request:new Request("https://x/api/member",{method:"POST",headers:{"content-type":"application/json",...(key?{"x-device-token":key}:{})},body:JSON.stringify({phone:p,business})}),env});return {status:r.status,...await r.json()};};
const premium=(p,at="2026-12-20 10:00:00")=>db.prepare("INSERT INTO premium (phone,method,activated_at) VALUES (?,'paystack',?)").run(p,at);

// ---- only for who is logged in, as that person ----
for(const key of ["","f".repeat(64),KEY[BOB]]){assert.strictEqual((await get(ADE,"",key)).status,401);assert.strictEqual((await say(ADE,"I sell shoes",key)).status,401);}
assert.strictEqual((await member({request:new Request("https://x/api/member?phone=x"),env})).status,400);

// ---- views: hand-counted ----
{
  const settings={dropDays:"1,3,5",dropHourLagos:20},now=Date.parse("2027-01-08T12:00:00Z"); // Friday
  const at=t=>Date.parse(t)/60000,E=(...rows)=>({who:["a","b","c","d",ADE],rows});
  const me={phone:ADE,city:"Lagos",gender:"male",created_at:"2026-12-29 10:00:00",activated_at:null}; // Tuesday; free drop Wednesday 30 December 19:00 UTC
  const n=(rows,extra={})=>countViews({...me,...extra},E(...rows),settings,now);
  assert.deepStrictEqual(n([]),{week:0,all:0});
  assert.deepStrictEqual(n([[0,0,"all","all",at("2026-12-30T18:59:00Z")]]),{week:0,all:0},"before the drop it was not in the free file");
  assert.deepStrictEqual(n([[0,0,"all","all",at("2026-12-30T19:00:00Z")]]),{week:0,all:1},"in the file, nine days ago");
  assert.deepStrictEqual(n([[0,1,"all","all",at("2026-12-29T11:00:00Z")]]),{week:0,all:1},"Premium takes it at any time");
  assert.deepStrictEqual(n([[0,0,"all","all",at("2027-01-04T20:00:00Z")],[0,0,"all","all",at("2027-01-06T20:00:00Z")],[1,0,"all","all",at("2027-01-06T20:00:00Z")]]),{week:2,all:2},"one person counts one time");
  assert.deepStrictEqual(n([[0,0,"all","all",at("2026-12-30T20:00:00Z")],[0,0,"all","all",at("2027-01-06T20:00:00Z")]]),{week:0,all:1},"who had it before did not get it this week");
  assert.deepStrictEqual(n([[4,1,"all","all",at("2027-01-06T20:00:00Z")]]),{week:0,all:0},"my own download is no view");
  assert.deepStrictEqual(n([[0,1,"Kano","all",at("2027-01-06T20:00:00Z")],[1,1,"Lagos,Oyo","all",at("2027-01-06T20:00:00Z")],[2,1,"all","female",at("2027-01-06T20:00:00Z")],[3,1,"Lagos","male",at("2027-01-06T20:00:00Z")]]),{week:2,all:2},"state and gender must fit");
  const only=[[0,1,"all|premium-only","all",at("2027-01-06T20:00:00Z")]];
  assert.strictEqual(n(only).all,0);assert.strictEqual(n(only,{activated_at:"2027-01-05 10:00:00"}).all,1);assert.strictEqual(n(only,{activated_at:"2027-01-07 10:00:00"}).all,0,"not Premium yet at that moment");
  // A Premium number is in the free file from the minute after it became Premium.
  const early=[[0,0,"all","all",at("2026-12-29T15:00:00Z")]];
  assert.strictEqual(n(early).all,0);assert.strictEqual(n(early,{activated_at:"2026-12-29 14:00:00"}).all,1);assert.strictEqual(n(early,{activated_at:"2026-12-29 14:59:30"}).all,0);
  assert.ok(AT_ONCE_FROM>OPENED_AT);
  assert.strictEqual(countViews({...me,created_at:"rubbish"},E(...only),settings,now).all,0);
}
// From the database: a typed amount (cut short) and a file of one person say nothing.
{
  const ago=d=>sqlTime(Date.now()-d*86400000),ev=(p,ip,d,o={})=>db.prepare("INSERT INTO download_events (phone,premium,state,gender,n,created_at,ip_hash,truncated) VALUES (?,?,?,?,?,?,?,?)").run(p,o.premium??1,o.state||"all","all",o.n??100,ago(d),ip,o.cut?1:0);
  assert.deepStrictEqual((await get(BOB)).views,{locked:true},"free: no number, only that it is there");
  premium(ADE);assert.deepStrictEqual((await get(ADE)).views,{week:0,all:0},"no download was ever made: no error");
  // The list of downloads is made by the first download.
  await contacts({request:new Request("https://x/api/contacts?action=list&phone="+encodeURIComponent(ADE),{headers:{"x-device-token":KEY[ADE]}}),env});
  db.prepare("DELETE FROM download_events").run();db.prepare("UPDATE contacts SET created_at=?").run(ago(30));
  ev(BOB,"i1",2);ev(BOB,"i1",1);ev(CHI,"i2",20);ev(null,"i3",3);ev(DAN,"i4",1,{cut:true});ev(DAN,"i4",1,{n:1});ev(ADE,"i5",1);ev(DAN,"i4",1,{state:"Kano"});
  assert.deepStrictEqual((await get(ADE)).views,{week:2,all:3},"Bob and one phone without a number this week, Chi before");
  const free=JSON.stringify(await get(BOB));assert.ok(!/"week"|"all"/.test(free),"the server does not send the number to a free member");
}
// ---- the business line ----
assert.deepStrictEqual(businessLine("  I sell\n shoes,\u202e  Lagos <b> "),{text:"I sell shoes, Lagos b"});
assert.deepStrictEqual(businessLine("  "),{text:""});assert.deepStrictEqual(businessLine(null),{text:""});
for(const good of ["Shoes 2 for 5,000","Hair & lashes 💅","24/7 data, MTN and Glo","Rice 50kg 78000 naira"])assert.ok(businessLine(good).text,good);
for(const bad of ["ab","x".repeat(61),"see wa.me/abc","www.x","shop.com","me@mail","call 0803 123 4567","08031234567","http://x"])assert.ok(businessLine(bad).error,bad);
assert.strictEqual((await say(BOB,"I sell shoes")).status,403,"Premium only");
assert.strictEqual((await say(ADE,"call 08031234567")).status,400);
assert.deepStrictEqual(await say(ADE,"I sell shoes 100%, Lagos"),{status:200,ok:true,business:"I sell shoes 100%, Lagos"});
assert.strictEqual((await get(ADE)).business,"I sell shoes 100%, Lagos");
// Everybody who is logged in finds it; only members who are Premium now are found.
const found=async q=>(await get(BOB,"&find="+encodeURIComponent(q))).members.map(m=>m.name+"|"+m.phone+"|"+m.business);
const adeRow="Ade ⭐️|"+ADE+"|I sell shoes 100%, Lagos";
for(const q of ["","shoes","LAGOS shoes","ade","100%"])assert.deepStrictEqual(await found(q),[adeRow],"find "+q);
for(const q of ["hair","shoes Kano","100_"])assert.deepStrictEqual(await found(q),[],"find "+q);
assert.strictEqual((await get(BOB,"&find=shoes","")).status,401);
db.prepare("UPDATE contacts SET business='I sell phones' WHERE phone=?").run(BOB);
assert.deepStrictEqual(await found("phones"),[],"not Premium: not found");assert.strictEqual((await get(BOB)).business,"");
// The Premium directory finds and shows it too.
{const r=await contacts({request:new Request("https://x/api/contacts?action=directory&q=shoes&phone="+encodeURIComponent(ADE),{headers:{"x-device-token":KEY[ADE]}}),env});
  assert.deepStrictEqual((await r.json()).members.map(m=>m.business),["I sell shoes 100%, Lagos"]);}
assert.strictEqual((await say(ADE,"")).business,"");assert.deepStrictEqual(await found("shoes"),[]);

// ---- Premium of the day ----
assert.strictEqual(spotlightDay(Date.parse("2026-12-28T06:59:59Z")),"2026-12-27");assert.strictEqual(spotlightDay(Date.parse("2026-12-28T07:00:00Z")),"2026-12-28","8am in Lagos");
{
  const turn=()=>db.prepare("SELECT phone FROM spotlight WHERE day=?").get(spotlightDay())?.phone;
  let s=(await get(BOB)).spotlight;
  assert.deepStrictEqual(s,{name:"Ade ⭐️",phone:ADE,city:"Lagos",business:"",photo:"",you:false});assert.strictEqual((await get(ADE)).spotlight.you,true);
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
  // Admin corrects or removes a business line.
  assert.strictEqual((await B({action:"edit-contact",phone:ADE,business:"I sell bags"})).contact.business,"I sell bags");
  assert.strictEqual((await B({action:"members",query:"Ade"})).members[0].business,"I sell bags");
  assert.strictEqual((await B({action:"edit-contact",phone:ADE,name:"Ade"})).contact.business,"I sell bags","another change leaves it");
  assert.strictEqual((await B({action:"edit-contact",phone:ADE,business:""})).contact.business,null);
  db.prepare("DELETE FROM premium").run();assert.strictEqual((await get(BOB)).spotlight,null,"no Premium member: no card");
}
// ---- a Premium number is in the free file at once, and never twice ----
{
  const {last,next}=dropTimesFrom({dropDays:"1,3,5",dropHourLagos:20}),drop=last>OPENED_AT?last:OPENED_AT;
  const soon=sqlTime(Math.max(drop.getTime()+60000,Date.now()-60000));
  db.prepare("UPDATE contacts SET created_at=? WHERE phone IN (?,?)").run(sqlTime(drop.getTime()+1000),CHI,DAN);premium(CHI,soon);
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
  for(const id of ["premium-top","spot","views","find-biz"])assert.ok(page.includes('id="'+id+'"'),id);
  assert.match(page,/Premium of the day: for one day, everybody who is logged in sees their name, profile picture, state, business line and WhatsApp button/);
  assert.match(mine,/id="biz-open"/);assert.match(mine,/id="my-views"/);
}
console.log("member.test.mjs OK");
