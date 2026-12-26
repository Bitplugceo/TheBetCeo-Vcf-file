import assert from "node:assert";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {onRequest as reviews} from "../functions/api/reviews.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
function mockDB(){const db=new DatabaseSync(":memory:");
 const prep=sql=>{let args=[];const st={bind(...a){args=a;return st;},
  async run(){const r=db.prepare(sql).run(...args.map(a=>a instanceof Uint8Array?Buffer.from(a):a));
    return{meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};},
  async first(){return db.prepare(sql).get(...args)||null;},
  async all(){return{results:db.prepare(sql).all(...args)};}};return st;};
 return {prepare:prep,async batch(stmts){const out=[];for(const s of stmts)out.push(await s.run());return out;},_db:db};}
const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
const req=(body,headers={},ip="1.1.1.1")=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":ip,...headers},body:JSON.stringify(body)});
let r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.equal(r.status,201);
// name auto from saved contact by phone
r=await reviews({request:req({rating:5,category:"idea",message:"Add state groups please",phone:"08031234567"}),env});
assert.equal(r.status,201);
r=await reviews({request:req({rating:2,category:"issue",message:"Download failed once",name:"Bob",phone:"08039876543"}),env});
assert.equal(r.status,201);
r=await reviews({request:req({category:"bad",message:"x"}),env});assert.equal(r.status,400);
// spam limit: 3/hour/IP
r=await reviews({request:req({message:"third one here"}),env});assert.equal(r.status,201);
r=await reviews({request:req({message:"fourth spam here"}),env});assert.equal(r.status,429);
// admin list/status/delete + badge count
r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"}),env});
const token=(await r.json()).token;const H={"x-admin-token":token};
r=await admin({request:req({action:"list"},H),env});let j=await r.json();
assert.equal(j.reviews.length,3);assert.equal(j.newReviews,3);
const ada=j.reviews.find(x=>x.category==="idea");
assert.equal(ada.name,"Ada");assert.equal(ada.rating,5);assert.equal(ada.city,"Lagos");
r=await admin({request:req({action:"review-status",id:ada.id,status:"replied"},H),env});
assert.equal((await r.json()).status,"replied");
r=await admin({request:req({action:"review-delete",id:ada.id},H),env});assert.equal(r.status,200);
r=await admin({request:req({action:"list"},H),env});j=await r.json();
assert.equal(j.reviews.length,2);assert.equal(j.newReviews,2);
const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
assert.ok(html.indexOf('id="review"')>html.indexOf('id="final-cta"'),"review at end of main page");
assert.ok(html.indexOf('id="review"')<html.indexOf("<footer>"));
assert.match(html,/review-category/);assert.match(html,/⚠️ Issue/);assert.match(html,/💡 Idea/);
assert.match(html,/data-star="5"/);assert.match(html,/bitplug-my-phone/);
const panel=readFileSync(new URL("../admin-panel.html",import.meta.url),"utf8");
assert.match(panel,/data-tab="reviews"/);assert.match(panel,/Reply WhatsApp/);
assert.match(panel,/review-status/);assert.match(panel,/review-delete/);
console.log("reviews.test.mjs all pass");
