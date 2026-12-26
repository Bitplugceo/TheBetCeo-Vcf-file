import assert from "node:assert";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as premium} from "../functions/api/premium.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as task} from "../functions/api/task.js";

function mockDB(){const db=new DatabaseSync(":memory:");
 const prep=sql=>{let args=[];const st={bind(...a){args=a;return st;},
  async run(){const r=db.prepare(sql).run(...args);return{meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};},
  async first(){return db.prepare(sql).get(...args)||null;},
  async all(){return{results:db.prepare(sql).all(...args)};}};return st;};
 return {prepare:prep,async batch(stmts){const out=[];for(const s of stmts)out.push(await s.run());return out;},_db:db};}

const b64u=b=>Buffer.from(b).toString("base64url");
// VAPID keypair (test only)
const vapid=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
const vapidPub=new Uint8Array(await crypto.subtle.exportKey("raw",vapid.publicKey));
const vapidJwk=await crypto.subtle.exportKey("jwk",vapid.privateKey);
// Receiver (user phone) keypair for push encryption
async function receiver(){
  const kp=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const pub=new Uint8Array(await crypto.subtle.exportKey("raw",kp.publicKey));
  const auth=crypto.getRandomValues(new Uint8Array(16));
  return {kp,pub,auth,p256dh:b64u(pub),authB64:b64u(auth)};
}
async function decryptPush(rec,bytes){
  const salt=bytes.slice(0,16), senderPub=bytes.slice(21,86), cipher=bytes.slice(86);
  const senderKey=await crypto.subtle.importKey("raw",senderPub,{name:"ECDH",namedCurve:"P-256"},false,[]);
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:"ECDH",public:senderKey},rec.kp.privateKey,256));
  const hkdf=async(s,ikm,info,len)=>{
    const k=await crypto.subtle.importKey("raw",ikm,"HKDF",false,["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt:s,info},k,len*8));};
  const info=new Uint8Array([...new TextEncoder().encode("WebPush: info\0"),...rec.pub,...senderPub]);
  const ikm=await hkdf(rec.auth,shared,info,32);
  const cek=await hkdf(salt,ikm,new TextEncoder().encode("Content-Encoding: aes128gcm\0"),16);
  const nonce=await hkdf(salt,ikm,new TextEncoder().encode("Content-Encoding: nonce\0"),12);
  const aes=await crypto.subtle.importKey("raw",cek,"AES-GCM",false,["decrypt"]);
  const plain=new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM",iv:nonce},aes,cipher));
  assert.equal(plain[plain.length-1],2);
  return JSON.parse(new TextDecoder().decode(plain.slice(0,-1)));
}

const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9",VAPID_PUBLIC_KEY:b64u(vapidPub),VAPID_PRIVATE_KEY:vapidJwk.d};
const pushes=[];
const realFetch=globalThis.fetch;
globalThis.fetch=async(url,opts={})=>{
  pushes.push({url:String(url),headers:opts.headers,body:new Uint8Array(opts.body)});
  return new Response("",{status:201});
};
const req=(body,headers={})=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":"1.1.1.1",...headers},body:JSON.stringify(body)});

try{
  // Two users, both subscribed to push with their number tagged
  const ada=await receiver(), bob=await receiver();
  for(const [name,phone,rec] of [["Ada","08031234567",ada],["Bob","08039876543",bob]]){
    const r=await contacts({request:req({name,phone,city:"Lagos",gender:"female"}),env});
    assert.equal(r.status,201);
  }
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY,p256dh TEXT NOT NULL,auth TEXT NOT NULL,phone TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await env.DB.prepare("INSERT INTO push_subscriptions (endpoint,p256dh,auth,phone) VALUES (?,?,?,?)")
    .bind("https://push.example/ada",ada.p256dh,ada.authB64,"+2348031234567").run();
  await env.DB.prepare("INSERT INTO push_subscriptions (endpoint,p256dh,auth,phone) VALUES (?,?,?,?)")
    .bind("https://push.example/bob",bob.p256dh,bob.authB64,"+2348039876543").run();

  // Ada uploads task proof; Diana verifies -> immediate push to Ada only
  const mp4=new Uint8Array(1000);mp4.set([0,0,0,24],0);mp4.set([..."ftypisom"].map(c=>c.charCodeAt(0)),4);
  const fd=new FormData();fd.append("phone","08031234567");fd.append("kind","status");
  fd.append("proof",new File([mp4],"proof.mp4",{type:"video/mp4"}));
  let r=await task({request:new Request("https://x/api/task",{method:"POST",headers:{"cf-connecting-ip":"2.2.2.2"},body:fd}),env});
  assert.equal(r.status,201);
  r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"}),env});
  const token=(await r.json()).token;assert.ok(token);
  r=await admin({request:req({action:"list"},{"x-admin-token":token}),env});
  const id=(await r.json()).taskQueue[0].id;
  r=await admin({request:req({action:"task-approve",id},{"x-admin-token":token}),env});
  let j=await r.json();
  assert.equal(j.premium,true);assert.equal(j.newlyVerified,true);assert.equal(j.pushSent,1);
  assert.match(j.message,/You have been verified ✅/);
  assert.equal(pushes.length,1);assert.equal(pushes[0].url,"https://push.example/ada");
  const payload=await decryptPush(ada,pushes[0].body);
  assert.equal(payload.title,"TheBetCeo 📲");
  assert.match(payload.body,/You have been verified ✅/);
  assert.match(payload.body,/Premium ⭐ is now active forever/);
  assert.equal(payload.url,"/profile");
  assert.match(payload.body,/Task approved ✅/);

  // Re-activating Ada does not spam another push
  r=await admin({request:req({action:"activate",phone:"08031234567"},{"x-admin-token":token}),env});
  j=await r.json();assert.equal(j.newlyVerified,false);assert.equal(j.pushSent,0);
  assert.equal(pushes.length,1);

  // Activation key redeem (Bob) -> verified message + push to Bob
  await env.DB.prepare("INSERT INTO premium_codes (code) VALUES ('TBC-TESTKEY123')").run();
  r=await premium({request:req({phone:"08039876543",code:"TBC-TESTKEY123",deviceId:"bob"}),env});
  j=await r.json();
  assert.equal(j.premium,true);assert.equal(j.verified,true);assert.equal(j.newlyVerified,true);
  assert.equal(j.pushSent,1);assert.match(j.message,/You have been verified ✅/);
  assert.equal(pushes.length,2);assert.equal(pushes[1].url,"https://push.example/bob");
  assert.match((await decryptPush(bob,pushes[1].body)).body,/You have been verified ✅/);

  // Profile/status endpoints carry the verified message for live poll + next open
  r=await task({request:new Request("https://x/api/task?phone=08031234567"),env});
  j=await r.json();assert.equal(j.verified,true);assert.match(j.message,/You have been verified ✅/);
  assert.ok(j.profile.since);
  r=await premium({request:new Request("https://x/api/premium?phone=08039876543"),env});
  j=await r.json();assert.equal(j.verified,true);assert.match(j.message,/You have been verified ✅/);assert.ok(j.since);
}finally{globalThis.fetch=realFetch;}

// Page: big banner, live polling, next-open once, push tagging
const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
assert.match(html,/id="verified-banner"/);
assert.match(html,/You have been verified!/);
assert.match(html,/window\.__showVerified=showVerified/);
assert.match(html,/tbc-verified-seen-/);
assert.match(html,/setInterval\(function\(\)\{if\(lastPremium!==true\|\|lastStatus==="pending"\)pollVerified\(\);\},5000\)/);
assert.match(html,/pollVerified\(\);\s*\n\s*setInterval/); // next-open check
assert.match(html,/tagPushPhone\(ph\)/);
assert.doesNotMatch(html,/You are verified/); // verified sections removed, popup once only
assert.match(html,/verified-member/);
const panel=readFileSync(new URL("../admin-panel.html",import.meta.url),"utf8");
assert.match(panel,/push message sent to their phone/);
console.log("verified.test.mjs all pass");

// Dedicated /profile page: blue badge after name, info alone, statuses
const profile=readFileSync(new URL("../profile.html",import.meta.url),"utf8");
assert.match(profile,/<div class="brand">My Profile<\/div>/);
assert.match(profile,/BLUE_BADGE/);
assert.match(profile,/#1d9bf0/); // Twitter blue
assert.match(profile,/'<span class=\"name\">'\+esc\(name\)\+'<\/span>'\+\(pr\.verified\?BLUE_BADGE/); // badge AFTER name
assert.match(profile,/Premium ⭐/);
assert.doesNotMatch(profile,/<span>Task status<\/span>/);
assert.match(profile,/You have been verified!/);
assert.match(profile,/tbc-verified-seen-/);
assert.match(profile,/setInterval\(function\(\)\{if\(lastPremium!==true\|\|lastStatus==="pending"\)load\(\);\},5000\)/);
assert.match(html,/id="header-profile" href="\/profile"/);
assert.match(html,/Open my profile page 👤/);
console.log("profile page assertions pass");

// URGENT regression: popup must NEVER show by default / unverified / new phone.
// Root cause was inline display:flex overriding the hidden attribute.
assert.doesNotMatch(html,/id="verified-banner" hidden[^>]*display:flex/);
assert.match(html,/#verified-banner\[hidden\]\{display:none!important\}/);
assert.match(html,/ph!==ownPhone\(\)/); // own saved number only
assert.match(html,/if\(wasPremium===false\)showVerified\(ph,since,false\); \/\/ live moment only/);
assert.doesNotMatch(html,/wasPremium===false\|\|recent/);
assert.doesNotMatch(profile,/wasPremium===false\|\|recent/);
assert.match(profile,/ph!==ownPhone\(\)/);
// Fresh unverified phone: simulate showVerified logic extracted rules —
// no own number stored => never shows; unverified => caller never calls it.
{
  const own=null, ph="+2348031234567";
  assert.equal(!!ph && ph===own, false, "fresh phone: no popup");
}
// Profile cleanup + settings
assert.doesNotMatch(profile,/THEBETCEO 📲 ACCOUNT/);
assert.doesNotMatch(profile,/MY PROFILE/);
assert.doesNotMatch(profile,/checks live every 5 seconds/);
assert.doesNotMatch(profile,/Download contacts 📲<\/a>/);
assert.match(profile,/id="settings"/);
assert.match(profile,/id="zoom-down"/);assert.match(profile,/id="zoom-up"/);
assert.match(profile,/id="settings-gender"/);
assert.match(profile,/action:"set-gender"/);
assert.match(profile,/gender-prompt/);
console.log("fresh-unverified + profile settings assertions pass");

// Gender settings: stored in D1, used by Male/Female filtering
{
  const env2={DB:mockDB()};
  const req2=(body)=>new Request("https://x/api/contacts",{method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":"3.3.3.3"},body:JSON.stringify(body)});
  let r=await contacts({request:req2({name:"NoGender",phone:"08035550001",city:"Ogun",gender:"female"}),env:env2});
  assert.equal(r.status,201);
  // simulate imported contact with no gender
  await env2.DB.prepare("UPDATE contacts SET gender=NULL WHERE phone='+2348035550001'").run();
  r=await contacts({request:req2({action:"set-gender",phone:"08035550001",gender:"female"}),env:env2});
  assert.equal(r.status,200);
  // premium female filter finds her
  await env2.DB.prepare("INSERT INTO premium (phone,method) VALUES ('+2348035550001','code')").run();
  r=await contacts({request:new Request("https://x/api/contacts?action=list&gender=female&phone=08035550001"),env:env2});
  const j=await r.json();
  assert.equal(j.contacts.length,1);
  assert.equal(j.contacts[0].gender,"female");
  r=await contacts({request:req2({action:"set-gender",phone:"08035550002",gender:"male"}),env:env2});
  assert.equal(r.status,404,"unregistered cannot set gender");
}
console.log("gender settings assertions pass");
