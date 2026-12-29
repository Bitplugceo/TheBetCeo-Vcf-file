import assert from "node:assert/strict";
import {mockDB,ownerPhone,sqlTime,makePush,validPngBytes,readPage,logIn,openHours} from "./helpers.test.mjs";
import {onRequest as contacts, dropTimes, normalizePhone} from "../functions/api/contacts.js";
import {onRequest as premium} from "../functions/api/premium.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as subscribe} from "../functions/api/subscribe.js";
import {onRequest as webhook} from "../functions/api/paystack-webhook.js";
import {onRequest as psInit} from "../functions/api/paystack-init.js";
import {saveSettings} from "../functions/api/settings.js";
const req=(body,ip="1.1.1.1",headers={},url="https://x/api")=>new Request(url,{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":ip,...headers},body:JSON.stringify(body)});
const get=(url,ip="1.1.1.1")=>new Request(url,{headers:{"cf-connecting-ip":ip}});
const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9",SEND_SECRET:"s3cret",PAYSTACK_SECRET_KEY:"sk_test_x"};openHours(env.DB._db);
// drop times: Mon 2026-12-28 19:00 UTC = 20:00 Lagos
const {next,last}=dropTimes(new Date("2026-12-26T10:00:00Z"));
assert.strictEqual(next.toISOString(),"2026-12-28T19:00:00.000Z");
assert.strictEqual(last.toISOString(),"2026-12-24T19:00:00.000Z");
// Round-2 issue 146: the drop INSTANT itself is released (last), not
// still waiting (next) — asserted at exactly 19:00:00Z on a drop day
// (Mon 2026-12-28 20:00 Lagos) and one second before/after, for the
// fixed schedule and custom dropTimesFrom schedules incl. hour 0.
{
  const {dropTimesFrom}=await import("../functions/api/settings.js");
  const at=(iso)=>dropTimes(new Date(iso));
  let d=at("2026-12-28T18:59:59Z");
  assert.strictEqual(d.last.toISOString(),"2026-12-24T19:00:00.000Z",
    "1s before drop: last is Thursday");
  assert.strictEqual(d.next.toISOString(),"2026-12-28T19:00:00.000Z",
    "1s before drop: next is the imminent Monday drop");
  d=at("2026-12-28T19:00:00Z");
  assert.strictEqual(d.last.toISOString(),"2026-12-28T19:00:00.000Z",
    "at the drop instant: released (last = now)");
  assert.strictEqual(d.next.toISOString(),"2026-12-31T19:00:00.000Z",
    "at the drop instant: next is Thursday");
  d=at("2026-12-28T19:00:01Z");
  assert.strictEqual(d.last.toISOString(),"2026-12-28T19:00:00.000Z",
    "1s after drop: last is the Monday drop");
  assert.strictEqual(d.next.toISOString(),"2026-12-31T19:00:00.000Z");
  const custom=(settings,iso)=>dropTimesFrom(settings,new Date(iso));
  // Custom Tue/Thu 21:00 Lagos = 20:00 UTC.
  let c=custom({dropDays:"2,4",dropHourLagos:21},"2026-12-29T19:59:59Z");
  assert.strictEqual(c.next.toISOString(),"2026-12-29T20:00:00.000Z");
  assert.strictEqual(c.last.toISOString(),"2026-12-24T20:00:00.000Z");
  c=custom({dropDays:"2,4",dropHourLagos:21},"2026-12-29T20:00:00Z");
  assert.strictEqual(c.last.toISOString(),"2026-12-29T20:00:00.000Z",
    "custom schedule: instant itself released");
  assert.strictEqual(c.next.toISOString(),"2026-12-31T20:00:00.000Z");
  c=custom({dropDays:"2,4",dropHourLagos:21},"2026-12-29T20:00:01Z");
  assert.strictEqual(c.last.toISOString(),"2026-12-29T20:00:00.000Z");
  // Hour 0 Lagos (midnight) Monday = Sunday 23:00 UTC.
  c=custom({dropDays:"1",dropHourLagos:0},"2026-12-27T22:59:59Z");
  assert.strictEqual(c.next.toISOString(),"2026-12-27T23:00:00.000Z",
    "hour-0 drop is 23:00 UTC the day before (Lagos Monday)");
  assert.strictEqual(c.last.toISOString(),"2026-12-20T23:00:00.000Z");
  c=custom({dropDays:"1",dropHourLagos:0},"2026-12-27T23:00:00Z");
  assert.strictEqual(c.last.toISOString(),"2026-12-27T23:00:00.000Z",
    "hour-0 instant itself released");
  assert.strictEqual(c.next.toISOString(),"2027-01-03T23:00:00.000Z");
  c=custom({dropDays:"1",dropHourLagos:0},"2026-12-27T23:00:01Z");
  assert.strictEqual(c.last.toISOString(),"2026-12-27T23:00:00.000Z");
}
assert.strictEqual(normalizePhone("08031234567"),"+2348031234567");
assert.strictEqual(normalizePhone("+23408031234567"),"+2348031234567");
assert.strictEqual(normalizePhone("123"),"");
// register + gender required + duplicate
let r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.strictEqual(r.status,201);const adaDevice=await logIn(env,"+2348031234567",{ip:"10.0.0.1"});const adaGet=url=>new Request(url,{headers:{"cf-connecting-ip":"1.1.1.1","x-device-token":adaDevice}});
r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.strictEqual(r.status,409);
r=await contacts({request:req({name:"Bob",phone:"08039876543",city:"Lagos"}),env});
assert.strictEqual(r.status,400); // gender required
// nobody gets a file without a login
for(const q of ["state=all","state=Lagos","gender=female"]){
  r=await contacts({request:get("https://x/api?action=list&"+q),env});assert.strictEqual(r.status,401);
  const n=await r.json();assert.strictEqual(n.needLogin,true);assert.strictEqual(n.contacts,undefined);}
// free list all ok, state/gender blocked; new contact not released until drop
r=await contacts({request:adaGet("https://x/api?action=list&state=all&phone=08031234567"),env});
let j=await r.json(); assert.deepStrictEqual(j.contacts.map(c=>c.name),["TheBetCeo . OWNER ⭐️"],"before a drop only the owner is in the file"); assert.strictEqual(j.premium,false);
r=await contacts({request:adaGet("https://x/api?action=list&state=Lagos&phone=08031234567"),env}); assert.strictEqual(r.status,403);
r=await contacts({request:adaGet("https://x/api?action=list&gender=female&phone=08031234567"),env}); assert.strictEqual(r.status,403);
// subscribe cannot tag owner number (security-alert hijack), even with a
// claimed proof; unproven normal number stays anonymous too.
const pushKeys=await (await makePush()).receiver();
const sub={endpoint:"https://web.push.apple.com/abc123",
  keys:{p256dh:pushKeys.p256dh,auth:pushKeys.authB64},phone:ownerPhone()};
r=await subscribe({request:req(sub),env}); assert.strictEqual(r.status,201);
let row=env.DB._db.prepare("SELECT phone FROM push_subscriptions WHERE endpoint=?").get(sub.endpoint);
assert.strictEqual(row.phone,null,"owner number never tagged via public subscribe");
r=await subscribe({request:req({...sub,endpoint:"https://web.push.apple.com/def456",phone:"+2348031234567"}),env});
assert.strictEqual(r.status,201);
row=env.DB._db.prepare("SELECT phone FROM push_subscriptions WHERE endpoint LIKE '%def456'").get();
assert.strictEqual(row.phone,null,"unproven normal number not tagged");
r=await subscribe({request:req({...sub,endpoint:"https://evil.example.com/x"}),env});
assert.strictEqual(r.status,400);
// premium request: NO receipt = no queue (Diana 2026-12-26: nobody
// requests verification without paying or doing the task)
r=await premium({request:req({action:"request",phone:"08031234567",deviceToken:adaDevice}),env});
assert.strictEqual(r.status,400,"request without receipt refused");
assert.strictEqual(env.DB._db.prepare(
  "SELECT COUNT(*) AS n FROM premium_requests WHERE phone='+2348031234567'").get().n,0,
  "no queue row without receipt");
// a receipt from a phone that is not logged in is refused
{const fd=new FormData();fd.append("action","request");fd.append("phone","08031234567");
 fd.append("proof",new Blob([validPngBytes()],{type:"image/png"}),"receipt.png");
 r=await premium({request:new Request("https://x/api/premium",{method:"POST",headers:{"cf-connecting-ip":"1.1.1.1"},body:fd}),env});
 assert.strictEqual(r.status,401);
 assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) AS n FROM premium_requests").get().n,0);}
// with receipt screenshot -> queued + admin can view it, then approve
{const fd=new FormData();fd.append("action","request");fd.append("phone","08031234567");
 fd.append("proof",new Blob([validPngBytes()],{type:"image/png"}),"receipt.png");
 r=await premium({request:new Request("https://x/api/premium",{method:"POST",headers:{"cf-connecting-ip":"1.1.1.1","x-device-token":adaDevice},body:fd}),env});
 assert.strictEqual(r.status,200,"request with receipt queued");}
r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"},"9.9.9.9"),env});
const token=(await r.json()).token; assert.ok(token);
r=await admin({request:req({action:"approve",phone:"+2348031234567"},"9.9.9.9",{"x-admin-token":token}),env});
assert.strictEqual(r.status,200);
// 144: reread the effect, not just the response
row=env.DB._db.prepare("SELECT method FROM premium WHERE phone='+2348031234567'").get();
assert.ok(row,"approve actually created the premium row");
assert.strictEqual(env.DB._db.prepare(
  "SELECT status FROM premium_requests WHERE phone='+2348031234567'").get().status,
  "approved","request marked approved");
r=await premium({request:adaGet("https://x/api/premium?phone=08031234567"),env});
j=await r.json();assert.strictEqual(j.premium,true);assert.ok(!("hidden" in j));
r=await admin({request:req({action:"list"},"9.9.9.9",{"x-admin-token":token}),env});
j=await r.json(); const proof=j.premium[0].proof_code; assert.match(proof,/^TBC-.{10}$/);
// a push from the phone that is logged in is stored (144)
r=await subscribe({request:req({...sub,endpoint:"https://web.push.apple.com/ghi789",
  phone:"+2348031234567",deviceToken:adaDevice}),env});
assert.strictEqual(r.status,201);
row=env.DB._db.prepare("SELECT phone FROM push_subscriptions WHERE endpoint LIKE '%ghi789'").get();
assert.strictEqual(row.phone,"+2348031234567","proven normal number is tagged");
// premium anytime + state + gender
r=await contacts({request:adaGet("https://x/api?action=list&state=Lagos&gender=female&phone=08031234567"),env});
j=await r.json(); assert.strictEqual(j.contacts.length,2);assert.strictEqual(j.contacts[0].name,"TheBetCeo . OWNER ⭐️");assert.strictEqual(j.contacts[1].name,"Ada ⭐️");
// LOCKED (owner 2026-12-27): nobody hides a number by themselves any more
for(const action of ["hide","show"]){
  r=await premium({request:req({phone:"08031234567",action,deviceToken:adaDevice}),env});assert.strictEqual(r.status,400,action+" is gone");}
r=await contacts({request:adaGet("https://x/api?action=list&phone=08031234567"),env});
j=await r.json();
assert.ok(j.contacts.some(c=>c.phone==="+2348031234567"),"the number is still in the file");
r=await premium({request:adaGet("https://x/api/premium?phone=08031234567"),env});
assert.ok(!("hidden" in await r.json()));

// ---- 145: Paystack init amount/reference/metadata + underpayment ----
await saveSettings(env.DB,{premiumPriceNgn:1500});
const initCalls=[];
const realFetch=globalThis.fetch;
globalThis.fetch=async(url,opts={})=>{
  initCalls.push({url:String(url),headers:opts.headers,body:JSON.parse(opts.body)});
  return new Response(JSON.stringify({status:true,data:{
    authorization_url:"https://checkout.paystack.com/test"+initCalls.length,
    reference:"ref-init-"+initCalls.length}}),
    {status:200,headers:{"content-type":"application/json"}});
};
try{
  // existing premium refused, and no Paystack call is made
  r=await psInit({request:req({phone:"08031234567",deviceToken:adaDevice}),env}); assert.strictEqual(r.status,409);
  assert.strictEqual(initCalls.length,0,"no init call for existing premium");
  // new buyer: amount is the SETTINGS price in kobo, metadata exact
  r=await psInit({request:req({phone:"08035550001"}),env});
  assert.strictEqual(r.status,401,"paying needs the login too");assert.strictEqual(initCalls.length,0);
  r=await psInit({request:req({phone:"08035550001",deviceToken:await logIn(env,"+2348035550001",{ip:"10.0.0.2"})}),env});
  assert.strictEqual(r.status,200);
  j=await r.json();assert.strictEqual(j.reference,"ref-init-1");
  assert.strictEqual(initCalls.length,1);
  assert.strictEqual(initCalls[0].url,"https://api.paystack.co/transaction/initialize");
  assert.strictEqual(initCalls[0].headers.authorization,"Bearer sk_test_x");
  assert.strictEqual(initCalls[0].body.amount,150000,"init charges settings price ₦1,500");
  assert.strictEqual(initCalls[0].body.currency,"NGN");
  assert.strictEqual(initCalls[0].body.metadata.phone,"+2348035550001");
  assert.match(initCalls[0].body.metadata.purpose,/Premium/);
  // sponsored purpose: amount is the ad price, adId in metadata
  env.DB._db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348039876543','test')").run();
  const adId=Number(env.DB._db.prepare(
    `INSERT INTO sponsored_ads (phone,business,ad_text,status,price_ngn,days)
     VALUES ('+2348039876543','Bob Phones','Phones','pending',3000,14)`).run().lastInsertRowid);
  r=await psInit({request:req({phone:"08039876543",purpose:"sponsored"}),env});
  assert.strictEqual(r.status,401,"an ad is paid only from the member's own phone");
  const adKey=await (await import("../functions/api/device-token.js")).issueDeviceToken(env.DB,"+2348039876543");
  r=await psInit({request:req({phone:"08039876543",purpose:"sponsored",deviceToken:adKey}),env});
  assert.strictEqual(r.status,200);
  assert.strictEqual(initCalls[1].body.amount,300000,"sponsored init charges ad price");
  assert.strictEqual(initCalls[1].body.metadata.purpose,"sponsored");
  assert.strictEqual(initCalls[1].body.metadata.adId,adId);
}finally{globalThis.fetch=realFetch;}
// webhook: bad currency / no reference / failed / unknown purpose ignored
async function hook(data,event="charge.success"){
  const raw=JSON.stringify({event,data});
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(env.PAYSTACK_SECRET_KEY),{name:"HMAC",hash:"SHA-512"},false,["sign"]);
  const sig=[...new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(raw)))].map(b=>b.toString(16).padStart(2,"0")).join("");
  return webhook({request:new Request("https://x/api",{method:"POST",headers:{"x-paystack-signature":sig},body:raw}),env});
}
const premiumRow=phone=>env.DB._db.prepare("SELECT phone FROM premium WHERE phone=?").get(phone);
r=await hook({reference:"r1",amount:150000,currency:"GHS",status:"success",metadata:{phone:"08035550001"}});
j=await r.json(); assert.strictEqual(j.ignored,"wrong currency");
r=await hook({amount:150000,currency:"NGN",status:"success",metadata:{phone:"08035550001"}});
j=await r.json(); assert.strictEqual(j.ignored,"no reference");
r=await hook({reference:"r-failed",amount:150000,currency:"NGN",status:"failed",metadata:{phone:"08035550001"}});
j=await r.json(); assert.ok(j.ignored,"failed charge ignored");
r=await hook({reference:"r-unknown",amount:150000,currency:"NGN",status:"success",
  metadata:{phone:"08035550001",purpose:"lottery"}});
j=await r.json(); assert.strictEqual(j.ignored,"unknown purpose");
r=await hook({reference:"r-evt",amount:150000,currency:"NGN",status:"success",
  metadata:{phone:"08035550001"}},"charge.failed");
j=await r.json(); assert.ok(j.ignored,"non-success event ignored");
assert.strictEqual(premiumRow("+2348035550001"),undefined,"no ignored webhook activated premium");
// underpayment: 1 kobo and price-minus-1-kobo never activate
for(const amount of [1,149999]){
  r=await hook({reference:"ref-init-1",amount,currency:"NGN",status:"success",
    metadata:{phone:"08035550001"}});
  j=await r.json();
  assert.match(String(j.ignored||""),/below/,"underpayment "+amount+" ignored");
  assert.strictEqual(premiumRow("+2348035550001"),undefined,
    "underpayment "+amount+" did not activate premium");
}
// exact settings price activates, revenue ledger exact, duplicate idempotent
r=await hook({reference:"ref-init-1",amount:150000,currency:"NGN",status:"success",metadata:{phone:"08035550001"}});
j=await r.json(); assert.strictEqual(j.premium,true);
assert.ok(premiumRow("+2348035550001"),"exact payment created premium row");
row=env.DB._db.prepare(
  "SELECT kind,method,amount_ngn FROM revenue_events WHERE ref='paystack:ref-init-1'").get();
assert.deepStrictEqual({...row},{kind:"premium",method:"paystack",amount_ngn:1500},
  "revenue ledger records the exact charged price");
r=await hook({reference:"ref-init-1",amount:150000,currency:"NGN",status:"success",metadata:{phone:"08035550001"}});
j=await r.json(); assert.strictEqual(j.duplicate,true);
assert.strictEqual(env.DB._db.prepare(
  "SELECT COUNT(*) n FROM revenue_events WHERE ref='paystack:ref-init-1'").get().n,1,
  "duplicate webhook does not double-count revenue");
// sponsored underpayment does not mark paid; exact retry then succeeds
r=await hook({reference:"ref-init-2",amount:299999,currency:"NGN",status:"success",
  metadata:{phone:"08039876543",purpose:"sponsored",adId:env.DB._db.prepare(
    "SELECT id FROM sponsored_ads WHERE phone='+2348039876543'").get().id}});
j=await r.json(); assert.match(String(j.ignored||""),/below/);
assert.strictEqual(env.DB._db.prepare(
  "SELECT paid FROM sponsored_ads WHERE phone='+2348039876543'").get().paid,0,
  "sponsored underpayment did not mark the ad paid");
r=await hook({reference:"ref-init-2",amount:300000,currency:"NGN",status:"success",
  metadata:{phone:"08039876543",purpose:"sponsored",adId:env.DB._db.prepare(
    "SELECT id FROM sponsored_ads WHERE phone='+2348039876543'").get().id}});
j=await r.json(); assert.strictEqual(j.paid,true,"exact sponsored retry after underpay succeeds");
assert.strictEqual(env.DB._db.prepare(
  "SELECT paid FROM sponsored_ads WHERE phone='+2348039876543'").get().paid,1);
// bad signature rejected
r=await webhook({request:new Request("https://x/api",{method:"POST",headers:{"x-paystack-signature":"00"},body:"{}"}),env});
assert.strictEqual(r.status,401);
// Activation keys removed entirely (Diana 2026-12-26): no generation,
// no redemption, old keys grant nothing; direct Admin verify only.
r=await admin({request:req({action:"make-code"},"9.9.9.9",{"x-admin-token":token}),env});
assert.strictEqual(r.status,400,"make-code removed");
r=await premium({request:req({phone:"08036660001",code:"TBCXXXXX",deviceId:"u1"},"2.2.2.2"),env});
assert.strictEqual(r.status,410,"code redemption removed");
assert.strictEqual(premiumRow("+2348036660001"),undefined,"old key granted no premium");
{
  const html=readPage("index.html"),panel=readPage("admin-panel.html");
  for(const gone of ["premium-code","premium-activate","earn-kind","Post this site"])
    assert.ok(!html.includes(gone),"index has no "+gone);
  for(const gone of ["make-code","new-code","stat-codes","Generate activation code"])
    assert.ok(!panel.includes(gone),"admin has no "+gone);
  const order=["premium-phone","premium-bank","paystack-pay","premium-receipt","premium-request"]
    .map(id=>html.indexOf('id="'+id+'"'));
  assert.ok(order.every((v,i)=>v>=0&&(i===0||v>order[i-1])),
    "premium order: number, bank, Paystack, receipt, I've paid");
  assert.match(html,/Share the link to at least <b>2 WhatsApp group chats<\/b>/);
  assert.match(panel,/Shared the link to at least 2 WhatsApp group chats/);
}

// ---- 144+161: mixed population, exact filter sets, drop release ----
{
  const env2={DB:mockDB()};openHours(env2.DB._db);
  const now=new Date();
  const drops=dropTimes(now);
  const {releasedAt}=await import("../functions/api/settings.js");
  const cutoff=releasedAt(drops.last);
  const released=sqlTime(new Date(cutoff.getTime()-3600e3));
  const waiting=sqlTime(new Date(drops.next.getTime()-3600e3));
  // ensure tables exist
  await contacts({request:get("https://x/api?action=count"),env:env2});
  const seed=(name,phone,city,gender,created)=>env2.DB._db.prepare(
    "INSERT INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,?,?)")
    .run(name,phone,city,gender,created);
  seed("LagosF","+2348030000001","Lagos","female",released);
  seed("LagosM","+2348030000002","Lagos","male",released);
  seed("OyoF","+2348030000003","Oyo","female",released);
  seed("OyoM","+2348030000004","Oyo","male",released);
  seed("Unknown","+2348030000005","Unknown",null,released);
  seed("Waiting","+2348030000006","Lagos","female",waiting);
  env2.DB._db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348030000099','test')").run();
  const {issueDeviceToken}=await import("../functions/api/device-token.js");
  const premDevice=await issueDeviceToken(env2.DB,"+2348030000099");
  const P="phone=08030000099",F="phone=08030000001",freeDevice=await issueDeviceToken(env2.DB,"+2348030000001");
  const phones=async qs=>{
    const rr=await contacts({request:new Request("https://x/api?"+qs,
      {headers:{"cf-connecting-ip":"1.1.1.1","x-device-token":qs.endsWith(P)?premDevice:freeDevice}}),env:env2});
    assert.strictEqual(rr.status,200,qs);
    const all=(await rr.json()).contacts;
    assert.strictEqual(all[0].name,"TheBetCeo . OWNER ⭐️","owner is number 1: "+qs);
    return all.slice(1).map(c=>c.phone).sort();
  };
  // free before release: exactly the released set, waiting excluded
  assert.deepStrictEqual(await phones("action=list&state=all&"+F),
    ["+2348030000001","+2348030000002","+2348030000003","+2348030000004","+2348030000005"],
    "free list is exactly the released contacts");
  let rr=await contacts({request:get("https://x/api?action=count"),env:env2});
  j=await rr.json();
  assert.strictEqual(j.count,5);assert.strictEqual(j.waitingCount,1);
  // premium exact filter sets (ignored filtering would return all 6)
  assert.deepStrictEqual(await phones(`action=list&state=Lagos&${P}`),
    ["+2348030000001","+2348030000002","+2348030000006"],"Lagos set exact");
  assert.deepStrictEqual(await phones(`action=list&gender=female&${P}`),
    ["+2348030000001","+2348030000003","+2348030000006"],"female set exact");
  assert.deepStrictEqual(await phones(`action=list&state=Oyo&gender=male&${P}`),
    ["+2348030000004"],"Oyo+male set exact");
  assert.deepStrictEqual(await phones(`action=list&state=Lagos&gender=male&${P}`),
    ["+2348030000002"],"Lagos+male set exact");
  rr=await contacts({request:new Request(`https://x/api?action=count&state=Lagos&gender=female&${P}`,{headers:{"x-device-token":premDevice}}),env:env2});
  assert.strictEqual((await rr.json()).count,2,"premium count respects both filters");
  // drop release: once the waiting contact's drop time passes (backdate
  // to the cutoff), the free list includes her too
  env2.DB._db.prepare("UPDATE contacts SET created_at=? WHERE phone='+2348030000006'")
    .run(released);
  assert.deepStrictEqual(await phones("action=list&state=all&"+F),
    ["+2348030000001","+2348030000002","+2348030000003","+2348030000004",
     "+2348030000005","+2348030000006"],
    "after release the free list includes the waiting contact");
  rr=await contacts({request:get("https://x/api?action=count"),env:env2});
  j=await rr.json();assert.strictEqual(j.count,6);assert.strictEqual(j.waitingCount,0);
}
// Logo splash (Diana): main/profile/owner only (NO splash on admin panel), minimum 2 seconds, then hides when DOM ready
{
  const fs=await import("node:fs");
  const adminHtml=fs.readFileSync(new URL("../admin-panel.html",import.meta.url),"utf8");
  assert.ok(!adminHtml.includes('id="tbc-splash"'),"admin panel must have NO splash");
  assert.ok(!adminHtml.includes('tbc-splash-spin'),"admin panel must have NO splash spinner");
  for(const f of ["index.html","profile.html","owner.html"]){
    const h=fs.readFileSync(new URL("../"+f,import.meta.url),"utf8");
    assert.ok(h.includes('id="tbc-splash"'),f+" splash");
    assert.ok(h.includes('/icons/192.png'),f+" logo");
    assert.ok(h.includes('tbc-splash-spin'),f+" spinner");
    assert.ok(h.includes('sessionStorage.getItem("tbc-splash-shown")'),f+" splash first-entry only");
    assert.ok(h.includes('DOMContentLoaded'),f+" hide ready");
    assert.ok(h.includes('var wait=2000-(Date.now()-start)'),f+" minimum 2 seconds");
    assert.ok(h.includes('setTimeout(maybe,wait)'),f+" waits remainder");
    assert.ok(h.includes('setTimeout(onReady,4000)'),f+" failsafe");
  }
}

// ---- existing/imported number already-added (fresh DB) ----
const env2={DB:mockDB(),ADMIN_CODE:"OwnerPin9",SEND_SECRET:"s3cret"};
// Diana 2026-12-26: existing/imported number told IMMEDIATELY on Save
// (check-number before name/state/gender), clear already-added, no
// duplicate; a different number still registers.
await contacts({request:req({action:"check-number",phone:"08091112222"}),env:env2}); // ensure tables
env2.DB._db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES (?,?,?,NULL)")
  .run("Imported.TBC","+2348091112222","Unknown");
let cj;
for(const variant of ["08091112222","+2348091112222","23408091112222"]){
  r=await contacts({request:req({action:"check-number",phone:variant}),env:env2});
  assert.strictEqual(r.status,200);
  cj=await r.json();
  assert.strictEqual(cj.alreadyAdded,true,"imported number already added: "+variant);
  assert.match(cj.message,/already been added/);
  assert.match(cj.message,/no duplicate/);
}
r=await contacts({request:req({action:"check-number",phone:"08095556666"}),env:env2});
cj=await r.json(); assert.strictEqual(cj.alreadyAdded,false,"new number not flagged");
r=await contacts({request:req({name:"Copy",phone:"08091112222",city:"Lagos",gender:"male"}),env:env2});
assert.strictEqual(r.status,409);
cj=await r.json(); assert.strictEqual(cj.alreadyAdded,true);
assert.match(cj.message,/different number/);
assert.strictEqual(env2.DB._db.prepare(
  "SELECT COUNT(*) AS n FROM contacts WHERE phone='+2348091112222'").get().n,1,
  "duplicate registration created no second row");
assert.strictEqual(env2.DB._db.prepare(
  "SELECT name FROM contacts WHERE phone='+2348091112222'").get().name,"Imported.TBC",
  "duplicate registration did not overwrite the existing listing");
r=await contacts({request:req({name:"Different",phone:"08095556666",city:"Lagos",gender:"male"}),env:env2});
assert.strictEqual(r.status,201,"different number can still be added");
{const html=readPage("index.html");
 assert.doesNotMatch(html,/check-number/,"Save is one call, not two");
 assert.match(html,/✅ Already added/,"clear already-added notice on page");
 assert.match(html,/Want to add a different number/,"different-number path on page");}
// ---- Save button hidden until form complete (Diana 2026-12-27) ----
{const html=readPage("index.html");
 assert.match(html,/id="save-btn" type="submit" hidden/,"Save button starts hidden");
 assert.match(html,/function updateSaveBtnVisibility/,"visibility updater present");
 assert.match(html,/normalizePhone\(phoneEl\.value\)/,"valid number required to show Save");
 assert.match(html,/btn\.hidden = !complete/,"Save shown only when name+valid number+state+gender complete");}
// ---- count never errors when a count is known (Diana 2026-12-27) ----
{const html=readPage("index.html");
 assert.match(html,/tbc-last-count/,"last good count kept on phone");
 assert.match(html,/attempt<3/,"count retries transient failures");
 assert.match(html,/stale:true/,"failed refresh falls back to cached count");
 assert.match(html,/last known count/,"stale count shown, not an error");}
{const src=await import("node:fs").then(fs=>fs.readFileSync(new URL("../functions/api/contacts.js",import.meta.url),"utf8"));
 assert.match(src,/contacts-count",600/,"carrier-NAT-safe anonymous count limit");
 assert.doesNotMatch(src,/contacts-count",120/,"old 120/hr count limit gone");}
// No launch any more (owner 2026-12-27): free downloads are open, the countdown
// is the next normal drop, and an old launch time in the database locks nothing.
{
  const {dropTimesFrom,OPENED_AT,releasedAt,getSettings,onRequest:settingsApi}=await import("../functions/api/settings.js");
  const env3={DB:mockDB()};openHours(env3.DB._db);
  await getSettings(env3.DB);
  env3.DB._db.prepare("INSERT OR REPLACE INTO site_settings (key,value) VALUES ('launchAt',?),('downloadsOpen','false')")
    .run(JSON.stringify(new Date(Date.now()+3600e3).toISOString()));
  const key3=await logIn(env3,"+2348031234567");
  let rr=await contacts({request:new Request("https://x/api?action=list&state=all&phone=08031234567",{headers:{"x-device-token":key3}}),env:env3});
  assert.strictEqual(rr.status,200,"free downloads are open");
  const next=dropTimesFrom({dropDays:"1,3,5",dropHourLagos:20},new Date("2026-12-27T12:00:00Z")).next;
  assert.strictEqual(next.toISOString(),"2026-12-28T19:00:00.000Z","Sunday's countdown goes to Monday 8pm Lagos");
  // Everybody saved before the opening is in the file; later ones wait for the drop.
  assert.strictEqual(releasedAt(new Date("2026-12-25T19:00:00Z")),OPENED_AT);
  const mon=new Date("2026-12-28T19:00:00Z");assert.strictEqual(releasedAt(mon),mon);
  // Saving with an Admin page that was opened before does not fail, and stores nothing of it.
  const saved=await saveSettings(env3.DB,{downloadsOpen:false,launchAt:"2027-01-01T00:00:00Z",premiumPriceNgn:1200});
  assert.strictEqual(saved.premiumPriceNgn,1200);assert.ok(!("launchAt" in saved)&&!("downloadsOpen" in saved));
  // A main page that was opened before gets a time that has passed.
  const st=(await (await settingsApi({request:get("https://x/api/settings"),env:env3})).json()).settings;
  assert.strictEqual(st.launchAt,OPENED_AT.toISOString());
  const html=readPage("index.html"),panel=readPage("admin-panel.html");
  assert.doesNotMatch(html,/LaunchWords|launchAt|Sunday 8pm|Sunday launch|Launch is|LAUNCH —|Downloads open Sunday/);
  assert.doesNotMatch(panel,/launch time|downloadsOpen/);
}
{const html=readPage("index.html");
 assert.match(html,/id="premium-tools" hidden/,"premium tools hidden free");
 assert.match(html,/tools\.hidden=!premiumNow/,"premium tools verified only");
 assert.match(html,/id="dl-btn" type="button" aria-describedby="dl-reason">Download this \.vcf</,"the download button is open");}
{const src=await import("node:fs").then(fs=>fs.readFileSync(new URL("../functions/api/contacts.js",import.meta.url),"utf8"));
 assert.match(src,/ORDER BY is_premium DESC, contacts\.id ASC/,"amount file premium first, then others");}
// Browser QA 1-8 (install prompt every website load stays, Diana locked)
{const html=readPage("index.html");
 assert.match(html,/EVERY website open, NEVER standalone/,"install prompt locked design kept");
 assert.match(html,/--muted:#435c53/,"hero contrast darker muted");
 assert.match(html,/id="phone-error"/,"inline validation phone");
 assert.match(html,/fieldError\(city,"Select your state\."\)/,"inline validation state");
 assert.match(html,/id="batch-choice"/,"batch chooser status");
 assert.match(html,/aria-pressed/,"batch chooser pressed state");
 assert.match(html,/android-install-btn/,"Android guide install button, not blank");
 assert.match(html,/sd\.open=true/,"OS toggle opens guides");
 assert.match(html,/--sticky-h/,"sticky offset measured header+nav");
 assert.match(html,/id="dl-reason"/,"disabled download reason");
 assert.match(html,/id="premium-request-reason"/,"disabled premium request reason");
 assert.match(html,/placeholder="e\.g\. TheBetCeo"/,"placeholder clearly an example");}
// Double-submit latch: sent receipt/task/sponsored stays disabled; only error re-enables
{const html=readPage("index.html");
 assert.match(html,/if\(sending\|\|submitted\)return/,"receipt double-submit guard");
 assert.match(html,/btn\.disabled=!has\|\|!!closed\|\|submitted\|\|sending/,"receipt sent stays disabled");
 assert.match(html,/if\(taskSending\|\|taskSubmitted\)return/,"task double-submit guard");
 assert.match(html,/\$\("earn-upload"\)\.disabled=taskSubmitted/,"task sent stays disabled, error re-enables");
 assert.match(html,/\$\("sponsored-apply"\)\.disabled=applyOk/,"sponsored apply sent stays disabled");
 assert.match(html,/btn\.disabled=paidOk/,"sponsored paid claim sent stays disabled");
 assert.match(html,/if \(btn\.disabled\) return; \/\/ no double submit/,"save double-submit guard");}
console.log("audit tests pass");
