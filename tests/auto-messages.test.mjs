// What the site sends by itself, set by the owner: on/off, words, group, days and
// time, own messages, and deleting an old message (owner 2026-12-28).
import assert from "node:assert/strict";
import {mockDB,makePush,readPage,logIn,ownerPhone} from "./helpers.test.mjs";
import {onRequest as contacts,ensureTables} from "../functions/api/contacts.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {notifyTick} from "../functions/api/notify-cron.js";
import {ensureSponsoredTables} from "../functions/api/sponsored.js";
import {autoMessages,saveAuto,dueSlot,fill,AUTO,MAX_OWN} from "../functions/api/auto-messages.js";

// ---- when is it due ----
{
  const T=(iso,m)=>dueSlot({days:"0,1,2,3,4,5,6",time:"18:00",...m},new Date(iso))?.key||null;
  assert.strictEqual(T("2027-01-05T16:59:59Z"),null,"18:00 in Lagos is 17:00Z");
  assert.strictEqual(T("2027-01-05T17:00:00Z"),"2027-01-05T18:00");
  assert.strictEqual(T("2027-01-05T19:59:00Z"),"2027-01-05T18:00","somebody opened the site late");
  assert.strictEqual(T("2027-01-05T20:00:00Z"),null,"3 hours late is too late");
  assert.strictEqual(T("2027-01-06T00:30:00Z",{time:"23:00"}),"2027-01-05T23:00","after midnight it is still yesterday's");
  assert.strictEqual(T("2027-01-05T17:05:00Z",{days:"1"}),null,"a Tuesday is not a Monday");
  assert.strictEqual(T("2027-01-05T17:05:00Z",{days:"2"}),"2027-01-05T18:00");
  assert.strictEqual(T("2027-01-05T17:05:00Z",{repeat:"once",date:"2027-01-05"}),"2027-01-05T18:00");
  assert.strictEqual(T("2027-01-06T17:05:00Z",{repeat:"once",date:"2027-01-05"}),null);
  assert.strictEqual(T("2027-01-05T18:30:00Z",{since:"2027-01-05 18:20:00"}),null,"set at 19:20 for 18:00: from tomorrow on");
  assert.strictEqual(fill("{n} new contacts {x}",{n:1}),"1 new contact {x}");assert.strictEqual(fill("{n} new contacts",{n:21}),"21 new contacts");
}

const push=await makePush(),ADA="+2348031234567",BOB="+2348039876543";
const env={DB:mockDB(),...push.envFields,ADMIN_CODE:"73519248"},db=env.DB._db;
await ensureTables(env.DB);await ensureSponsoredTables(env.DB);
await contacts({request:new Request("https://x/api/contacts?action=count"),env});
const recs={};
for(const [n,p] of [["ada",ADA],["bob",BOB],["owner",ownerPhone()],["out",null]]){
  if(p&&n!=="owner")await logIn(env,p,{name:n});
  recs[n]=await push.receiver();await push.seedSub(env,"https://push.example/"+n,recs[n],p);}
db.prepare("INSERT INTO premium (phone,method) VALUES (?,'test')").run(ADA);
const stub=push.stubFetch();
try{
  const tick=async iso=>{const from=stub.calls.length;const r=await notifyTick(env,new Date(iso));assert.deepStrictEqual(r.errors,[]);
    return stub.calls.slice(from).map(c=>c.url.split("/").pop()).sort();};
  const text=async n=>(await push.decrypt(recs[n],stub.calls.filter(c=>c.url.endsWith("/"+n)).at(-1).body)).body;
  let tok="";
  const A=async b=>{const r=await admin({request:new Request("https://x/api/admin",{method:"POST",headers:{"content-type":"application/json","x-admin-token":tok},body:JSON.stringify(b)}),env});return {status:r.status,...await r.json()};};
  for(const action of ["notes","broadcast-delete","auto-save","auto-delete"])assert.strictEqual((await A({action})).status,401,action+" only for the Admin");
  tok=(await A({action:"login",code:"73519248"})).token;assert.ok(tok);

  // Nothing set: everything is on, as it always was.
  let n=await A({action:"notes"});assert.strictEqual(n.status,200);
  assert.deepStrictEqual(n.auto.map(m=>[m.id,m.on,m.audience,m.days,m.time,m.before,m.changed]),[
    ["save",true,null,"0,1,2,3,4,5,6","10:00",null,false],["drop-soon",true,"premium","1,4",null,60,false],
    ["drop-live",true,"premium","1,4",null,null,false],["digest",true,"premium","1,4","12:00",null,false],["ads",true,null,"1,4",null,null,false]]);
  const get=async id=>(await A({action:"notes"})).auto.find(m=>m.id===id);
  const save=(id,x)=>A({action:"auto-save",item:{id,...x}});

  // What is saved as it was is not kept: the count goes on following the drop days.
  const d=await get("digest");
  assert.strictEqual((await save("digest",{on:true,body:d.body,audience:d.audience,days:d.days,time:d.time})).status,200);
  assert.strictEqual((await get("digest")).changed,false);
  assert.strictEqual((await autoMessages(env.DB,{dropDays:"2"})).digest.days,"2");

  // New file: words, group and how long before (Thursday 2027-01-07, 19:00Z).
  assert.strictEqual((await save("drop-soon",{on:true,body:"File in {time}!",audience:"all",before:180})).status,200);
  assert.deepStrictEqual(await tick("2027-01-07T15:55:00Z").then(x=>x.filter(p=>p==="bob")),[],"3 hours before, not earlier");
  assert.deepStrictEqual(await tick("2027-01-07T16:05:00Z"),["ada","bob","out","owner"]);
  assert.strictEqual(await text("bob"),"File in 3 hours!");
  assert.strictEqual((await save("drop-live",{on:false,body:AUTO["drop-live"].body,audience:"premium"})).status,200);
  assert.deepStrictEqual(await tick("2027-01-07T19:05:00Z"),[],"switched off: silent");
  assert.strictEqual((await save("drop-live",{reset:true})).status,200);
  assert.strictEqual((await get("drop-live")).on,true);
  assert.strictEqual((await save("drop-soon",{on:false,body:"x",audience:"all",before:60})).status,200);

  // The save reminder at another time and only on some days.
  assert.strictEqual((await save("drop-live",{on:false,body:"x",audience:"premium"})).status,200);
  db.prepare("INSERT INTO download_events (phone,premium,state,gender,n,created_at) VALUES (?,0,'all','all',300,'2027-01-12 08:00:00')").run(BOB);
  assert.strictEqual((await save("save",{on:true,body:"Save them now",days:"3,5",time:"16:30"})).status,200);
  assert.deepStrictEqual(await tick("2027-01-12T08:20:00Z"),["bob"],"the first one comes some minutes after the file");
  assert.strictEqual(await text("bob"),"Save them now");
  assert.deepStrictEqual(await tick("2027-01-13T15:20:00Z"),[],"Wednesday before 16:30");
  assert.deepStrictEqual(await tick("2027-01-13T15:31:00Z"),["bob"],"Wednesday 16:31");
  assert.deepStrictEqual(await tick("2027-01-14T15:31:00Z"),[],"not on Thursday");
  assert.strictEqual((await save("save",{on:false,body:"x",days:"3",time:"10:00"})).status,200);
  assert.deepStrictEqual(await tick("2027-01-15T15:31:00Z"),[],"off");
  assert.strictEqual((await save("digest",{on:false,body:"x",audience:"premium",days:"1",time:"12:00"})).status,200);

  // Own messages. The clock of the save is the real one, so the days lie ahead of it.
  const own={on:true,body:"Good morning ☀️",audience:"free",repeat:"weekly",days:"2",time:"09:15",date:""};
  for(const [bad,why] of [[{body:" "},/Write/],[{body:"x".repeat(181)},/too long/],[{audience:"owner"},/who gets it/],[{time:"25:00"},/time/],[{days:""},/one day/],
    [{days:"9"},/one day/],[{repeat:"hourly"},/how often/],[{repeat:"once",date:"2027-02-31"},/Choose the day/],[{repeat:"once",date:"2020-01-01"},/over already/],[{on:"yes"},/On or off/]]){
    const r=await save("new",{...own,...bad});assert.strictEqual(r.status,400,JSON.stringify(bad));assert.match(r.error,why);}
  for(const id of ["own-nothere","toString","__proto__",""])assert.strictEqual((await save(id,own)).status,400,"unknown "+id);
  const made=await save("new",own);assert.strictEqual(made.status,200);assert.match(made.id,/^own-[0-9a-f]{12}$/);
  assert.deepStrictEqual(await tick("2027-01-19T08:10:00Z"),[]);
  assert.deepStrictEqual(await Promise.all([tick("2027-01-19T08:16:00Z"),tick("2027-01-19T08:16:01Z")]).then(()=>stub.calls.at(-1).url.split("/").pop()),"bob");
  assert.strictEqual(await text("bob"),"Good morning ☀️");
  const count=()=>stub.calls.filter(c=>c.url.endsWith("/bob")).length,before=count();
  assert.deepStrictEqual(await tick("2027-01-19T09:00:00Z"),[],"once, also with two runs at the same moment");assert.strictEqual(count(),before);
  assert.deepStrictEqual(await tick("2027-01-20T08:16:00Z"),[],"weekly: not the next day");
  assert.deepStrictEqual(await tick("2027-01-26T08:16:00Z"),["bob"],"the next Tuesday");
  assert.strictEqual((await get(made.id)).last.sent,1);
  await A({action:"settings-save",settings:{maintenance:true}});
  assert.deepStrictEqual(await tick("2027-02-02T08:16:00Z"),[],"the site is paused");
  await A({action:"settings-save",settings:{maintenance:false}});
  const once=await save("new",{...own,repeat:"once",date:"2027-02-03",audience:"premium",body:"One time"});
  assert.deepStrictEqual(await tick("2027-02-03T08:16:00Z"),["ada"]);assert.deepStrictEqual(await tick("2027-02-10T08:16:00Z"),[]);
  assert.strictEqual((await A({action:"auto-delete",id:made.id})).status,200);assert.strictEqual((await A({action:"auto-delete",id:made.id})).status,404);
  assert.deepStrictEqual(await tick("2027-02-09T08:16:00Z"),[],"deleted: never again");
  assert.strictEqual((await A({action:"auto-delete",id:"save"})).status,404,"what the site has built in can only be switched off");
  assert.strictEqual((await A({action:"auto-delete",id:once.id})).status,200);
  const many=await Promise.all(Array.from({length:MAX_OWN+3},()=>saveAuto(env.DB,{},{id:"new",...own}).then(()=>1,e=>{assert.match(e.message,/10 own/);return 0;})));
  assert.strictEqual(many.reduce((a,b)=>a+b),MAX_OWN);
  db.prepare("DELETE FROM auto_messages WHERE id LIKE 'own-%'").run();

  // Deleting an old message takes exactly that one, and nothing the site needs to remember.
  for(const t of ["One","Two"])assert.strictEqual((await A({action:"broadcast-push",text:t,audience:"premium"})).status,200);
  n=await A({action:"notes"});assert.deepStrictEqual(n.messages.map(m=>m.body).sort(),["One","Two"]);
  const events=()=>db.prepare("SELECT COUNT(*) AS n FROM notify_events").get().n,all=events(),calls=stub.calls.length;
  n=await A({action:"broadcast-delete",key:n.messages.find(m=>m.body==="One").key});
  assert.deepStrictEqual(n.messages.map(m=>m.body),["Two"]);assert.strictEqual(events(),all-1);
  const other=db.prepare("SELECT event_key AS k FROM notify_events WHERE event_key LIKE 'drop-%'").get().k;
  for(const key of [other,"",null,"%"])assert.strictEqual((await A({action:"broadcast-delete",key})).status,400);
  assert.strictEqual(events(),all-1);assert.strictEqual(stub.calls.length,calls,"deleting sends nothing");

  // Phones in five groups that add up to all of them.
  db.prepare("UPDATE login_accounts SET app_counted_at='2027-01-01 00:00:00' WHERE phone=?").run(ADA);
  await push.seedSub(env,"https://web.push.apple.com/x",recs.bob,BOB);
  const c=(await A({action:"analytics",fresh:true})).analytics.counts;
  assert.deepStrictEqual([c.pushSubs,c.pushWithApp,c.pushNoAppApple,c.pushNoApp,c.pushOwner,c.pushNobody],[5,1,1,1,1,1]);
}finally{stub.restore();}

// ---- the pages ----
{
  const panel=readPage("admin-panel.html"),page=readPage("index.html");
  for(const id of ["activity-fold","premium-fold"])
    assert.match(panel,new RegExp('<details class="card fold" id="'+id+'"><summary>'),id+" is closed until it is opened by hand");
  assert.match(panel,/for\(const id of \["activity-fold","premium-fold"\]\)\$\(id\)\.open=false;/,"locked: closed again");
  assert.ok(panel.indexOf('id="export-analytics"')<panel.indexOf('id="activity-fold"'),"the export stays outside");
  assert.match(page,/if\(tellNew && "Notification" in window/,"the phone's own note follows the switch too");
}
console.log("auto-messages.test.mjs OK");
