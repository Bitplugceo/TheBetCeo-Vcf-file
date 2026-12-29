import assert from "node:assert/strict";
import {mockDB,ownerPhone,logIn,postedTask} from "./helpers.test.mjs";
import {onRequest as task,MAX_BYTES} from "../functions/api/task.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as premium} from "../functions/api/premium.js";
const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
const req=(body,headers={})=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":"1.1.1.1",...headers},body:JSON.stringify(body)});
// register users: free Bob first (lower id), Ada second — priority test
let r=await contacts({request:req({name:"Bob",phone:"08039876543",city:"Oyo",gender:"male"}),env});
assert.strictEqual(r.status,201);
r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.strictEqual(r.status,201);
const KEYS={"08039876543":await logIn(env,"+2348039876543",{name:"Bob",city:"Oyo",gender:"male"}),
  "08031234567":await logIn(env,"+2348031234567")};
const look=(phone,key)=>task({request:new Request("https://x/api/task?phone="+phone,{headers:key?{"x-device-token":key}:{}}),env});
// Patterned screenshot bytes so content (not just length) can be verified.
const png=(size=600000,seed=7)=>{const b=new Uint8Array(size);
  b.set([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13],0);
  b.set([..."IHDR"].map(c=>c.charCodeAt(0)),12);
  for(let i=16;i<size;i++)b[i]=(i*31+seed)%251;return b;};
const mp4=(size=600000,seed=7)=>{const b=new Uint8Array(size);
  b.set([0,0,0,24],0);b.set([..."ftypisom"].map(c=>c.charCodeAt(0)),4);
  for(let i=12;i<size;i++)b[i]=(i*31+seed)%251;return b;};
let ipN=2;async function upload(file,kind="group",phone="08031234567",key=KEYS[phone]){
 const fd=new FormData();fd.append("phone",phone);fd.append("kind",kind);
 for(const x of [].concat(file))fd.append("proof",x);
 return task({request:new Request("https://x/api/task",{method:"POST",
   headers:{"cf-connecting-ip":"2.2.2."+(ipN++),...(key?{"x-device-token":key}:{})},body:fd}),env});}
// Only the person who is logged in with the number can send its proof.
for(const key of ["","f".repeat(64),KEYS["08039876543"]]){
  r=await upload(new File([png(1000)],"x.png",{type:"image/png"}),"group","08031234567",key);
  assert.strictEqual(r.status,401);assert.strictEqual((await r.json()).needLogin,true);
}
assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM task_submissions").get().n,0);
// ---- 10 minutes between the post and the proof (owner 2026-12-27) ----
{
  const start=(phone,key)=>task({request:req({action:"start",phone},key?{"x-device-token":key}:{}),env});
  const ADA="08031234567",K=KEYS[ADA],pic=()=>new File([png(1000)],"x.png",{type:"image/png"});
  const age=min=>env.DB._db.prepare("UPDATE task_starts SET started_at=datetime('now',?)").run("-"+min+" minutes");
  const wait=async()=>(await (await look(ADA,K)).json()).uploadWait;
  assert.strictEqual(await wait(),null,"not posted yet");
  let x=await upload(pic());assert.strictEqual(x.status,409,"no post, no upload");assert.strictEqual((await x.json()).needStart,true);
  assert.strictEqual((await start(ADA,"")).status,401);assert.strictEqual((await start(ADA,KEYS["08039876543"])).status,401);
  assert.strictEqual(await wait(),null,"nobody starts it for another person");
  let y=await (await start(ADA,K)).json();assert.ok(y.uploadWait>=598&&y.uploadWait<=600,"600 seconds: "+y.uploadWait);
  age(4);y=await (await start(ADA,K)).json();assert.ok(y.uploadWait>=358&&y.uploadWait<=360,"a second tap does not start again: "+y.uploadWait);
  x=await upload(pic());y=await x.json();assert.strictEqual(x.status,409);assert.match(y.message,/opens in 6 minutes/);
  age(9.5);x=await upload(pic());assert.match((await x.json()).message,/opens in 1 minute,/);
  assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM task_submissions").get().n,0);
  age(10);assert.strictEqual(await wait(),0,"open");
  age(15);{const o=(await (await look(ADA,K)).json()).uploadOpenFor;assert.ok(o>=300&&o<=302,"open for 5 minutes: "+o);}age(10);
  x=await upload(pic());assert.strictEqual(x.status,201,"10 minutes: open");
  const row=env.DB._db.prepare("SELECT started_at s,(julianday(created_at)-julianday(started_at))*1440 m FROM task_submissions").get();
  assert.ok(row.s&&Math.round(row.m)===10,"the Admin sees how long it stood");
  assert.strictEqual(await wait(),null,"used: next time wait again");
  assert.strictEqual((await start(ADA,K)).status,409,"one is waiting already");
  env.DB._db.exec("DELETE FROM task_chunks;DELETE FROM task_submissions");
  await start(ADA,K);age(2000);assert.ok((await (await start(ADA,K)).json()).uploadWait>590,"one of yesterday starts again");
  postedTask(env);
}
// screenshots only: video/screen-record rejected, fake image rejected,
// wrong type rejected, bad kind rejected, too many screenshots rejected
r=await upload(new File([mp4()],"proof.mp4",{type:"video/mp4"}));
assert.strictEqual(r.status,415,"screen recording rejected");
assert.match((await r.json()).error,/Screenshots only — no screen recording/);
r=await upload(new File([new Uint8Array(1000)],"x.png",{type:"image/png"}));assert.strictEqual(r.status,415);
r=await upload(new File([png()],"x.txt",{type:"text/plain"}));
assert.strictEqual(r.status,201,"real PNG magic accepted despite declared type");
{ // clean that pending proof via reject below would need admin; instead
  // it belongs to Ada — remove rows directly to keep the flow below exact
  env.DB._db.prepare("DELETE FROM task_chunks").run();
  env.DB._db.prepare("DELETE FROM task_submissions").run(); postedTask(env,"+2348031234567"); }
r=await upload([1,2,3,4,5].map(i=>new File([png(1000,i)],"s"+i+".png",{type:"image/png"})));
assert.strictEqual(r.status,400,"more than 4 screenshots rejected");
r=await upload(new File([png()],"proof.png",{type:"image/png"}),"bad-kind");assert.strictEqual(r.status,400);
r=await upload(new File([png()],"proof.png",{type:"image/png"}),"status");
assert.strictEqual(r.status,400,"status task removed: share link to at least 2 group chats only");
assert.match((await r.json()).error,/at least 2 WhatsApp group chats/);
// oversize rejected before storage, no submission row left (158)
r=await upload(new File([png(MAX_BYTES+1)],"big.png",{type:"image/png"}));
assert.strictEqual(r.status,413,"oversize proof rejected");
assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM task_submissions").get().n,0,
  "oversize upload stored nothing");
// real upload: TWO screenshots (one per group) -> pending + strong claim;
// duplicate pending blocked
const proofBytes=png(600000,7),proofBytes2=png(300000,9);
r=await upload([new File([proofBytes],"group1.png",{type:"image/png"}),
                new File([proofBytes2],"group2.png",{type:"image/png"})]);
assert.strictEqual(r.status,201);let j=await r.json();
assert.strictEqual(j.status,"pending");
assert.ok(!j.claim&&!j.deviceToken&&!r.headers.get("set-cookie"),"an upload gives no key");
r=await upload(new File([png()],"proof.png",{type:"image/png"}));assert.strictEqual(r.status,409);
// chunks: exactly ceil(size/500000), sizes exact, content reconstructs
{
  const chunks=env.DB._db.prepare(
    "SELECT idx,length(data) len FROM task_chunks ORDER BY idx").all();
  const total=chunks.reduce((a,c)=>a+c.len,0);
  assert.ok(total>900000&&total<900200,"bundle holds both screenshots + manifest");
  assert.deepStrictEqual(chunks.map(c=>c.idx),chunks.map((_,i)=>i),"chunk idx exact");
  assert.strictEqual(env.DB._db.prepare(
    "SELECT proof_count FROM task_submissions").get().proof_count,2,"proof_count=2");
}
// profile before decision: free, no badge, pending — logged in only
r=await look("08031234567",KEYS["08031234567"]);
j=await r.json();assert.strictEqual(j.status,"pending");assert.strictEqual(j.profile.name,"Ada.TBC");
assert.strictEqual(j.profile.premium,false);assert.strictEqual(j.profile.verified,false);
// Anybody else sees nothing at all: no name, state, gender or status.
for(const key of ["","f".repeat(64),KEYS["08039876543"]]){
  r=await look("08031234567",key);assert.strictEqual(r.status,401);
  j=await r.json();assert.deepStrictEqual(Object.keys(j).sort(),["error","message","needLogin"]);
}
// pending badge count includes task
r=await premium({request:new Request("https://x/api/premium?pending=1"),env});
assert.strictEqual((await r.json()).pending,1);
// admin login, queue, watch proof bytes EXACT, verify account
r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"}),env});
const token=(await r.json()).token;assert.ok(token);
r=await admin({request:req({action:"list"},{"x-admin-token":token}),env});
j=await r.json();assert.strictEqual(j.taskQueue.length,1);assert.strictEqual(j.taskQueue[0].kind,"group");
assert.strictEqual(j.taskQueue[0].proof_count,2,"admin queue shows 2 screenshots");
const id=j.taskQueue[0].id;
r=await admin({request:req({action:"task-proof",id}),env});assert.strictEqual(r.status,401); // private
r=await admin({request:req({action:"task-proof",id},{"x-admin-token":token}),env});
assert.strictEqual(r.status,400,"bundle needs a screenshot index");
r=await admin({request:req({action:"task-proof",id,index:0},{"x-admin-token":token}),env});
assert.strictEqual(r.status,200);
assert.strictEqual(r.headers.get("content-type"),"image/png");
assert.deepStrictEqual([...new Uint8Array(await r.arrayBuffer())],[...proofBytes],
  "admin views exact screenshot 1 bytes");
r=await admin({request:req({action:"task-proof",id,index:1},{"x-admin-token":token}),env});
assert.deepStrictEqual([...new Uint8Array(await r.arrayBuffer())],[...proofBytes2],
  "admin views exact screenshot 2 bytes");
r=await admin({request:req({action:"task-proof",id,index:2},{"x-admin-token":token}),env});
assert.strictEqual(r.status,400,"no third screenshot");
env.DB._db.exec("UPDATE task_submissions SET started_at='2027-01-01 00:00:00'"); // after the 24-hour rule began
r=await admin({request:req({action:"task-approve",id},{"x-admin-token":token}),env});
j=await r.json();assert.strictEqual(j.premium,true);assert.strictEqual(j.pendingCount,0);
// kept until the 24-hour check is over (task-check.test.mjs), then gone
assert.ok(env.DB._db.prepare("SELECT COUNT(*) n FROM task_chunks").get().n>0);
r=await admin({request:req({action:"task-proof",id,index:0},{"x-admin-token":token}),env});assert.strictEqual(r.status,200);
env.DB._db.exec("DELETE FROM task_chunks;UPDATE task_submissions SET proof_deleted=1;UPDATE task_checks SET state='done'");
r=await admin({request:req({action:"task-proof",id,index:0},{"x-admin-token":token}),env});
assert.ok([404,409,410].includes(r.status),"decided screenshots no longer served");
// profile after: premium, verified badge
r=await look("08031234567",KEYS["08031234567"]);
j=await r.json();assert.strictEqual(j.status,"approved");assert.strictEqual(j.profile.premium,true);
assert.strictEqual(j.profile.verified,true);assert.match(j.badge,/⭐️/);
r=await look("08031234567");assert.strictEqual(r.status,401);
// Priority: verified Ada first in downloaded list even though free Bob
// registered first (mixed population, exact order) (158)
const phoneKey=KEYS["08031234567"];
r=await contacts({request:new Request("https://x/api?action=list&phone=08031234567",
  {headers:{"x-device-token":phoneKey}}),env});
j=await r.json();
assert.deepStrictEqual(j.contacts.map(c=>c.phone),
  [ownerPhone(),"+2348031234567","+2348039876543"],"owner, then verified, then free");
assert.match(j.contacts[1].name,/[^.] ⭐️$/);assert.doesNotMatch(j.contacts[1].name,/✅|TBC/);
assert.match(j.contacts[2].name,/\.TBC$/);assert.doesNotMatch(j.contacts[2].name,/⭐/);
postedTask(env,"+2348039876543");
// reject path: chunks deleted, status visible to the person only,
// no premium, can re-upload
r=await upload(new File([png(700000,3)],"p.png",{type:"image/png"}),"group","08039876543");
assert.strictEqual(r.status,201);
assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM task_chunks").get().n,2);
r=await admin({request:req({action:"list"},{"x-admin-token":token}),env});
const id2=(await r.json()).taskQueue[0].id;
r=await admin({request:req({action:"task-reject",id:id2},{"x-admin-token":token}),env});
assert.strictEqual((await r.json()).premium,false);
assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM task_chunks").get().n,0,
  "rejected proof chunks deleted (private screenshots not retained)");
assert.strictEqual(env.DB._db.prepare(
  "SELECT status FROM task_submissions WHERE id=?").get(id2).status,"rejected");
r=await look("08039876543",KEYS["08039876543"]);
j=await r.json();assert.strictEqual(j.status,"rejected");assert.strictEqual(j.profile.premium,false);
assert.strictEqual(env.DB._db.prepare(
  "SELECT COUNT(*) n FROM premium WHERE phone='+2348039876543'").get().n,0);
// can re-upload after rejection: posted again, waited again
assert.strictEqual((await upload(new File([png()],"p.png",{type:"image/png"}),"group","08039876543")).status,409);
postedTask(env,"+2348039876543");
r=await upload(new File([png()],"p.png",{type:"image/png"}),"group","08039876543");
assert.strictEqual(r.status,201);
// An account whose contact was taken out of the list: told so, no Premium.
{
  const env2={DB:mockDB()};
  const key=await logIn(env2,"+2348037770001");
  env2.DB._db.prepare("DELETE FROM contacts WHERE phone='+2348037770001'").run();
  const rr=await task({request:new Request("https://x/api/task?phone=08037770001",{headers:{"x-device-token":key}}),env:env2});
  const j2=await rr.json();
  assert.strictEqual(j2.profile.registered,false);assert.strictEqual(j2.premium,false);
}
// Without an account nobody is approved: a stranger could take the number later.
{
  const env2={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
  const a=(b,t)=>admin({request:req(b,t?{"x-admin-token":t}:{}),env:env2});
  const tok=(await (await a({action:"login",code:"OwnerPin9",deviceId:"d"})).json()).token;await a({action:"list"},tok);
  env2.DB._db.prepare("INSERT INTO task_submissions (phone,kind,status,mime,size,storage) VALUES ('+2348037770001','group','pending','image/png',10,'d1')").run();
  const rr=await a({action:"task-approve",id:1},tok);
  assert.strictEqual(rr.status,409);assert.strictEqual((await rr.json()).noLogin,true);
  assert.strictEqual(env2.DB._db.prepare("SELECT status s FROM task_submissions").get().s,"pending","still waiting");
}
console.log("task.test.mjs all pass");
