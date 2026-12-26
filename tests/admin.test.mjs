import assert from "node:assert";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {getSettings,dropTimesFrom} from "../functions/api/settings.js";
import {ensureSponsoredTables} from "../functions/api/sponsored.js";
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
// seed contacts + premium sales (paid, code, task) + sponsored paid live
for(const [name,phone,city,gender] of [["Ada","08031234567","Lagos","female"],["Bob","08039876543","Oyo","male"],["Cee","08035554444","Lagos","female"]]){
  const r=await contacts({request:req({name,phone,city,gender}),env});assert.equal(r.status,201);
}
await ensureSponsoredTables(env.DB);
const db=env.DB._db;
db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348031234567','paystack')").run();
db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348039876543','task-earned')").run();
db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348035554444','code')").run();
db.prepare(`INSERT INTO sponsored_ads (phone,business,ad_text,status,paid,payment_method,price_ngn,days,decided_at)
  VALUES ('+2348031234567','Ada Fashion','Clothes','live',1,'opay-claim',2000,7,datetime('now'))`).run();
// analytics needs login
let r=await admin({request:req({action:"analytics"}),env});assert.equal(r.status,401);
r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"}),env});
const token=(await r.json()).token;assert.ok(token);
const H={"x-admin-token":token};
r=await admin({request:req({action:"analytics"},H),env});assert.equal(r.status,200);
let a=(await r.json()).analytics;
// Existing approvals reset to ₦0: no tick / no ledger = no money, even
// paystack-method premium, code premium and a paid live ad from before.
assert.equal(a.revenue.lifetime.premiumSales,0);
assert.equal(a.revenue.lifetime.codeSales,0);
assert.equal(a.revenue.lifetime.taskFree,1);
assert.equal(a.revenue.lifetime.sponsoredNgn,0);
assert.equal(a.revenue.lifetime.totalNgn,0);
assert.equal(a.revenue.today.totalNgn,0);
assert.equal(a.counts.contacts,3);assert.equal(a.counts.premium,3);
assert.equal(a.counts.female,2);assert.equal(a.counts.male,1);
assert.equal(a.daily.length,14);assert.equal(a.monthly.length,12);
assert.equal(a.daily[13].revenueNgn,0);
assert.ok(a.states.some(s=>s.city==="Lagos"&&s.n===2));
// settings save + enforcement: price, drop schedule, registration closed
r=await admin({request:req({action:"settings-save",settings:{premiumPriceNgn:1500,dropDays:"2,4",dropHourLagos:21,registrationOpen:false,announcement:"Hello 🔥"}},H),env});
let j=await r.json();assert.equal(j.settings.premiumPriceNgn,1500);
assert.equal(j.settings.dropDays,"2,4");assert.equal(j.settings.registrationOpen,false);
const s=await getSettings(env.DB);assert.equal(s.announcement,"Hello 🔥");
const {next}=dropTimesFrom(s,new Date("2026-12-26T10:00:00Z")); // Sat
assert.equal(new Date(next.getTime()+3600000).getUTCDay(),2); // next drop Tue Lagos
assert.equal(next.getUTCHours(),20); // 21:00 Lagos = 20:00 UTC
r=await contacts({request:req({name:"Dee",phone:"08031112222",city:"Lagos",gender:"male"}),env});
assert.equal(r.status,403); // registration closed by admin setting
// price change alone creates no revenue
r=await admin({request:req({action:"analytics"},H),env});a=(await r.json()).analytics;
assert.equal(a.revenue.lifetime.totalNgn,0);
// bad settings rejected
r=await admin({request:req({action:"settings-save",settings:{premiumPriceNgn:10}},H),env});
assert.equal(r.status,400);
r=await admin({request:req({action:"settings-save",settings:{registrationOpen:true}},H),env});
assert.equal((await r.json()).settings.registrationOpen,true);
// members search/filter
r=await admin({request:req({action:"members",query:"Lagos",filter:"premium"},H),env});
j=await r.json();assert.equal(j.members.length,2);
r=await admin({request:req({action:"members",query:"Bob",filter:"all"},H),env});
j=await r.json();assert.equal(j.members[0].method,"task-earned");
// download tracking: list fetch records an event
r=await contacts({request:new Request("https://x/api/contacts?action=list&phone=08031234567"),env});
assert.equal(r.status,200);
r=await admin({request:req({action:"analytics"},H),env});a=(await r.json()).analytics;
assert.equal(a.counts.downloads,1);assert.equal(a.counts.downloadsToday,1);
// Approve flows: unticked = ₦0, ticked + amount = counted once
db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES ('Dee2','+2348031113333','Lagos','female')").run();
db.prepare("INSERT INTO premium_requests (phone) VALUES ('+2348031113333')").run();
r=await admin({request:req({action:"approve",phone:"08031113333"},H),env});assert.equal(r.status,200);
r=await admin({request:req({action:"analytics"},H),env});a=(await r.json()).analytics;
assert.equal(a.revenue.lifetime.totalNgn,0); // approved on purpose, no payment ticked
db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES ('Efe','+2348031114444','Lagos','male')").run();
db.prepare("INSERT INTO premium_requests (phone) VALUES ('+2348031114444')").run();
r=await admin({request:req({action:"approve",phone:"08031114444",paymentCollected:true,amountNgn:1000},H),env});
assert.equal(r.status,200);
r=await admin({request:req({action:"make-code"},H),env});assert.equal(r.status,201); // free code ₦0
r=await admin({request:req({action:"make-code",paymentCollected:true,amountNgn:1500},H),env});
assert.equal((await r.json()).paymentCollected,true);
r=await admin({request:req({action:"analytics"},H),env});a=(await r.json()).analytics;
assert.equal(a.revenue.lifetime.premiumNgn,1000);
assert.equal(a.revenue.lifetime.codeNgn,1500);
assert.equal(a.revenue.lifetime.totalNgn,2500);
assert.equal(a.revenue.today.totalNgn,2500);assert.equal(a.daily[13].revenueNgn,2500);
// page: full-page tabs, fluid reduced, charts, settings, export, PIN lock kept
const page=readFileSync(new URL("../admin-panel.html",import.meta.url),"utf8");
for(const t of ["overview","approvals","sponsored","members","settings","security"])
  assert.ok(page.includes(`data-tab="${t}"`),t);
assert.match(page,/clamp\(13\.5px,3\.7vw,15px\)/);
assert.match(page,/--fluid:\.85/);
assert.ok(page.includes('id="chart-daily"')&&page.includes('id="chart-monthly"'));
assert.ok(page.includes('id="rev-kpis"')&&page.includes("This week")&&page.includes("Lifetime"));
assert.ok(page.includes('id="settings-save"')&&page.includes('id="broadcast-send"'));
assert.ok(page.includes("Payment collected")&&page.includes("Hide Sponsored section"));
assert.ok(page.includes('id="export-analytics"')&&page.includes('id="export-members"'));
assert.ok(page.includes("PIN-AUTO-BEGIN")&&page.includes('inputmode="numeric"')); // PIN security kept
assert.ok(!/font-size:24px/.test(page)); // reduced, not zoomed
console.log("admin analytics/settings/members tests pass");
