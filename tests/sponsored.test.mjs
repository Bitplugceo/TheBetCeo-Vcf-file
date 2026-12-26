import assert from "node:assert";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {onRequest as sponsored} from "../functions/api/sponsored.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as premium} from "../functions/api/premium.js";
function mockDB(){const db=new DatabaseSync(":memory:");
 const prep=sql=>{let args=[];const st={bind(...a){args=a;return st;},
  async run(){const r=db.prepare(sql).run(...args.map(a=>a instanceof Uint8Array?Buffer.from(a):a));
    return{meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};},
  async first(){return db.prepare(sql).get(...args)||null;},
  async all(){return{results:db.prepare(sql).all(...args)};}};return st;};
 return {prepare:prep,async batch(stmts){const out=[];for(const s of stmts)out.push(await s.run());return out;},_db:db};}
const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
const req=(body,headers={})=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":"1.1.1.1",...headers},body:JSON.stringify(body)});
const jpg=()=>new File([new Uint8Array([0xff,0xd8,0xff,0xe0,1,2,3,4,5])],"ad.jpg",{type:"image/jpeg"});
let ipN=2;
async function apply(phone,business="Ada Fashion",text="Quality clothes, DM to order",file=jpg()){
 const fd=new FormData();fd.append("phone",phone);fd.append("business",business);
 fd.append("text",text);if(file)fd.append("picture",file);
 return sponsored({request:new Request("https://x/api/sponsored",{method:"POST",
  headers:{"cf-connecting-ip":"3.3.3."+(ipN++)},body:fd}),env});}
// defaults ₦2000 / 7 days / 5 slots, empty top
let r=await sponsored({request:new Request("https://x/api/sponsored"),env});
let j=await r.json();assert.equal(j.settings.priceNgn,2000);assert.equal(j.settings.days,7);
assert.equal(j.settings.maxSlots,5);assert.equal(j.settings.sectionVisible,true);
assert.equal(j.example.example,true);
assert.equal(j.examples.length,3); // THREE EXAMPLE awareness cards when empty
assert.equal(j.ads.length,0);assert.equal(j.visible,true);
assert.equal(j.preview,false);assert.equal(j.full,false);assert.equal(j.slotsLeft,5); // apply open
// unregistered number cannot apply
r=await apply("08031234567");assert.equal(r.status,403);
assert.match((await r.json()).message,/Save your contact/);
// register, then fake picture / missing picture rejected, real apply pending
r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.equal(r.status,201);
// registered but UNVERIFIED cannot post ads (server enforced)
r=await apply("08031234567");assert.equal(r.status,403);
j=await r.json();assert.equal(j.verified,false);assert.match(j.message,/Only verified members can post Sponsored ads/);
env.DB._db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348031234567','test')").run();
r=await apply("08031234567","Ada Fashion","Quality clothes",new File([new Uint8Array(50)],"x.jpg",{type:"image/jpeg"}));
assert.equal(r.status,415);
r=await apply("08031234567","Ada Fashion","Quality clothes",null);assert.equal(r.status,400);
r=await apply("08031234567");assert.equal(r.status,201);
j=await r.json();assert.equal(j.status,"pending");assert.equal(j.priceNgn,2000);assert.equal(j.days,7);
const adId=j.id;
// duplicate pending blocked; not public yet; image not public while pending
r=await apply("08031234567");assert.equal(r.status,409);
r=await sponsored({request:new Request("https://x/api/sponsored?phone=08031234567"),env});
j=await r.json();assert.equal(j.ads.length,0);assert.equal(j.mine.status,"pending");assert.equal(j.mine.paid,false);
r=await sponsored({request:new Request("https://x/api/sponsored?image="+adId),env});
assert.equal(r.status,404);
// pending badge count includes sponsored
r=await premium({request:new Request("https://x/api/premium?pending=1"),env});
assert.equal((await r.json()).pending,1);
// OPay paid claim
r=await sponsored({request:req({action:"paid-claim",phone:"08031234567"}),env});
assert.equal(r.status,200);
// admin: login, queue shows paid, settings configurable, approve -> live at top
r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"}),env});
const token=(await r.json()).token;assert.ok(token);
r=await admin({request:req({action:"list"}),env});assert.equal(r.status,401);
r=await admin({request:req({action:"list"},{"x-admin-token":token}),env});
j=await r.json();assert.equal(j.sponsoredQueue.length,1);assert.equal(j.sponsoredQueue[0].paid,1);
assert.equal(j.pendingCount,1);
r=await admin({request:req({action:"sponsored-settings",priceNgn:3000,days:14,maxSlots:1},{"x-admin-token":token}),env});
j=await r.json();assert.deepEqual(j.sponsoredCfg,{priceNgn:3000,days:14,maxSlots:1});
r=await admin({request:req({action:"sponsored-approve",id:adId},{"x-admin-token":token}),env});
j=await r.json();assert.equal(j.status,"live");assert.ok(j.endsAt);
// public top: sponsored label data, WhatsApp button link, picture served
r=await sponsored({request:new Request("https://x/api/sponsored?phone=08031234567"),env});
j=await r.json();assert.equal(j.ads.length,1);assert.equal(j.ads[0].business,"Ada Fashion");
assert.match(j.ads[0].whatsapp,/^https:\/\/wa\.me\/2348031234567\?text=/);
assert.equal(j.ads[0].hasImage,true);assert.equal(j.example,null);assert.deepEqual(j.examples,[]); // EXAMPLES replaced when a real ad is live
assert.equal(j.mine.status,"live");assert.equal(j.slotsLeft,0);
assert.equal(j.full,true);assert.ok(j.nextSlotAt);assert.equal(j.nextSlotAt,j.ads[0].endsAt); // countdown to earliest expiry
r=await sponsored({request:new Request("https://x/api/sponsored?image="+adId),env});
assert.equal(r.status,200);assert.equal(r.headers.get("content-type"),"image/jpeg");
// second advertiser: slots full (max 1) -> approve blocked, reject works
r=await contacts({request:req({name:"Bob",phone:"08039876543",city:"Oyo",gender:"male"}),env});
assert.equal(r.status,201);
env.DB._db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348039876543','test')").run();
r=await apply("08039876543","Bob Phones","Phones for sale, best price");
assert.equal(r.status,409);j=await r.json();assert.equal(j.full,true);assert.ok(j.nextSlotAt);
assert.match(j.error,/taken for a week/); // apply/payment gone while full
const ad2=Number(env.DB._db.prepare("INSERT INTO sponsored_ads (phone,business,ad_text) VALUES ('+2348039876543','Bob Phones','Phones')").run().lastInsertRowid);
r=await admin({request:req({action:"sponsored-approve",id:ad2},{"x-admin-token":token}),env});
assert.equal(r.status,409);assert.match((await r.json()).error,/full/);
r=await admin({request:req({action:"sponsored-reject",id:ad2},{"x-admin-token":token}),env});
assert.equal((await r.json()).status,"rejected");
// extend live ad, then auto-expire sweep removes it from top
const before=env.DB._db.prepare("SELECT ends_at FROM sponsored_ads WHERE id=?").get(adId).ends_at;
r=await admin({request:req({action:"sponsored-extend",id:adId,days:7},{"x-admin-token":token}),env});
j=await r.json();assert.equal(j.status,"live");assert.ok(j.endsAt>before);
env.DB._db.prepare("UPDATE sponsored_ads SET ends_at=datetime('now','-1 hour') WHERE id=?").run(adId);
r=await sponsored({request:new Request("https://x/api/sponsored?phone=08031234567"),env});
j=await r.json();assert.equal(j.ads.length,0);assert.equal(j.mine.status,"expired");
// can apply again after expiry; admin remove takes it off
r=await apply("08031234567","Ada Fashion 2","New stock just landed");
assert.equal(r.status,201);const ad3=(await r.json()).id;
r=await admin({request:req({action:"sponsored-approve",id:ad3},{"x-admin-token":token}),env});
assert.equal((await r.json()).status,"live");
r=await admin({request:req({action:"sponsored-remove",id:ad3},{"x-admin-token":token}),env});
assert.equal((await r.json()).status,"removed");
r=await sponsored({request:new Request("https://x/api/sponsored"),env});
assert.equal((await r.json()).ads.length,0);
// page: sponsored section is before hero (very top), label + WhatsApp + apply form
// Empty top: 3 EXAMPLE awareness cards + apply open; Hide Sponsored section hides all
r=await sponsored({request:new Request("https://x/api/sponsored"),env});
j=await r.json();assert.equal(j.ads.length,0);assert.equal(j.examples.length,3);assert.equal(j.visible,true);
assert.match(j.examples[0].business,/TheBetCeo/);assert.match(j.examples[0].whatsapp,/wa\.me/);
r=await admin({request:req({action:"sponsored-section",show:false},{"x-admin-token":token}),env});
j=await r.json();assert.equal(j.sectionVisible,false);
r=await sponsored({request:new Request("https://x/api/sponsored"),env});
j=await r.json();assert.equal(j.example,null);assert.deepEqual(j.examples,[]);
assert.equal(j.visible,false);assert.equal(j.preview,false);
r=await apply("08031234567","Ada Hidden","Section hidden, apply blocked");
assert.equal(r.status,403);
r=await admin({request:req({action:"sponsored-section",show:true},{"x-admin-token":token}),env});
assert.equal((await r.json()).sectionVisible,true);
r=await sponsored({request:new Request("https://x/api/sponsored"),env});j=await r.json();
assert.equal(j.examples.length,3);assert.equal(j.visible,true);assert.equal(j.full,false);
assert.equal(j.slotsLeft,j.settings.maxSlots);
// admin cannot approve an unverified advertiser; paid-claim also verified-only
const adU=Number(env.DB._db.prepare("INSERT INTO sponsored_ads (phone,business,ad_text) VALUES ('+2348055555555','Unverified Biz','Ads')").run().lastInsertRowid);
r=await admin({request:req({action:"sponsored-approve",id:adU},{"x-admin-token":token}),env});
assert.equal(r.status,403);assert.match((await r.json()).error,/Only verified members/);
r=await sponsored({request:req({action:"paid-claim",phone:"08055555555"}),env});
assert.equal(r.status,403);assert.equal((await r.json()).verified,false);
env.DB._db.prepare("DELETE FROM sponsored_ads WHERE id=?").run(adU);
const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
assert.match(html,/SPONSORED · EXAMPLE/);
assert.match(html,/overflow-x:auto;scroll-snap-type:x mandatory/); // compact swipe strip, no tall stack
assert.match(html,/flex:0 0 min\(72vw,262px\)/);
assert.match(html,/Swipe sideways to see all/);
assert.ok(html.indexOf('id="sponsored"')<html.indexOf('class="hero"'),"sponsored must be above hero");
assert.match(html,/SPONSORED/);assert.match(html,/Chat on WhatsApp/);
assert.match(html,/sponsored-apply/);assert.match(html,/6112434689/);
assert.doesNotMatch(html,/top slot\(s\) free/); // never say free — they are paying
assert.match(html,/SPONSORED · TOP 5 ONLY/);
assert.match(html,/id="sponsored-slots"/); // live remaining count urgency in public header
assert.match(html,/Top 5 only Hurry to secure the slot for a week 🤝/);
assert.match(html,/5\/5 left hurry/); // initial pill
assert.ok(html.includes('left+"/"+maxSlots+" left hurry!"')); // X/5 left hurry, e.g. 4/5
assert.match(html,/Slots Full — Check back next week/);
assert.match(html,/Slots Full<br>Check back next week/); // countdown box when full
assert.match(html,/id="sponsored-countdown"/);
assert.match(html,/Next slot opens in/);
assert.match(html,/sponsored-apply-box"\).*hidden=full/);
assert.match(html,/₦2,000 for a week/);
assert.match(html,/Only verified members can post Sponsored ads/);
assert.match(html,/id="sponsored-verify-first"/);assert.match(html,/Get verified first ✅/);
assert.match(html,/html:not\(\.verified-member\) #sponsored-apply-box/);
assert.match(html,/sponsored-verify-first"\)\)\$\("sponsored-verify-first"\)\.hidden=full/);
assert.doesNotMatch(html,/7 days/); // public wording: for a week
const panel=readFileSync(new URL("../admin-panel.html",import.meta.url),"utf8");
assert.match(panel,/Sponsored ads \(top of page\)/);
assert.match(panel,/Max slots/);
assert.match(panel,/sponsored-approve/);assert.match(panel,/sponsored-settings/);
assert.match(panel,/Hide Sponsored section/);assert.match(panel,/3 EXAMPLE awareness cards/);
assert.match(panel,/Payment collected/);
assert.match(html,/id="sponsored" hidden/); // no flash before API decides
assert.match(html,/id="nav-sponsored" hidden/);
assert.match(html,/sponsoredVisible/);
assert.match(html,/nav-sponsored/);
console.log("sponsored.test.mjs all pass");
