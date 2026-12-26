import assert from "node:assert";
import {DatabaseSync} from "node:sqlite";
import {onRequest as contacts, dropTimes, normalizePhone} from "../functions/api/contacts.js";
import {onRequest as premium} from "../functions/api/premium.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as subscribe} from "../functions/api/subscribe.js";
import {onRequest as webhook} from "../functions/api/paystack-webhook.js";
import {onRequest as psInit} from "../functions/api/paystack-init.js";
function mockDB(){const db=new DatabaseSync(":memory:");
 return {prepare(sql){let args=[];const st={bind(...a){args=a;return st;},
  async run(){const r=db.prepare(sql).run(...args);return{meta:{changes:Number(r.changes)}};},
  async first(){return db.prepare(sql).get(...args)||null;},
  async all(){return{results:db.prepare(sql).all(...args)};}};return st;},_db:db};}
const req=(body,ip="1.1.1.1",headers={},url="https://x/api")=>new Request(url,{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":ip,...headers},body:JSON.stringify(body)});
const get=(url,ip="1.1.1.1")=>new Request(url,{headers:{"cf-connecting-ip":ip}});
const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9",SEND_SECRET:"s3cret",PAYSTACK_SECRET_KEY:"sk_test_x"};
// drop times: Mon 2026-12-28 19:00 UTC = 20:00 Lagos
const {next}=dropTimes(new Date("2026-12-26T10:00:00Z"));
assert.equal(next.toISOString(),"2026-12-28T19:00:00.000Z");
assert.equal(normalizePhone("08031234567"),"+2348031234567");
assert.equal(normalizePhone("+23408031234567"),"+2348031234567");
assert.equal(normalizePhone("123"),"");
// register + gender required + duplicate
let r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.equal(r.status,201);
r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.equal(r.status,409);
r=await contacts({request:req({name:"Bob",phone:"08039876543",city:"Lagos"}),env});
assert.equal(r.status,400); // gender required
// free list all ok, state/gender blocked; new contact not released until drop
r=await contacts({request:get("https://x/api?action=list&state=all"),env});
let j=await r.json(); assert.equal(j.contacts.length,0); assert.equal(j.premium,false);
r=await contacts({request:get("https://x/api?action=list&state=Lagos"),env}); assert.equal(r.status,403);
r=await contacts({request:get("https://x/api?action=list&gender=female"),env}); assert.equal(r.status,403);
// subscribe cannot tag owner number (security-alert hijack)
const sub={endpoint:"https://web.push.apple.com/abc123",keys:{p256dh:"A".repeat(87),auth:"B".repeat(22)},phone:"+2347069260719"};
r=await subscribe({request:req(sub),env}); assert.equal(r.status,201);
let row=env.DB._db.prepare("SELECT phone FROM push_subscriptions").get();
assert.equal(row.phone,null);
r=await subscribe({request:req({...sub,endpoint:"https://evil.example.com/x"}),env});
assert.equal(r.status,400);
// premium request + admin approve -> proof code -> hide/show works
r=await premium({request:req({action:"request",phone:"08031234567"}),env}); assert.equal(r.status,200);
r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"},"9.9.9.9"),env});
const token=(await r.json()).token; assert.ok(token);
r=await admin({request:req({action:"approve",phone:"+2348031234567"},"9.9.9.9",{"x-admin-token":token}),env});
assert.equal(r.status,200);
r=await admin({request:req({action:"list"},"9.9.9.9",{"x-admin-token":token}),env});
j=await r.json(); const proof=j.premium[0].proof_code; assert.match(proof,/^TBC-.{10}$/);
// premium anytime + state + gender
r=await contacts({request:get("https://x/api?action=list&state=Lagos&gender=female&phone=08031234567"),env});
j=await r.json(); assert.equal(j.contacts.length,1); assert.match(j.contacts[0].name,/✅/);
// hide with proof, hidden from list, show again
r=await premium({request:req({phone:"08031234567",action:"hide",code:proof}),env}); assert.equal(r.status,200);
r=await contacts({request:get("https://x/api?action=list&phone=08031234567"),env});
j=await r.json(); assert.equal(j.contacts.length,0);
r=await premium({request:req({phone:"08031234567",action:"show",code:proof}),env}); assert.equal(r.status,200);
// paystack init refuses double-charge for existing premium
r=await psInit({request:req({phone:"08031234567"}),env}); assert.equal(r.status,409);
// webhook: bad currency / no reference ignored, valid activates, duplicate idempotent
async function hook(data){
  const raw=JSON.stringify({event:"charge.success",data});
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(env.PAYSTACK_SECRET_KEY),{name:"HMAC",hash:"SHA-512"},false,["sign"]);
  const sig=[...new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(raw)))].map(b=>b.toString(16).padStart(2,"0")).join("");
  return webhook({request:new Request("https://x/api",{method:"POST",headers:{"x-paystack-signature":sig},body:raw}),env});
}
r=await hook({reference:"r1",amount:100000,currency:"GHS",status:"success",metadata:{phone:"08035550001"}});
j=await r.json(); assert.equal(j.ignored,"wrong currency");
r=await hook({amount:100000,currency:"NGN",status:"success",metadata:{phone:"08035550001"}});
j=await r.json(); assert.equal(j.ignored,"no reference");
r=await hook({reference:"r2",amount:100000,currency:"NGN",status:"success",metadata:{phone:"08035550001"}});
j=await r.json(); assert.equal(j.premium,true);
r=await hook({reference:"r2",amount:100000,currency:"NGN",status:"success",metadata:{phone:"08035550001"}});
j=await r.json(); assert.equal(j.duplicate,true);
// bad signature rejected
r=await webhook({request:new Request("https://x/api",{method:"POST",headers:{"x-paystack-signature":"00"},body:"{}"}),env});
assert.equal(r.status,401);
// code single-use across phones
r=await admin({request:req({action:"make-code"},"9.9.9.9",{"x-admin-token":token}),env});
const code=(await r.json()).code; assert.match(code,/^TBC-.{10}$/);
r=await premium({request:req({phone:"08036660001",code,deviceId:"u1"},"2.2.2.2"),env}); assert.equal(r.status,200);
r=await premium({request:req({phone:"08036660002",code,deviceId:"u2"},"3.3.3.3"),env}); assert.equal(r.status,403);
console.log("audit tests pass");
