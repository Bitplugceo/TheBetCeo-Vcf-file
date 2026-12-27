import assert from "node:assert/strict";
import {mockDB,ownerPhone} from "./helpers.test.mjs";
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
// Patterned screenshot bytes so content (not just length) can be verified.
const png=(size=600000,seed=7)=>{const b=new Uint8Array(size);
  b.set([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13],0);
  b.set([..."IHDR"].map(c=>c.charCodeAt(0)),12);
  for(let i=16;i<size;i++)b[i]=(i*31+seed)%251;return b;};
const mp4=(size=600000,seed=7)=>{const b=new Uint8Array(size);
  b.set([0,0,0,24],0);b.set([..."ftypisom"].map(c=>c.charCodeAt(0)),4);
  for(let i=12;i<size;i++)b[i]=(i*31+seed)%251;return b;};
let ipN=2;async function upload(file,kind="group",phone="08031234567"){
 const fd=new FormData();fd.append("phone",phone);fd.append("kind",kind);
 for(const x of [].concat(file))fd.append("proof",x);
 return task({request:new Request("https://x/api/task",{method:"POST",
   headers:{"cf-connecting-ip":"2.2.2."+(ipN++)},body:fd}),env});}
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
  env.DB._db.prepare("DELETE FROM task_submissions").run(); }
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
assert.strictEqual(j.status,"pending");const claim=j.claim;
assert.match(claim,/^[0-9a-f]{48}$/,"claim token is 24 random bytes hex");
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
// profile before decision: free, no badge, pending — claim holder only
r=await task({request:new Request("https://x/api/task?phone=08031234567&claim="+claim),env});
j=await r.json();assert.strictEqual(j.status,"pending");assert.strictEqual(j.profile.name,"Ada.TBC");
assert.strictEqual(j.profile.premium,false);assert.strictEqual(j.profile.verified,false);
assert.strictEqual(j.proofCode,null);
// wrong claim: no proof code, task details hidden (158)
r=await task({request:new Request("https://x/api/task?phone=08031234567&claim="+"0".repeat(48)),env});
j=await r.json();
assert.strictEqual(j.proofCode,null,"wrong claim gets no proof code");
assert.strictEqual(j.status,"none","wrong claim cannot see task status");
assert.strictEqual(j.kind,null);
r=await task({request:new Request("https://x/api/task?phone=08031234567"),env});
j=await r.json();assert.strictEqual(j.proofCode,null);assert.strictEqual(j.status,"none");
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
r=await admin({request:req({action:"task-approve",id},{"x-admin-token":token}),env});
j=await r.json();assert.strictEqual(j.premium,true);assert.strictEqual(j.pendingCount,0);
// proof deleted after decision: chunks zero, proof endpoint gone
assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM task_chunks").get().n,0);
r=await admin({request:req({action:"task-proof",id,index:0},{"x-admin-token":token}),env});
assert.ok([404,409,410].includes(r.status),"decided screenshots no longer served");
// profile after: premium, verified badge, proof code only with claim
r=await task({request:new Request("https://x/api/task?phone=08031234567&claim="+claim),env});
j=await r.json();assert.strictEqual(j.status,"approved");assert.strictEqual(j.profile.premium,true);
assert.strictEqual(j.profile.verified,true);assert.match(j.proofCode,/^TBC-.{10}$/);
assert.match(j.badge,/⭐️/);
r=await task({request:new Request("https://x/api/task?phone=08031234567&claim="+"f".repeat(48)),env});
j=await r.json();assert.strictEqual(j.proofCode,null,"wrong claim after approval: no code");
r=await task({request:new Request("https://x/api/task?phone=08031234567"),env});
j=await r.json();assert.strictEqual(j.proofCode,null); // stranger knowing number gets no code
// Priority: verified Ada first in downloaded list even though free Bob
// registered first (mixed population, exact order) (158)
r=await task({request:new Request("https://x/api/task?phone=08031234567&claim="+claim),env});
const phoneKey=(await r.json()).deviceToken;assert.match(phoneKey,/^[0-9a-f]{64}$/);
r=await contacts({request:new Request("https://x/api?action=list&phone=08031234567",
  {headers:{"x-device-token":phoneKey}}),env});
j=await r.json();
assert.deepStrictEqual(j.contacts.map(c=>c.phone),
  [ownerPhone(),"+2348031234567","+2348039876543"],"owner, then verified, then free");
assert.match(j.contacts[1].name,/[^.] ⭐️$/);assert.doesNotMatch(j.contacts[1].name,/✅|TBC/);
assert.match(j.contacts[2].name,/\.TBC$/);assert.doesNotMatch(j.contacts[2].name,/⭐/);
// reject path: chunks deleted, status visible to claim holder only,
// no premium, can re-upload
r=await upload(new File([png(700000,3)],"p.png",{type:"image/png"}),"group","08039876543");
assert.strictEqual(r.status,201);
const bobClaim=(await r.json()).claim;
assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM task_chunks").get().n,2);
r=await admin({request:req({action:"list"},{"x-admin-token":token}),env});
const id2=(await r.json()).taskQueue[0].id;
r=await admin({request:req({action:"task-reject",id:id2},{"x-admin-token":token}),env});
assert.strictEqual((await r.json()).premium,false);
assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM task_chunks").get().n,0,
  "rejected proof chunks deleted (private screenshots not retained)");
assert.strictEqual(env.DB._db.prepare(
  "SELECT status FROM task_submissions WHERE id=?").get(id2).status,"rejected");
r=await task({request:new Request("https://x/api/task?phone=08039876543&claim="+bobClaim),env});
j=await r.json();assert.strictEqual(j.status,"rejected");assert.strictEqual(j.profile.premium,false);
r=await task({request:new Request("https://x/api/task?phone=08039876543"),env});
j=await r.json();assert.strictEqual(j.status,"none","stranger cannot see rejection");
assert.strictEqual(env.DB._db.prepare(
  "SELECT COUNT(*) n FROM premium WHERE phone='+2348039876543'").get().n,0);
// can re-upload after rejection
r=await upload(new File([png()],"p.png",{type:"image/png"}),"group","08039876543");
assert.strictEqual(r.status,201);
// Unregistered number: profile says not registered, no premium granted
// by uploading alone.
{
  const env2={DB:mockDB()};
  const fd=new FormData();fd.append("phone","08037770001");fd.append("kind","group");
  fd.append("proof",new File([png(1000)],"p.png",{type:"image/png"}));
  let rr=await task({request:new Request("https://x/api/task",
    {method:"POST",headers:{"cf-connecting-ip":"3.3.3.3"},body:fd}),env:env2});
  const claim2=(await rr.json()).claim;
  rr=await task({request:new Request(
    "https://x/api/task?phone=08037770001&claim="+claim2),env:env2});
  const j2=await rr.json();
  assert.strictEqual(j2.profile.registered,false,"unregistered profile flagged");
  assert.strictEqual(j2.premium,false,"upload alone grants no premium");
}
// Regression (Diana picture upload): valid proof holder gets code echoed,
// so manual/owner-approved members keep it on device; stranger still null.
{
  const code=env.DB._db.prepare("SELECT code FROM premium_codes WHERE used_by='+2348031234567'").get().code;
  r=await task({request:new Request("https://x/api/task?phone=08031234567",{headers:{"x-proof-code":code}}),env});
  j=await r.json();assert.strictEqual(j.proofCode,code,"valid proof holder: code echoed");
  r=await task({request:new Request("https://x/api/task?phone=08031234567",{headers:{"x-proof-code":"TBC-WRONGWRONG"}}),env});
  j=await r.json();assert.strictEqual(j.proofCode,null,"wrong proof: no code");
}
console.log("task.test.mjs all pass");
