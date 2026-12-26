import assert from "node:assert";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {onRequest as photo} from "../functions/api/profile-photo.js";
import {onRequest as contacts,contactName} from "../functions/api/contacts.js";
import {onRequest as admin} from "../functions/api/admin.js";

function mockDB(){const db=new DatabaseSync(":memory:");
 const prep=sql=>{let args=[];const st={bind(...a){args=a;return st;},
  async run(){const r=db.prepare(sql).run(...args);return{meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};},
  async first(){return db.prepare(sql).get(...args)||null;},
  async all(){return{results:db.prepare(sql).all(...args)};}};return st;};
 return {prepare:prep,async batch(s){const o=[];for(const x of s)o.push(await x.run());return o;}};}
const env={DB:mockDB()};
const jpeg=new Uint8Array([0xff,0xd8,0xff,0xe0,1,2,3,4,5]);
const up=(phone,bytes,type="image/jpeg",token="")=>{const fd=new FormData();
 fd.append("phone",phone);fd.append("photo",new File([bytes],"p.jpg",{type}));
 return photo({request:new Request("https://x/api/profile-photo",{method:"POST",
  headers:{"cf-connecting-ip":"3.3.3.3",...(token?{"x-photo-token":token}:{})},body:fd}),env});};

// fake image rejected
let r=await up("08031234567",new TextEncoder().encode("not a photo"));
assert.equal(r.status,415);
// first upload issues private token
r=await up("08031234567",jpeg);assert.equal(r.status,201);
const {token}=await r.json();assert.ok(token);
// private: no token / wrong token cannot read or change
r=await photo({request:new Request("https://x/api/profile-photo?phone=08031234567"),env});
assert.equal(r.status,401);
r=await photo({request:new Request("https://x/api/profile-photo?phone=08031234567",{headers:{"x-photo-token":"wrong"}}),env});
assert.equal(r.status,401);
r=await up("08031234567",jpeg);assert.equal(r.status,403);
// owner token reads + changes
r=await photo({request:new Request("https://x/api/profile-photo?phone=08031234567",{headers:{"x-photo-token":token}}),env});
assert.equal(r.status,200);assert.equal(r.headers.get("content-type"),"image/jpeg");
assert.match(r.headers.get("cache-control"),/private/);
r=await up("08031234567",jpeg,"image/jpeg",token);assert.equal(r.status,200);

// Verified badge AFTER name in downloaded list
const req=(body)=>new Request("https://x/api",{method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":"4.4.4.4"},body:JSON.stringify(body)});
r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.equal(r.status,201);
await env.DB.prepare("INSERT INTO premium (phone,method) VALUES ('+2348031234567','paystack')").run();
r=await contacts({request:new Request("https://x/api/contacts?action=list&phone=08031234567"),env});
const list=(await r.json()).contacts;
assert.equal(list[0].name,"Ada ✅.TBC"); // badge AFTER name

// Pages: picture upload resized, Activated by TheBetCeo, badge after name,
// verified message once, verified = share instead of task
const profile=readFileSync(new URL("../profile.html",import.meta.url),"utf8");
assert.match(profile,/Add \/ change picture/);
assert.match(profile,/c\.width=c\.height=512/); // resized on phone
assert.match(profile,/\/api\/profile-photo/);
assert.match(profile,/Activated by TheBetCeo/);
assert.doesNotMatch(profile,/Activated by Diana|Approved by Diana|Diana verifies|Diana is reviewing/);
assert.match(profile,/'<span class="name">'\+esc\(name\)\+'<\/span>'\+\(pr\.verified\?BLUE_BADGE:""\)/); // badge AFTER name
assert.match(profile,/Share the page to your loved ones/);
assert.match(profile,/id="share-btn"/);
assert.match(profile,/id="task-link"[^>]*hidden/); // hidden by default, never flashes for verified
assert.match(profile,/tl\.remove\(\)/); // verified: removed permanently, no flash
assert.match(profile,/\[hidden\]\{display:none!important\}/); // .btn display cannot override hidden
assert.match(profile,/main\{width:100%;max-width:none/); // full screen width, not slim card
assert.match(profile,/id="gender-settings" hidden/); // gender settings hidden by default
assert.match(profile,/tbc-gender-saved-/); // once saved, hidden forever
assert.match(profile,/st\.hidden=true;st\.textContent=""/); // no verified section
assert.doesNotMatch(profile,/Premium ⭐ active forever · Verified account\. Share/);
const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
assert.match(html,/Share the page to your loved ones/);
assert.match(html,/id="share-loved-btn"/);
assert.doesNotMatch(html,/Diana reviews|Diana is reviewing|Diana verifies|only Diana sees/);
assert.doesNotMatch(html,/Premium ⭐ active forever · Verified account/);
assert.match(profile,/id="signin-form"/);
assert.match(profile,/\$\("signin-form"\)\.hidden=signedIn/); // form only if not signed in
assert.match(profile,/id="change-account" hidden>Change account/);
assert.match(html,/applyPremiumView/);
assert.match(html,/html\.verified-member #premium \.card>\*:not\(#verified-keep\)/); // immediate, before paint
assert.match(html,/\["profile-card","share-loved","premium-hide","open-profile"\]/); // keep only profile+share+hide
assert.match(html,/\[\.\.\.card\.children\]\.forEach\(el=>\{if\(el!==keep\)el\.remove\(\);\}\)/); // removed permanently
assert.doesNotMatch(html,/You are verified/);
assert.doesNotMatch(html,/in front of/);assert.doesNotMatch(profile,/in front of/);
assert.match(profile,/<circle cx="12" cy="12" r="10" fill="#1d9bf0"\/>/); assert.doesNotMatch(profile,/Your picture is private/);
assert.match(html,/<circle cx="12" cy="12" r="10" fill="#1d9bf0"\/>/); assert.match(html,/rel="prefetch" href="\/profile"/);
assert.match(html,/window\.__applyPremiumView=applyPremiumView/);
// .TBC exactly once, badge after name only
assert.equal(contactName("Ada","+2348031234567",false),"Ada.TBC");
assert.equal(contactName("Ada.TBC.TBC","+2348031234567",false),"Ada.TBC");
assert.equal(contactName("✅ ✅ Ada ✅.TBC","+2348031234567",true),"Ada ✅.TBC");
assert.equal(contactName("Whatever","+2347069260719",true),"TheBetCeo ✅");
// Admin remove contacts (search + list), owner kept, auth required
const aenv={DB:env.DB,ADMIN_CODE:"OwnerPin9"};
let ar=await admin({request:req({action:"remove-contacts",phones:["08031234567"]}),env:aenv});
assert.equal(ar.status,401);
ar=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"d"}),env:aenv});
const atok=(await ar.json()).token;
const areq=(body)=>new Request("https://x/api",{method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":"5.5.5.5","x-admin-token":atok},body:JSON.stringify(body)});
ar=await admin({request:areq({action:"search-contacts",query:"Ada"}),env:aenv});
assert.equal((await ar.json()).contacts.length,1);
ar=await admin({request:areq({action:"remove-contacts",text:"08031234567\n07069260719\n08030000000"}),env:aenv});
const aj=await ar.json();assert.equal(aj.removed,1);assert.equal(aj.notFound.length,2);
const panel=readFileSync(new URL("../admin-panel.html",import.meta.url),"utf8");
assert.match(panel,/Remove contacts/);assert.match(panel,/remove-list/);
console.log("profile.test.mjs all pass");

// Picture persistence: local backup + proof-code restore + header space
assert.match(profile,/tbc-photo-data-/);
assert.match(profile,/x-proof-code/);
assert.match(profile,/padding:calc\(52px \+ env\(safe-area-inset-top\)\)/);
// Share sits fixed at bottom of profile screen, content padded clear
assert.match(profile,/\.share-box\{position:fixed;left:4vw;right:4vw;bottom:calc\(10px \+ env\(safe-area-inset-bottom\)\)/);
assert.match(profile,/body\.share-fixed \.card\{padding-bottom:calc\(270px \+ env\(safe-area-inset-bottom\)\)\}/);
assert.match(profile,/classList\.toggle\("share-fixed",!!j\.premium\)/);
