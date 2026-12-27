import assert from "node:assert/strict";
import {mockDB,makeDocument,makeStorage,flush,readPage,paymentAccount,ownerPhone,scriptContaining,validJpegBytes,logIn} from "./helpers.test.mjs";
import {readFileSync} from "node:fs";
import {onRequest as sponsored} from "../functions/api/sponsored.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as premium} from "../functions/api/premium.js";
const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
const req=(body,headers={})=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":"1.1.1.1",...headers},body:JSON.stringify(body)});
const jpgBytes=validJpegBytes();
const jpg=()=>new File([jpgBytes],"ad.jpg",{type:"image/jpeg"});
const KEYS={};
let ipN=2;
async function apply(phone,business="Ada Fashion",text="Quality clothes, DM to order",file=jpg()){
 const fd=new FormData();fd.append("phone",phone);fd.append("business",business);
 fd.append("text",text);if(file)fd.append("picture",file);
 return sponsored({request:new Request("https://x/api/sponsored",{method:"POST",
  headers:{"cf-connecting-ip":"3.3.3."+(ipN++),...(KEYS[phone]?{"x-device-token":KEYS[phone]}:{})},body:fd}),env});}
// defaults ₦2000 / 7 days / 5 slots, empty top
let r=await sponsored({request:new Request("https://x/api/sponsored"),env});
let j=await r.json();assert.strictEqual(j.settings.priceNgn,2000);assert.strictEqual(j.settings.days,7);
assert.strictEqual(j.settings.maxSlots,5);assert.strictEqual(j.settings.sectionVisible,true);
assert.strictEqual(j.example.example,true);
assert.strictEqual(j.examples.length,3); // THREE EXAMPLE awareness cards when empty
assert.strictEqual(new Set(j.examples.map(e=>e.business)).size,3,"example businesses distinct");
for(const ex of j.examples){
  assert.strictEqual(ex.example,true);
  assert.ok(ex.text.length>20,"example text present");
  assert.strictEqual(ex.whatsapp,null,"an example has no chat: its button says No ads yet");
}
assert.strictEqual(j.ads.length,0);assert.strictEqual(j.visible,true);
assert.strictEqual(j.preview,false);assert.strictEqual(j.full,false);assert.strictEqual(j.slotsLeft,5); // apply open
// nobody applies without a login; an account that is no contact is told so
r=await apply("08031234567");assert.strictEqual(r.status,401);assert.strictEqual((await r.json()).needLogin,true);
KEYS["08031234567"]=await logIn(env,"+2348031234567");
env.DB._db.prepare("DELETE FROM contacts").run();
r=await apply("08031234567");assert.strictEqual(r.status,403);
assert.match((await r.json()).message,/Save your contact/);
// register, then fake picture / missing picture rejected, real apply pending
r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.strictEqual(r.status,201);
// registered but UNVERIFIED cannot post ads (server enforced)
r=await apply("08031234567");assert.strictEqual(r.status,403);
j=await r.json();assert.strictEqual(j.verified,false);assert.match(j.message,/Only verified members can post Sponsored ads/);
env.DB._db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348031234567','test')").run();
r=await apply("08031234567","Ada Fashion","Quality clothes",new File([new Uint8Array(50)],"x.jpg",{type:"image/jpeg"}));
assert.strictEqual(r.status,415);
r=await apply("08031234567","Ada Fashion","Quality clothes",null);assert.strictEqual(r.status,400);
r=await apply("08031234567");assert.strictEqual(r.status,201);
j=await r.json();assert.strictEqual(j.status,"pending");assert.strictEqual(j.priceNgn,2000);assert.strictEqual(j.days,7);
const adId=j.id;
// duplicate pending blocked; not public yet; image not public while pending
r=await apply("08031234567");assert.strictEqual(r.status,409);
r=await sponsored({request:new Request("https://x/api/sponsored?phone=08031234567"),env});
j=await r.json();assert.strictEqual(j.mine,null,
  "mine is private: knowing the number alone returns null");
r=await sponsored({request:new Request("https://x/api/sponsored?phone=08031234567",
  {headers:{"x-device-token":KEYS["08031234567"]}}),env});
j=await r.json();assert.strictEqual(j.ads.length,0);assert.strictEqual(j.mine.status,"pending");assert.strictEqual(j.mine.paid,false);
r=await sponsored({request:new Request("https://x/api/sponsored?image="+adId),env});
assert.strictEqual(r.status,404);
// pending badge count includes sponsored
r=await premium({request:new Request("https://x/api/premium?pending=1"),env});
assert.strictEqual((await r.json()).pending,1);
// OPay paid claim
r=await sponsored({request:req({action:"paid-claim",phone:"08031234567",deviceToken:KEYS["08031234567"]}),env});
assert.strictEqual(r.status,200);
// admin: login, queue shows paid, settings configurable, approve -> live at top
r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"}),env});
const token=(await r.json()).token;assert.ok(token);
r=await admin({request:req({action:"list"}),env});assert.strictEqual(r.status,401);
r=await admin({request:req({action:"list"},{"x-admin-token":token}),env});
j=await r.json();assert.strictEqual(j.sponsoredQueue.length,1);assert.strictEqual(j.sponsoredQueue[0].paid,1);
assert.strictEqual(j.pendingCount,1);
r=await admin({request:req({action:"sponsored-settings",priceNgn:3000,days:14,maxSlots:1},{"x-admin-token":token}),env});
j=await r.json();assert.deepStrictEqual(j.sponsoredCfg,{priceNgn:3000,days:14,maxSlots:1,showExample:true,sectionVisible:true,previewFull:false,previewEndsAt:null});
const approveStart=Date.now();
r=await admin({request:req({action:"sponsored-approve",id:adId,
  paymentCollected:true,amountNgn:2000},{"x-admin-token":token}),env});
j=await r.json();assert.strictEqual(j.status,"live");assert.ok(j.endsAt);
{ // 156: ad applied at 7 days ends 7 days out (14-day case below)
  const endsMs=new Date(j.endsAt.replace(" ","T")+"Z").getTime();
  assert.ok(Math.abs(endsMs-(approveStart+7*864e5))<10000,
    "7-day ad ends in 7 days: "+j.endsAt);
  const ledger=env.DB._db.prepare(
    "SELECT kind,method,amount_ngn FROM revenue_events WHERE ref=?").get("sponsored:"+adId);
  assert.ok(ledger,"ticked sponsored approve records revenue");
  assert.strictEqual(ledger.amount_ngn,2000,"sponsored revenue exact amount");
  assert.strictEqual(ledger.kind,"sponsored");
}
// public top: sponsored label data, WhatsApp button link, picture served
r=await sponsored({request:new Request("https://x/api/sponsored?phone=08031234567",
  {headers:{"x-device-token":KEYS["08031234567"]}}),env});
j=await r.json();assert.strictEqual(j.ads.length,1);assert.strictEqual(j.ads[0].business,"Ada Fashion");
assert.match(j.ads[0].whatsapp,/^https:\/\/wa\.me\/2348031234567\?text=/);
assert.strictEqual(j.ads[0].hasImage,true);assert.strictEqual(j.example,null);assert.deepStrictEqual(j.examples,[]); // EXAMPLES replaced when a real ad is live
assert.strictEqual(j.mine.status,"live");assert.strictEqual(j.slotsLeft,0);
assert.strictEqual(j.full,true);assert.ok(j.nextSlotAt);assert.strictEqual(j.nextSlotAt,j.ads[0].endsAt); // countdown to earliest expiry
r=await sponsored({request:new Request("https://x/api/sponsored?image="+adId),env});
assert.strictEqual(r.status,200);assert.strictEqual(r.headers.get("content-type"),"image/jpeg");
assert.deepStrictEqual([...new Uint8Array(await r.arrayBuffer())],[...jpgBytes],
  "ad image bytes roundtrip exact");
// second advertiser: slots full (max 1) -> approve blocked, reject works
r=await contacts({request:req({name:"Bob",phone:"08039876543",city:"Oyo",gender:"male"}),env});
assert.strictEqual(r.status,201);
env.DB._db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348039876543','test')").run();
KEYS["08039876543"]=await logIn(env,"+2348039876543",{name:"Bob",city:"Oyo",gender:"male"});
// Bob's login opens nothing of Ada's.
r=await sponsored({request:new Request("https://x/api/sponsored?phone=08031234567",{headers:{"x-device-token":KEYS["08039876543"]}}),env});
assert.strictEqual((await r.json()).mine,null);
r=await sponsored({request:req({action:"paid-claim",phone:"08031234567",deviceToken:KEYS["08039876543"]}),env});
assert.strictEqual(r.status,401);
r=await apply("08039876543","Bob Phones","Phones for sale, best price");
assert.strictEqual(r.status,409);j=await r.json();assert.strictEqual(j.full,true);assert.ok(j.nextSlotAt);
assert.match(j.error,/taken for a week/); // apply/payment gone while full
const ad2=Number(env.DB._db.prepare("INSERT INTO sponsored_ads (phone,business,ad_text) VALUES ('+2348039876543','Bob Phones','Phones')").run().lastInsertRowid);
r=await admin({request:req({action:"sponsored-approve",id:ad2},{"x-admin-token":token}),env});
assert.strictEqual(r.status,409);assert.match((await r.json()).error,/full/);
r=await admin({request:req({action:"sponsored-reject",id:ad2},{"x-admin-token":token}),env});
assert.strictEqual((await r.json()).status,"rejected");
// extend live ad, then auto-expire sweep removes it from top
const before=env.DB._db.prepare("SELECT ends_at FROM sponsored_ads WHERE id=?").get(adId).ends_at;
r=await admin({request:req({action:"sponsored-extend",id:adId,days:7},{"x-admin-token":token}),env});
j=await r.json();assert.strictEqual(j.status,"live");
assert.strictEqual(j.endsAt,
  new Date(new Date(before.replace(" ","T")+"Z").getTime()+7*864e5)
    .toISOString().slice(0,19).replace("T"," "),
  "extend adds exactly 7 days to the previous end");
env.DB._db.prepare("UPDATE sponsored_ads SET ends_at=datetime('now','-1 hour') WHERE id=?").run(adId);
r=await sponsored({request:new Request("https://x/api/sponsored?phone=08031234567",
  {headers:{"x-device-token":KEYS["08031234567"]}}),env});
j=await r.json();assert.strictEqual(j.ads.length,0);assert.strictEqual(j.mine.status,"expired");
// can apply again after expiry; admin remove takes it off
r=await apply("08031234567","Ada Fashion 2","New stock just landed");
assert.strictEqual(r.status,201);const ad3=(await r.json()).id;
r=await admin({request:req({action:"sponsored-approve",id:ad3},{"x-admin-token":token}),env});
assert.strictEqual(r.status,409,"payment not confirmed: not live");j=await r.json();
assert.strictEqual(j.unpaid,true);assert.strictEqual(j.needConfirm,true);
assert.strictEqual(env.DB._db.prepare("SELECT status FROM sponsored_ads WHERE id=?").get(ad3).status,"pending");
r=await admin({request:req({action:"sponsored-approve",id:ad3,allowUnpaid:true},{"x-admin-token":token}),env});
assert.strictEqual((await r.json()).status,"live","the owner may give a free ad on purpose");
r=await admin({request:req({action:"sponsored-remove",id:ad3},{"x-admin-token":token}),env});
assert.strictEqual((await r.json()).status,"removed");
assert.strictEqual(env.DB._db.prepare("SELECT image_data FROM sponsored_ads WHERE id=?").get(ad3).image_data,null,"deleted ad keeps no picture");
assert.strictEqual((await sponsored({request:new Request("https://x/api/sponsored?image="+ad3),env})).status,404,"deleted ad: picture gone at once");
r=await sponsored({request:new Request("https://x/api/sponsored"),env});
assert.strictEqual((await r.json()).ads.length,0);
// page: sponsored section is before hero (very top), label + WhatsApp + apply form
// Empty top: 3 EXAMPLE awareness cards + apply open; Hide Sponsored section hides all
r=await sponsored({request:new Request("https://x/api/sponsored"),env});
j=await r.json();assert.strictEqual(j.ads.length,0);assert.strictEqual(j.examples.length,3);assert.strictEqual(j.visible,true);
assert.match(j.examples[0].business,/TheBetCeo/);assert.strictEqual(j.examples[0].whatsapp,null);
r=await admin({request:req({action:"sponsored-section",show:false},{"x-admin-token":token}),env});
j=await r.json();assert.strictEqual(j.sectionVisible,false);
r=await sponsored({request:new Request("https://x/api/sponsored"),env});
j=await r.json();assert.strictEqual(j.example,null);assert.deepStrictEqual(j.examples,[]);
assert.strictEqual(j.visible,false);assert.strictEqual(j.preview,false);
r=await apply("08031234567","Ada Hidden","Section hidden, apply blocked");
assert.strictEqual(r.status,403);
r=await admin({request:req({action:"sponsored-section",show:true},{"x-admin-token":token}),env});
assert.strictEqual((await r.json()).sectionVisible,true);
r=await sponsored({request:new Request("https://x/api/sponsored"),env});j=await r.json();
assert.strictEqual(j.examples.length,3);assert.strictEqual(j.visible,true);assert.strictEqual(j.full,false);
assert.strictEqual(j.slotsLeft,j.settings.maxSlots);
// admin cannot approve an unverified advertiser; paid-claim also verified-only
const adU=Number(env.DB._db.prepare("INSERT INTO sponsored_ads (phone,business,ad_text) VALUES ('+2348055512345','Unverified Biz','Ads')").run().lastInsertRowid);
r=await admin({request:req({action:"sponsored-approve",id:adU},{"x-admin-token":token}),env});
assert.strictEqual(r.status,403);assert.match((await r.json()).error,/Only verified members/);
r=await sponsored({request:req({action:"paid-claim",phone:"08055512345",deviceToken:await logIn(env,"+2348055512345",{name:"Biz"})}),env});
assert.strictEqual(r.status,403);assert.strictEqual((await r.json()).verified,false);
env.DB._db.prepare("DELETE FROM sponsored_ads WHERE id=?").run(adU);
const html=readPage("index.html");
assert.match(html,/SPONSORED · EXAMPLE/);
assert.match(html,/overflow-x:auto;scroll-snap-type:x mandatory/); // compact swipe strip, no tall stack
assert.match(html,/flex:0 0 min\(72vw,262px\)/);
assert.match(html,/Swipe sideways to see all/);
assert.ok(html.indexOf('id="sponsored"')<html.indexOf('class="hero"'),"sponsored must be above hero");
assert.match(html,/SPONSORED/);assert.match(html,/Chat on WhatsApp/);
assert.match(html,/sponsored-apply/);
assert.ok(html.split(paymentAccount()).length-1>=2,
  "payment account visible + in copy handler (derived, issue 167)");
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

// ---- 156: 14-day duration, hide-while-live, unauth actions, analytics ----
{
  const env2={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
  const req2=(body,headers={})=>new Request("https://x/api",{method:"POST",
    headers:{"content-type":"application/json","cf-connecting-ip":"4.4.4.4",...headers},
    body:JSON.stringify(body)});
  let rr;const key2=await logIn(env2,"+2348031234567");
  env2.DB._db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348031234567','test')").run();
  rr=await admin({request:req2({action:"login",code:"OwnerPin9",deviceId:"d"}),env:env2});
  const tok2=(await rr.json()).token,H2={"x-admin-token":tok2};
  rr=await admin({request:req2({action:"sponsored-settings",priceNgn:3000,days:14,maxSlots:5},H2),env:env2});
  assert.strictEqual(rr.status,200);
  const fd=new FormData();fd.append("phone","08031234567");
  fd.append("business","Ada Fashion");fd.append("text","Quality clothes");
  fd.append("picture",jpg());fd.append("deviceToken",key2);
  rr=await sponsored({request:new Request("https://x/api/sponsored",
    {method:"POST",headers:{"cf-connecting-ip":"4.4.4.5"},body:fd}),env:env2});
  assert.strictEqual(rr.status,201);
  const ad14=(await rr.json()).id;
  // Unauthenticated sponsored actions: all 401, state unchanged (156)
  for(const action of ["sponsored-approve","sponsored-reject","sponsored-extend",
      "sponsored-remove","sponsored-settings","sponsored-section"]){
    rr=await admin({request:req2({action,id:ad14,priceNgn:1,days:1,maxSlots:1,show:false}),env:env2});
    assert.strictEqual(rr.status,401,action+" requires admin auth");
  }
  assert.strictEqual(env2.DB._db.prepare(
    "SELECT status FROM sponsored_ads WHERE id=?").get(ad14).status,"pending",
    "unauthenticated actions changed nothing");
  const start14=Date.now();
  rr=await admin({request:req2({action:"sponsored-approve",id:ad14,
    paymentCollected:true,amountNgn:3000},H2),env:env2});
  const j14=await rr.json();assert.strictEqual(j14.status,"live");
  const ends14=new Date(j14.endsAt.replace(" ","T")+"Z").getTime();
  assert.ok(Math.abs(ends14-(start14+14*864e5))<10000,
    "paid 14 days ends in 14 days, not 7: "+j14.endsAt);
  // Analytics sponsored revenue includes the ticked ad exactly
  rr=await admin({request:req2({action:"analytics"},H2),env:env2});
  const an=(await rr.json()).analytics;
  assert.strictEqual(an.revenue.lifetime.sponsoredNgn,3000);
  assert.strictEqual(an.revenue.lifetime.sponsoredSales,1);
  // Hide section while the ad is LIVE: public sees zero ads
  rr=await sponsored({request:new Request("https://x/api/sponsored"),env:env2});
  assert.strictEqual((await rr.json()).ads.length,1);
  rr=await admin({request:req2({action:"sponsored-section",show:false},H2),env:env2});
  assert.strictEqual((await rr.json()).sectionVisible,false);
  rr=await sponsored({request:new Request("https://x/api/sponsored"),env:env2});
  const hidden=await rr.json();
  assert.deepStrictEqual(hidden.ads,[],"hidden section serves zero live ads");
  assert.strictEqual(hidden.visible,false);
  assert.deepStrictEqual(hidden.examples,[]);
  {const id=env2.DB._db.prepare("SELECT id FROM sponsored_ads WHERE status='live' LIMIT 1").get().id;
    assert.strictEqual((await sponsored({request:new Request("https://x/api/sponsored?image="+id),env:env2})).status,404,"no picture while the section is hidden");}
  rr=await admin({request:req2({action:"sponsored-section",show:true},H2),env:env2});
  rr=await sponsored({request:new Request("https://x/api/sponsored"),env:env2});
  assert.strictEqual((await rr.json()).ads.length,1,"ad returns when section shown");
}

// ---- 157: execute sponsored render/countdown/copy with stub API+clock ----
{
  const doc=makeDocument(html);
  let nowMs=Date.UTC(2026,11,28,12,0,0);
  class FakeDate extends Date{static now(){return nowMs;}}
  const endsAt=new Date(nowMs+2*864e5+3*3600e3+4*60000+5000)
    .toISOString().slice(0,19).replace("T"," ");
  let fetchCount=0;
  const payload={ads:[{id:1,business:"Ada Fashion",text:"Clothes",name:"Ada ✅",
      city:"Lagos",endsAt,hasImage:true,
      whatsapp:"https://wa.me/2348031234567?text=hi"}],
    examples:[],example:null,visible:true,slotsLeft:0,full:true,nextSlotAt:endsAt,
    settings:{priceNgn:3000,days:14,maxSlots:5,sectionVisible:true},mine:null};
  const intervals=new Map();let nextTimer=1;
  const copied=[];
  const script=scriptContaining(html,"sponsored-countdown");
  const timeouts=[];
  new Function("document","localStorage","window","navigator","fetch",
    "setInterval","clearInterval","setTimeout","location","Date","Image",script)(
    doc,makeStorage(),{__tbcCopyText:async t=>{copied.push(t);return true;},__tbcFlash:(b,t)=>{b.textContent=t;}},{clipboard:{writeText:async t=>{copied.push(t);}}},
    async()=>{fetchCount++;return new Response(JSON.stringify(payload),
      {status:200,headers:{"content-type":"application/json"}});},
    (fn,ms)=>{const id=nextTimer++;intervals.set(id,{fn,ms});return id;},
    id=>intervals.delete(id),(fn,ms)=>{timeouts.push({fn,ms});return timeouts.length;},
    {href:""},FakeDate,class{});
  await flush();
  assert.strictEqual(doc.getElementById("sponsored").hidden,false);
  assert.strictEqual(doc.getElementById("sponsored-price").textContent,"₦3,000 for 2 weeks",
    "price/duration text from API settings, not hardcoded");
  assert.match(doc.getElementById("sponsored-slots").textContent,/Slots Full/);
  assert.strictEqual(doc.getElementById("sponsored-apply-box").hidden,true,
    "apply box hidden when full");
  assert.strictEqual(doc.getElementById("sponsored-verify-first").hidden,true);
  const box=doc.getElementById("sponsored-countdown");
  assert.strictEqual(box.hidden,false,"countdown shown when full");
  assert.match(box.innerHTML,/Next slot opens in 2d 3h 4m 5s/,
    "countdown exact: "+box.innerHTML);
  assert.match(doc.getElementById("sponsored-list").innerHTML,/Ada Fashion/);
  assert.match(doc.getElementById("sponsored-list").innerHTML,/Chat on WhatsApp/);
  // Tick one second: countdown decrements (dead countdown would fail)
  const tick=[...intervals.values()].find(t=>t.ms===1000);
  assert.ok(tick,"1s countdown interval registered");
  nowMs+=1000;tick.fn();
  assert.match(box.innerHTML,/Next slot opens in 2d 3h 4m 4s/,"countdown ticks down");
  // Expiry: slot opening triggers a reload of the sponsored data
  const beforeFetches=fetchCount;
  nowMs=new Date(endsAt.replace(" ","T")+"Z").getTime()+1000;
  tick.fn();await flush();
  assert.match(box.textContent,/slot is opening/i);
  assert.ok(timeouts.length>=1,"countdown expiry schedules a reload");
  timeouts[timeouts.length-1].fn();await flush();
  assert.ok(fetchCount>beforeFetches,"countdown expiry reloads sponsored data");
  // Copy button copies the derived payment account exactly
  await doc.getElementById("sponsored-copy").click();await flush();
  assert.deepStrictEqual(copied,[paymentAccount()],
    "copy writes the account shown on the page");
}
// Round-2 issue 142: render EVERY slots-left state (0,1,4,5 of 5)
// through the real script and assert exact pill/urgency/visibility —
// an inverted partial count (1 left shown as 4/5) fails. Then execute
// the apply submission and assert the exact FormData sent.
{
  const script=scriptContaining(html,"sponsored-countdown");
  async function renderSlots(left){
    const doc=makeDocument(html);
    const payload={ads:[],examples:[],example:null,visible:true,
      slotsLeft:left,full:left===0,
      nextSlotAt:new Date(Date.now()+864e5).toISOString().slice(0,19).replace("T"," "),
      settings:{priceNgn:2000,days:7,maxSlots:5,sectionVisible:true},mine:null};
    const posts=[];
    const storage=makeStorage({"bitplug-my-phone":"+2348031234567",
      "tbc-device-token-+2348031234567":"a".repeat(64)});
    new Function("document","localStorage","window","navigator","fetch",
      "setInterval","clearInterval","setTimeout","location","Date","Image",script)(
      doc,storage,{__tbcProofFields:ph=>{const deviceToken=storage.getItem("tbc-device-token-"+ph);return deviceToken?{deviceToken}:{};}},{clipboard:{writeText:async()=>{}}},
      async(url,opts={})=>{
        if(opts.method==="POST"){
          posts.push({url,body:opts.body});
          return new Response(JSON.stringify(
            {message:"Application received ✅ Now pay and send proof."}),
            {status:201,headers:{"content-type":"application/json"}});
        }
        return new Response(JSON.stringify(payload),
          {status:200,headers:{"content-type":"application/json"}});
      },
      ()=>1,()=>{},(fn,ms)=>{const t=setTimeout(fn,ms);if(t.unref)t.unref();return t;},
      {href:""},Date,class{set src(v){this.width=600;this.height=400;queueMicrotask(()=>this.onload());}});
    await flush();
    return {doc,posts,storage};
  }
  for(const left of [0,1,4,5]){
    const {doc}=await renderSlots(left);
    assert.strictEqual(doc.getElementById("sponsored").hidden,false,
      left+" left: section visible");
    assert.strictEqual(doc.getElementById("sponsored-slots").textContent,
      left===0?"⛔ Slots Full — Check back next week"
        :"🔥 "+left+"/5 left hurry!",
      left+" left: exact slots pill");
    assert.strictEqual(doc.getElementById("sponsored-urgency").textContent,
      left===0?"Slots Full — Check back next week ⏳"
        :"Top 5 only Hurry to secure the slot for a week 🤝",
      left+" left: exact urgency text");
    assert.strictEqual(doc.getElementById("sponsored-apply-box").hidden,
      left===0,left+" left: apply box hidden only when full");
    assert.strictEqual(doc.getElementById("sponsored-verify-first").hidden,
      left===0,left+" left: verify-first hidden only when full");
    assert.strictEqual(doc.getElementById("sponsored-countdown").hidden,
      left!==0,left+" left: countdown shown only when full");
  }
  // Apply submission wiring executed: validation first, then exact
  // FormData (normalised phone, business, text, picture, proof).
  const {doc,posts}=await renderSlots(1);
  doc.getElementById("sponsored-phone").value="08031234567";
  doc.getElementById("sponsored-business").value="  ";
  doc.getElementById("sponsored-text").value="Quality clothes, DM to order";
  doc.getElementById("sponsored-picture").files=[jpg()];
  await doc.getElementById("sponsored-apply").click();await flush();
  assert.strictEqual(posts.length,0,"blank business sends nothing");
  assert.strictEqual(doc.getElementById("sponsored-status").textContent,
    "Write your business name.");
  doc.getElementById("sponsored-business").value="Ada Fashion";
  await doc.getElementById("sponsored-apply").click();await flush();
  assert.strictEqual(posts.length,1,"apply POST sent exactly once");
  assert.strictEqual(posts[0].url,"/api/sponsored");
  const fd=posts[0].body;
  assert.ok(fd instanceof FormData,"apply body is FormData");
  assert.strictEqual(fd.get("phone"),"+2348031234567",
    "apply phone normalised exactly");
  assert.strictEqual(fd.get("business"),"Ada Fashion");
  assert.strictEqual(fd.get("text"),"Quality clothes, DM to order");
  assert.strictEqual(fd.get("deviceToken"),"a".repeat(64),"apply carries the login");
  const pic=fd.get("picture");
  assert.strictEqual(pic.name,"ad.jpg","apply picture file exact");
  assert.strictEqual(pic.type,"image/jpeg");
  assert.strictEqual(pic.size,jpgBytes.length);
  assert.deepStrictEqual([...fd.keys()].sort(),
    ["business","deviceToken","phone","picture","text"],
    "apply FormData carries exactly the expected fields");
  assert.strictEqual(doc.getElementById("sponsored-status").textContent,
    "Application received ✅ Now pay and send proof.");
  assert.strictEqual(doc.getElementById("sponsored-apply").disabled,true,
    "apply button stays disabled after successful submission (no double submit)");
}
console.log("sponsored.test.mjs all pass");
