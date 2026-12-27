import assert from "node:assert/strict";
import {mockDB,makeDocument,makeElement,makeStorage,flush,readPage} from "./helpers.test.mjs";
import {onRequest as reviews} from "../functions/api/reviews.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
const req=(body,headers={},ip="1.1.1.1")=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":ip,...headers},body:JSON.stringify(body)});
let r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.strictEqual(r.status,201);
await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT)").run();
await env.DB.prepare("INSERT INTO premium_codes (code,used_by) VALUES ('TBC-ADAPROOF99','+2348031234567')").run();
// Proven phone: name auto-filled from saved contact, marked verified.
r=await reviews({request:req({rating:5,category:"idea",message:"Add state groups please",
  phone:"08031234567",proofCode:"TBC-ADAPROOF99"}),env});
assert.strictEqual(r.status,201);
assert.strictEqual((await r.json()).verified,true);
// Unproven claim: stored clearly unverified, contact name not borrowed.
r=await reviews({request:req({rating:2,category:"issue",message:"Download failed once",
  name:"Bob",phone:"08039876543"}),env});
assert.strictEqual(r.status,201);
assert.strictEqual((await r.json()).verified,false);
r=await reviews({request:req({category:"idea",message:"x"}),env});
assert.strictEqual(r.status,400,"too-short message rejected");
// spam limit: 10/hour/IP (a complaint must not be refused after two reviews), but a second IP is not locked out (153)
r=await reviews({request:req({rating:4,message:"third one here"}),env});
assert.strictEqual(r.status,201);
r=await reviews({request:req({category:"complaint",message:"I paid and nothing happened"}),env});
assert.strictEqual(r.status,201,"a complaint needs no stars");
for(let i=0;i<6;i++){r=await reviews({request:req({rating:4,message:"more text number "+i}),env});assert.strictEqual(r.status,201);}
r=await reviews({request:req({rating:4,message:"eleventh spam here"}),env});
assert.strictEqual(r.status,429,"11th review from same IP rate-limited");
env.DB._db.exec("DELETE FROM reviews WHERE message LIKE 'more text number%'");
r=await reviews({request:req({rating:4,message:"from another connection"},{},"2.2.2.2"),env});
assert.strictEqual(r.status,201,"second IP can still review (no global lockout)");
// Admin auth: list/status/delete all 401 unauthenticated, state unchanged
const countReviews=()=>env.DB._db.prepare("SELECT COUNT(*) n FROM reviews").get().n;
assert.strictEqual(countReviews(),5);
for(const action of [{action:"list"},
    {action:"review-status",id:1,status:"done"},
    {action:"review-delete",id:1}]){
  r=await admin({request:req(action,{},"9.9.9.9"),env});
  assert.strictEqual(r.status,401,action.action+" requires admin auth");
}
assert.strictEqual(countReviews(),5,"unauthenticated delete removed nothing");
assert.strictEqual(env.DB._db.prepare("SELECT status FROM reviews WHERE id=1").get().status,
  "new","unauthenticated status change did not persist");
// admin list/status/delete + badge count, reread after each change
r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"},{},"9.9.9.9"),env});
const token=(await r.json()).token;const H={"x-admin-token":token};
r=await admin({request:req({action:"list"},H,"9.9.9.9"),env});let j=await r.json();
assert.strictEqual(j.reviews.length,5);assert.strictEqual(j.newReviews,5);assert.strictEqual(j.reviews[0].category,"complaint","complaints come first");
const ada=j.reviews.find(x=>x.category==="idea"&&x.rating===5);
assert.strictEqual(ada.name,"Ada");assert.strictEqual(ada.city,"Lagos");
const bob=j.reviews.find(x=>x.category==="issue");
assert.match(bob.name,/unverified/i,"unproven reviewer labelled unverified");
r=await admin({request:req({action:"review-status",id:ada.id,status:"replied"},H,"9.9.9.9"),env});
assert.strictEqual((await r.json()).status,"replied");
r=await admin({request:req({action:"list"},H,"9.9.9.9"),env});j=await r.json();
assert.strictEqual(j.reviews.find(x=>x.id===ada.id).status,"replied",
  "status change persisted on relist");
assert.strictEqual(j.newReviews,4);
r=await admin({request:req({action:"review-status",id:ada.id,status:"bogus"},H,"9.9.9.9"),env});
assert.strictEqual(r.status,400,"invalid review status rejected");
assert.strictEqual(env.DB._db.prepare("SELECT status FROM reviews WHERE id=?").get(ada.id).status,
  "replied","invalid status did not overwrite");
r=await admin({request:req({action:"review-delete",id:ada.id},H,"9.9.9.9"),env});
assert.strictEqual(r.status,200);
r=await admin({request:req({action:"list"},H,"9.9.9.9"),env});j=await r.json();
assert.strictEqual(j.reviews.length,4);
assert.ok(!j.reviews.some(x=>x.id===ada.id),"deleted review gone on relist");
assert.ok(j.reviews.some(x=>x.id===bob.id),"other reviews untouched by delete");
assert.strictEqual(j.newReviews,4);

// Page placement + admin panel wiring present
const html=readPage("index.html");
assert.ok(html.indexOf('id="review"')>html.indexOf('id="final-cta"'),"review at end of main page");
assert.ok(html.indexOf('id="review"')<html.indexOf("<footer>"));
const panel=readPage("admin-panel.html");
assert.match(panel,/data-tab="reviews"/);assert.match(panel,/Reply WhatsApp/);

// 153: execute the real review form — star rating required, exact POST.
{
  const doc=makeDocument(html);
  const stars=[1,2,3,4,5].map(n=>{const b=makeElement();b.dataset.star=String(n);return b;});
  doc._queryAll=sel=>sel.includes("[data-star]")?stars:[];
  const storage=makeStorage({"bitplug-my-phone":"+2348031234567"});
  const calls=[];
  const script=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(m=>m[1]).find(s=>s.includes("review-send"));
  assert.ok(script,"review form script exists");
  new Function("document","localStorage","fetch",script)(doc,storage,
    async(url,opts)=>{calls.push({url:String(url),body:JSON.parse(opts.body)});
      return new Response(JSON.stringify({ok:true}),
        {status:201,headers:{"content-type":"application/json"}});});
  assert.strictEqual(doc.getElementById("review-phone").value,"",
    "the number box shows only its example");
  doc.getElementById("review-phone").value="+2348031234567";
  doc.getElementById("review-message").value="Great site, more states please";
  doc.getElementById("review-category").value="idea";
  doc.getElementById("review-name").value="Ada";
  await doc.getElementById("review-send").click();await flush();
  assert.strictEqual(calls.length,0,"no submit without a star rating");
  assert.match(doc.getElementById("review-status").textContent,/star/i);
  await stars[3].click(); // 4 stars
  assert.strictEqual(stars[3].textContent,"⭐");
  assert.strictEqual(stars[4].textContent,"☆");
  await doc.getElementById("review-send").click();await flush();
  assert.strictEqual(calls.length,1,"rated review submitted once");
  assert.deepStrictEqual(calls[0].body,{rating:4,category:"idea",
    message:"Great site, more states please",name:"Ada",phone:"+2348031234567"});
  assert.match(doc.getElementById("review-status").textContent,/Thank you/);
  assert.strictEqual(doc.getElementById("review-message").value,"","message cleared");
  assert.strictEqual(storage.data["bitplug-my-name"],"Ada","name remembered");
  // A problem needs a number, or nobody can reply; an idea does not.
  doc.getElementById("review-phone").value="";doc.getElementById("review-category").value="issue";
  doc.getElementById("review-message").value="I paid and see nothing";
  await doc.getElementById("review-send").click();await flush();
  assert.strictEqual(calls.length,1);assert.match(doc.getElementById("review-status").textContent,/number/);
  doc.getElementById("review-category").value="idea";
  // Empty message blocked client-side too
  doc.getElementById("review-message").value="x";
  await stars[4].click();
  await doc.getElementById("review-send").click();await flush();
  assert.strictEqual(calls.length,1,"short message not submitted");
}

// 153: invalid rating/category are 400 and never persisted.
{
  const before=countReviews();
  const cases=[
    {rating:6,category:"idea",message:"rating too high here"},
    {rating:-1,category:"idea",message:"rating negative here"},
    {rating:"five",category:"idea",message:"rating not a number"},
    {rating:5,category:"bad-category",message:"category invalid here"},
  ];
  for(let i=0;i<cases.length;i++){
    r=await reviews({request:req(cases[i],{},"7.7.7."+(i+1)),env});
    assert.strictEqual(r.status,400,
      "invalid review rejected: "+JSON.stringify(cases[i]));
  }
  assert.strictEqual(countReviews(),before,"invalid reviews not persisted");
}
console.log("reviews.test.mjs all pass");
