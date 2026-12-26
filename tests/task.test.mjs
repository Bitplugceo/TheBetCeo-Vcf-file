import assert from "node:assert";
import {DatabaseSync} from "node:sqlite";
import {onRequest as task} from "../functions/api/task.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as premium} from "../functions/api/premium.js";
function mockDB(){const db=new DatabaseSync(":memory:");
 const prep=sql=>{let args=[];const st={bind(...a){args=a;return st;},
  async run(){const r=db.prepare(sql).run(...args);return{meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};},
  async first(){return db.prepare(sql).get(...args)||null;},
  async all(){return{results:db.prepare(sql).all(...args)};}};return st;};
 return {prepare:prep,async batch(stmts){const out=[];for(const s of stmts)out.push(await s.run());return out;},_db:db};}
const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
const req=(body,headers={})=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":"1.1.1.1",...headers},body:JSON.stringify(body)});
// register user
let r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.equal(r.status,201);
// fake video rejected (magic bytes), wrong type rejected
const mp4=()=>{const b=new Uint8Array(600000);b.set([0,0,0,24],0);b.set([... "ftypisom"].map(c=>c.charCodeAt(0)),4);return b;};
let ipN=2;async function upload(file,kind="status",phone="08031234567"){
 const fd=new FormData();fd.append("phone",phone);fd.append("kind",kind);fd.append("proof",file);
 return task({request:new Request("https://x/api/task",{method:"POST",headers:{"cf-connecting-ip":"2.2.2."+(ipN++)},body:fd}),env});}
r=await upload(new File([new Uint8Array(100)],"x.mp4",{type:"video/mp4"}));assert.equal(r.status,415);
r=await upload(new File([mp4()],"x.txt",{type:"text/plain"}));assert.equal(r.status,415);
r=await upload(new File([mp4()],"proof.mp4",{type:"video/mp4"}),"bad-kind");assert.equal(r.status,400);
// real upload -> pending + claim; duplicate pending blocked
r=await upload(new File([mp4()],"proof.mp4",{type:"video/mp4"}));
assert.equal(r.status,201);let j=await r.json();assert.equal(j.status,"pending");const claim=j.claim;assert.ok(claim);
r=await upload(new File([mp4()],"proof.mp4",{type:"video/mp4"}));assert.equal(r.status,409);
// profile before decision: free, no badge, pending
r=await task({request:new Request("https://x/api/task?phone=08031234567&claim="+claim),env});
j=await r.json();assert.equal(j.status,"pending");assert.equal(j.profile.name,"Ada.TBC");
assert.equal(j.profile.premium,false);assert.equal(j.profile.verified,false);assert.equal(j.proofCode,null);
// pending badge count includes task
r=await premium({request:new Request("https://x/api/premium?pending=1"),env});
assert.equal((await r.json()).pending,1);
// admin login, queue, watch proof bytes, verify account
r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"}),env});
const token=(await r.json()).token;assert.ok(token);
r=await admin({request:req({action:"list"},{"x-admin-token":token}),env});
j=await r.json();assert.equal(j.taskQueue.length,1);assert.equal(j.taskQueue[0].kind,"status");
const id=j.taskQueue[0].id;
r=await admin({request:req({action:"task-proof",id}),env});assert.equal(r.status,401); // private
r=await admin({request:req({action:"task-proof",id},{"x-admin-token":token}),env});
assert.equal(r.status,200);assert.equal((await r.arrayBuffer()).byteLength,600000);
r=await admin({request:req({action:"task-approve",id},{"x-admin-token":token}),env});
j=await r.json();assert.equal(j.premium,true);assert.equal(j.pendingCount,0);
// proof deleted after decision
assert.equal(env.DB._db.prepare("SELECT COUNT(*) n FROM task_chunks").get().n,0);
// profile after: premium, verified badge, proof code only with claim
r=await task({request:new Request("https://x/api/task?phone=08031234567&claim="+claim),env});
j=await r.json();assert.equal(j.status,"approved");assert.equal(j.profile.premium,true);
assert.equal(j.profile.verified,true);assert.match(j.proofCode,/^TBC-.{10}$/);assert.match(j.badge,/✅/);
r=await task({request:new Request("https://x/api/task?phone=08031234567"),env});
j=await r.json();assert.equal(j.proofCode,null); // stranger knowing number gets no code
// vCard list carries ✅ badge + priority
r=await contacts({request:new Request("https://x/api?action=list&phone=08031234567"),env});
j=await r.json();assert.match(j.contacts[0].name,/✅/);
// reject path
r=await contacts({request:req({name:"Bob",phone:"08039876543",city:"Oyo",gender:"male"}),env});assert.equal(r.status,201);
r=await upload(new File([mp4()],"p.mp4",{type:"video/mp4"}),"group","08039876543");assert.equal(r.status,201);
r=await admin({request:req({action:"list"},{"x-admin-token":token}),env});
const id2=(await r.json()).taskQueue[0].id;
r=await admin({request:req({action:"task-reject",id:id2},{"x-admin-token":token}),env});
assert.equal((await r.json()).premium,false);
r=await task({request:new Request("https://x/api/task?phone=08039876543"),env});
j=await r.json();assert.equal(j.status,"rejected");assert.equal(j.profile.premium,false);
// can re-upload after rejection
r=await upload(new File([mp4()],"p.mp4",{type:"video/mp4"}),"group","08039876543");assert.equal(r.status,201);
console.log("task.test.mjs all pass");
