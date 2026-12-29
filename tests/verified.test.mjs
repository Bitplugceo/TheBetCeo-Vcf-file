import assert from "node:assert/strict";
import {mockDB,ownerPhone,makeDocument,makeStorage,flush,readPage,makePush,scriptContaining,logIn,postedTask}
  from "./helpers.test.mjs";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as premium} from "../functions/api/premium.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as task} from "../functions/api/task.js";

const push=await makePush();
const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9",...push.envFields,
  VAPID_SUBJECT:"mailto:test@example.com"};
const req=(body,headers={})=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":"1.1.1.1",...headers},
 body:JSON.stringify(body)});
const ada=await push.receiver(),bob=await push.receiver(),cara=await push.receiver();
const deviceByPhone={};
for(const [name,phone] of [["Ada","08031234567"],["Bob","08039876543"],["Cara","08035550101"]]){
  deviceByPhone[phone]=await logIn(env,"+234"+phone.slice(1),{name});
}
await push.seedSub(env,"https://push.example/ada",ada,"+2348031234567");
await push.seedSub(env,"https://push.example/bob",bob,"+2348039876543");
await push.seedSub(env,"https://push.example/cara",cara,"+2348035550101");
const statusByUrl={};
const stub=push.stubFetch(call=>new Response("",{status:statusByUrl[call.url]||201}));
try{
  // Ada task approve -> verified push to Ada only, VAPID verified (160)
  const mp4=new Uint8Array(1000); // screenshot proof (PNG)
  mp4.set([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13],0);
  mp4.set([..."IHDR"].map(c=>c.charCodeAt(0)),12);
  const fd=new FormData();fd.append("phone","08031234567");fd.append("kind","group");
  await task({request:req({action:"start",phone:"08031234567"},{"x-device-token":deviceByPhone["08031234567"]}),env});postedTask(env);
  fd.append("proof",new File([mp4],"proof.png",{type:"image/png"}));
  let r=await task({request:new Request("https://x/api/task",
    {method:"POST",headers:{"cf-connecting-ip":"2.2.2.2","x-device-token":deviceByPhone["08031234567"]},body:fd}),env});
  assert.strictEqual(r.status,201);
  r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"}),env});
  const token=(await r.json()).token;assert.ok(token);
  r=await admin({request:req({action:"list"},{"x-admin-token":token}),env});
  const id=(await r.json()).taskQueue[0].id;
  env.DB._db.prepare("UPDATE task_submissions SET started_at='2027-01-01 00:00:00' WHERE id=?").run(id); // after the 24-hour rule began
  r=await admin({request:req({action:"task-approve",id},{"x-admin-token":token}),env});
  let j=await r.json();
  assert.strictEqual(j.premium,true);assert.strictEqual(j.newlyVerified,true);
  assert.strictEqual(j.pushSent,1);
  assert.match(j.message,/You have been verified ✅/);
  assert.strictEqual(stub.calls.length,1,"only Ada pushed");
  assert.strictEqual(stub.calls[0].url,"https://push.example/ada");
  await push.assertVapid(stub.calls[0],86400,"mailto:test@example.com");
  let payload=await push.decrypt(ada,stub.calls[0].body);
  assert.strictEqual(payload.title,"","body-only push: no title (Diana 2026-12-26)");
  assert.match(payload.body,/^Task approved ✅ Premium ⭐ is active now\./);
  assert.match(payload.body,/Do not delete your post! After 24 hours/);
  assert.strictEqual(payload.url,"/profile");
  // Re-activate: no spam
  r=await admin({request:req({action:"activate",phone:"08031234567"},
    {"x-admin-token":token}),env});
  j=await r.json();assert.strictEqual(j.newlyVerified,false);
  assert.strictEqual(j.pushSent,0);assert.strictEqual(stub.calls.length,1);
  // Activation keys removed: old code grants nothing; Diana verifies
  // Bob directly in Admin -> push to Bob, headers verified.
  await env.DB.prepare("INSERT INTO premium_codes (code) VALUES ('TBC-TESTKEY123')").run();
  r=await premium({request:req({phone:"08039876543",code:"TBC-TESTKEY123",deviceId:"bob"}),env});
  assert.strictEqual(r.status,410,"activation key redemption removed");
  r=await admin({request:req({action:"activate",phone:"08039876543"},
    {"x-admin-token":token}),env});
  j=await r.json();
  assert.strictEqual(j.premium,true);assert.strictEqual(j.verified,true);
  assert.strictEqual(j.newlyVerified,true);assert.strictEqual(j.pushSent,1);
  assert.strictEqual(stub.calls.length,2);
  assert.strictEqual(stub.calls[1].url,"https://push.example/bob");
  await push.assertVapid(stub.calls[1],86400,"mailto:test@example.com");
  assert.match((await push.decrypt(bob,stub.calls[1].body)).body,/You have been verified ✅/);
  // Manual admin approve/activate (Cara, paid path) -> push to Cara (160)
  r=await admin({request:req({action:"activate",phone:"08035550101"},
    {"x-admin-token":token}),env});
  j=await r.json();
  assert.strictEqual(j.newlyVerified,true);assert.strictEqual(j.pushSent,1);
  assert.strictEqual(stub.calls.length,3);
  assert.strictEqual(stub.calls[2].url,"https://push.example/cara");
  await push.assertVapid(stub.calls[2],86400,"mailto:test@example.com");
  assert.match((await push.decrypt(cara,stub.calls[2].body)).body,/You have been verified ✅/);
  // Status endpoints carry verified message + since
  r=await task({request:new Request("https://x/api/task?phone=08031234567",{headers:{"x-device-token":deviceByPhone["08031234567"]}}),env});
  j=await r.json();assert.strictEqual(j.verified,true);
  assert.match(j.message,/You have been verified ✅/);assert.ok(j.profile.since);
  r=await premium({request:new Request("https://x/api/premium?phone=08039876543",{headers:{"x-device-token":deviceByPhone["08039876543"]}}),env});
  j=await r.json();assert.strictEqual(j.verified,true);
  assert.match(j.message,/You have been verified ✅/);assert.ok(j.since);
  // Dead subscriptions pruned on 410/404; transient 500 kept (160)
  const dave=await push.receiver();
  await logIn(env,"+2348035550202",{name:"Dave"});
  await push.seedSub(env,"https://push.example/dave-gone",dave,"+2348035550202");
  statusByUrl["https://push.example/dave-gone"]=410;
  r=await admin({request:req({action:"activate",phone:"08035550202"},
    {"x-admin-token":token}),env});
  j=await r.json();assert.strictEqual(j.pushSent,0,"410 not counted sent");
  assert.strictEqual(env.DB._db.prepare(
    "SELECT COUNT(*) n FROM push_subscriptions WHERE endpoint='https://push.example/dave-gone'")
    .get().n,0,"410 subscription pruned");
  const erin=await push.receiver();
  await logIn(env,"+2348035550303",{name:"Erin"});
  await push.seedSub(env,"https://push.example/erin-404",erin,"+2348035550303");
  statusByUrl["https://push.example/erin-404"]=404;
  r=await admin({request:req({action:"activate",phone:"08035550303"},
    {"x-admin-token":token}),env});
  assert.strictEqual((await r.json()).pushSent,0);
  assert.strictEqual(env.DB._db.prepare(
    "SELECT COUNT(*) n FROM push_subscriptions WHERE endpoint='https://push.example/erin-404'")
    .get().n,0,"404 subscription pruned");
  const fred=await push.receiver();
  await logIn(env,"+2348035550404",{name:"Fred"});
  await push.seedSub(env,"https://push.example/fred-500",fred,"+2348035550404");
  statusByUrl["https://push.example/fred-500"]=500;
  r=await admin({request:req({action:"activate",phone:"08035550404"},
    {"x-admin-token":token}),env});
  assert.strictEqual((await r.json()).pushSent,0,"500 not counted sent");
  assert.strictEqual(env.DB._db.prepare(
    "SELECT COUNT(*) n FROM push_subscriptions WHERE endpoint='https://push.example/fred-500'")
    .get().n,1,"500 subscription kept for retry");
}finally{stub.restore();}

// ---- 159: execute the real earnPremium poll/banner (no tautology) ----
const html=readPage("index.html");
assert.doesNotMatch(html,/id="verified-banner" hidden[^>]*display:flex/,
  "hidden banner must not carry inline display:flex");
assert.match(html,/#verified-banner\[hidden\]\{display:none!important\}/);
async function runEarn({storage,premiumNow}){
  const doc=makeDocument(html);
  const fetches=[];const intervals=new Map();let nextId=1;
  const win={};
  const script=scriptContaining(html,"earnPremium");
  new Function("document","localStorage","window","navigator","fetch",
    "setInterval","clearInterval","setTimeout","location","Notification",script)(
    doc,storage,win,{},
    async url=>{fetches.push(String(url));
      return new Response(JSON.stringify(premiumNow()),
        {status:200,headers:{"content-type":"application/json"}});},
    (fn,ms)=>{const id=nextId++;intervals.set(id,{fn,ms});return id;},
    id=>intervals.delete(id),(fn)=>{fn();return 0;},{href:""},
    {permission:"default"});
  await flush();
  return {doc,win,fetches,intervals};
}
{ // fresh phone: no own number -> no fetch, banner stays hidden
  const storage=makeStorage();
  const {doc,fetches}=await runEarn({storage,
    premiumNow:()=>({premium:true,status:"approved",profile:{}})});
  assert.deepStrictEqual(fetches,[],"fresh phone never polls");
  assert.strictEqual(doc.getElementById("verified-banner").hidden,true);
}
{ // own number unverified -> polls task status, no banner; flips live
  // -> banner shows once, seen key + premium flag written; close works
  const storage=makeStorage({"bitplug-my-phone":"+2348031234567"});
  let premium=false;
  const {doc,win,fetches,intervals}=await runEarn({storage,
    premiumNow:()=>({premium,status:premium?"approved":"pending",
      profile:{name:"Ada.TBC",phone:"+2348031234567",premium,
        since:"2026-12-26 10:00:00"}})});
  assert.ok(fetches.length>=1,"polls on open");
  assert.match(fetches[0],/^\/api\/task\?phone=%2B2348031234567/);
  assert.strictEqual(doc.getElementById("verified-banner").hidden,true,
    "unverified: no banner");
  const poll=[...intervals.values()].find(t=>t.ms===15000);
  assert.ok(poll,"15s live poll registered");
  premium=true;poll.fn();await flush();
  const banner=doc.getElementById("verified-banner");
  assert.strictEqual(banner.hidden,false,"banner shows at live verified moment");
  assert.strictEqual(banner.style.display,"flex");
  assert.ok(storage.getItem("tbc-verified-seen-+2348031234567"),
    "seen key written after showing");
  assert.strictEqual(storage.getItem("bitplug-premium"),null,"no local premium flag");
  await doc.getElementById("verified-close").click();
  assert.strictEqual(banner.hidden,true,"close hides banner");
  // Polling again / showVerified again must not reshow (once ever)
  poll.fn();await flush();
  assert.strictEqual(banner.hidden,true,"banner never reshows");
  assert.strictEqual(win.__showVerified("+2348031234567","x",false),false);
  assert.strictEqual(banner.hidden,true);
  // A different number can never trigger this phone's banner
  assert.strictEqual(win.__showVerified("+2348039876543","x",true),false);
  assert.strictEqual(banner.hidden,true,"other number: no banner");
}
{ // already seen on a previous open: verified from the start, no banner
  const storage=makeStorage({"bitplug-my-phone":"+2348031234567",
    "tbc-verified-seen-+2348031234567":"2026-12-25"});
  const {doc}=await runEarn({storage,
    premiumNow:()=>({premium:true,status:"approved",
      profile:{name:"Ada.TBC",phone:"+2348031234567",premium:true,
        since:"2026-12-25 10:00:00"}})});
  assert.strictEqual(doc.getElementById("verified-banner").hidden,true,
    "seen before: no repeat banner on next open");
}

// ---- 161: gender/state filters over a mixed population ----
{
  const env2={DB:mockDB()};
  const req2=body=>new Request("https://x/api/contacts",{method:"POST",
    headers:{"content-type":"application/json","cf-connecting-ip":"3.3.3.3"},
    body:JSON.stringify(body)});
  const people=[["LagosF","08035550001","Lagos","female"],
    ["LagosM","08035550002","Lagos","male"],
    ["OyoF","08035550003","Oyo","female"],
    ["OyoM","08035550004","Oyo","male"],
    ["NoGender","08035550005","Lagos","female"]];
  let premDevice="";
  for(const [name,phone,city,gender] of people){
    const r=await contacts({request:req2({name,phone,city,gender}),env:env2});
    assert.strictEqual(r.status,201);
    if(phone==="08035550001")premDevice=await logIn(env2,"+2348035550001",{name,city,gender});
  }
  await env2.DB.prepare(
    "UPDATE contacts SET gender=NULL WHERE phone='+2348035550005'").run();
  await env2.DB.prepare(
    "INSERT INTO premium (phone,method) VALUES ('+2348035550001','code')").run();
  const list=async qs=>{
    const r=await contacts({request:new Request(
      "https://x/api/contacts?action=list&phone=08035550001&"+qs,{headers:{"x-device-token":premDevice}}),env:env2});
    const all=(await r.json()).contacts.map(c=>c.phone);
    assert.strictEqual(all[0],ownerPhone(),"owner first with every filter");
    return all.slice(1).sort();};
  assert.deepStrictEqual(await list("gender=female"),
    ["+2348035550001","+2348035550003"],"female filter exact set");
  assert.deepStrictEqual(await list("gender=male"),
    ["+2348035550002","+2348035550004"],"male filter exact set");
  assert.deepStrictEqual(await list("state=Lagos&gender=male"),
    ["+2348035550002"],"state+gender exact set");
  // set-gender persists and moves her into the female set
  const typed={action:"set-gender",phone:"08035550005",gender:"female"};
  let r=await contacts({request:req2(typed),env:env2});
  assert.strictEqual(r.status,401,"a typed number changes nothing");
  await logIn(env2,"+2348035550005",{name:"NoGender"});
  const noKey=await logIn(env2,"+2348035550005",{action:"login"});
  await env2.DB.prepare("UPDATE contacts SET gender=NULL WHERE phone='+2348035550005'").run();
  r=await contacts({request:req2({...typed,deviceToken:noKey}),env:env2});
  assert.strictEqual(r.status,200);
  assert.deepStrictEqual(await list("gender=female"),
    ["+2348035550001","+2348035550003","+2348035550005"],
    "set-gender persisted into filter");
  r=await contacts({request:req2({...typed,deviceToken:noKey,gender:"male"}),env:env2});
  assert.strictEqual(r.status,403,"once saved, only the owner changes it");
}
console.log("verified.test.mjs all pass");
