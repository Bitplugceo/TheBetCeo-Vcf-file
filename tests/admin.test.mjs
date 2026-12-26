import assert from "node:assert/strict";
import {mockDB,makeDocument,makeElement,makeStorage,flush,readPage} from "./helpers.test.mjs";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {getSettings,dropTimesFrom} from "../functions/api/settings.js";
import {ensureSponsoredTables} from "../functions/api/sponsored.js";
const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
const req=(body,headers={})=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":"1.1.1.1",...headers},body:JSON.stringify(body)});
// 165: Lagos-day boundary guard for "today" assertions.
const lagosDay=()=>new Date(Date.now()+3600000).toISOString().slice(0,10);
// seed contacts + premium sales (paid, code, task) + sponsored paid live
for(const [name,phone,city,gender] of [["Ada","08031234567","Lagos","female"],["Bob","08039876543","Oyo","male"],["Cee","08035554444","Lagos","female"]]){
  const r=await contacts({request:req({name,phone,city,gender}),env});assert.strictEqual(r.status,201);
}
await ensureSponsoredTables(env.DB);
const db=env.DB._db;
db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348031234567','paystack')").run();
db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348039876543','task-earned')").run();
db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348035554444','code')").run();
db.prepare(`INSERT INTO sponsored_ads (phone,business,ad_text,status,paid,payment_method,price_ngn,days,decided_at)
  VALUES ('+2348031234567','Ada Fashion','Clothes','live',1,'opay-claim',2000,7,datetime('now'))`).run();
// analytics needs login
let r=await admin({request:req({action:"analytics"}),env});assert.strictEqual(r.status,401);
r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"}),env});
const token=(await r.json()).token;assert.ok(token);
const H={"x-admin-token":token};
r=await admin({request:req({action:"analytics"},H),env});assert.strictEqual(r.status,200);
let a=(await r.json()).analytics;
// Existing approvals reset to ₦0: no tick / no ledger = no money, even
// paystack-method premium, code premium and a paid live ad from before.
assert.strictEqual(a.revenue.lifetime.premiumSales,0);
assert.strictEqual(a.revenue.lifetime.codeSales,0);
assert.strictEqual(a.revenue.lifetime.taskFree,1);
assert.strictEqual(a.revenue.lifetime.sponsoredNgn,0);
assert.strictEqual(a.revenue.lifetime.totalNgn,0);
assert.strictEqual(a.revenue.today.totalNgn,0);
assert.strictEqual(a.counts.contacts,3);assert.strictEqual(a.counts.premium,3);
assert.strictEqual(a.counts.female,2);assert.strictEqual(a.counts.male,1);
assert.strictEqual(a.daily.length,14);assert.strictEqual(a.monthly.length,12);
assert.strictEqual(a.daily[13].revenueNgn,0);
assert.ok(a.states.some(s=>s.city==="Lagos"&&s.n===2));
// settings save + enforcement: price, drop schedule, registration closed
r=await admin({request:req({action:"settings-save",settings:{premiumPriceNgn:1500,dropDays:"2,4",dropHourLagos:21,registrationOpen:false,announcement:"Hello 🔥"}},H),env});
let j=await r.json();assert.strictEqual(j.settings.premiumPriceNgn,1500);
assert.strictEqual(j.settings.dropDays,"2,4");assert.strictEqual(j.settings.registrationOpen,false);
const s=await getSettings(env.DB);assert.strictEqual(s.announcement,"Hello 🔥");
assert.strictEqual(s.premiumPriceNgn,1500,"settings reread from DB, not just response");
r=await admin({request:req({action:"settings-get"},H),env});
j=await r.json();assert.strictEqual(j.settings.dropHourLagos,21);
const {next,last}=dropTimesFrom(s,new Date("2026-12-26T10:00:00Z")); // Sat
assert.strictEqual(next.toISOString(),"2026-12-29T20:00:00.000Z",
  "next drop exact: Tue 21:00 Lagos");
assert.strictEqual(last.toISOString(),"2026-12-24T20:00:00.000Z",
  "last drop exact: Thu 21:00 Lagos, not a week late at 20:59");
r=await contacts({request:req({name:"Dee",phone:"08031112222",city:"Lagos",gender:"male"}),env});
assert.strictEqual(r.status,403); // registration closed by admin setting
// price change alone creates no revenue
r=await admin({request:req({action:"analytics"},H),env});a=(await r.json()).analytics;
assert.strictEqual(a.revenue.lifetime.totalNgn,0);
// bad settings rejected and not persisted
r=await admin({request:req({action:"settings-save",settings:{premiumPriceNgn:10}},H),env});
assert.strictEqual(r.status,400);
assert.strictEqual((await getSettings(env.DB)).premiumPriceNgn,1500,
  "rejected price did not overwrite the saved price");
r=await admin({request:req({action:"settings-save",settings:{registrationOpen:true}},H),env});
assert.strictEqual((await r.json()).settings.registrationOpen,true);
// members search/filter: exact identities, not just lengths (142)
r=await admin({request:req({action:"members",query:"Lagos",filter:"premium"},H),env});
j=await r.json();
assert.deepStrictEqual(j.members.map(m=>m.phone).sort(),
  ["+2348031234567","+2348035554444"],"Lagos premium members exact");
r=await admin({request:req({action:"members",query:"Bob",filter:"all"},H),env});
j=await r.json();assert.strictEqual(j.members.length,1);
assert.strictEqual(j.members[0].phone,"+2348039876543");
assert.strictEqual(j.members[0].method,"task-earned");
// download tracking: list fetch records an event
const dayBefore=lagosDay();
r=await contacts({request:new Request("https://x/api/contacts?action=list&phone=08031234567"),env});
assert.strictEqual(r.status,200);
r=await admin({request:req({action:"analytics"},H),env});a=(await r.json()).analytics;
assert.strictEqual(a.counts.downloads,1);
if(lagosDay()===dayBefore)assert.strictEqual(a.counts.downloadsToday,1);
// Approve flows: unticked = ₦0 but premium really granted (142 reread)
db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES ('Dee2','+2348031113333','Lagos','female')").run();
db.prepare("INSERT INTO premium_requests (phone) VALUES ('+2348031113333')").run();
r=await admin({request:req({action:"approve",phone:"08031113333"},H),env});assert.strictEqual(r.status,200);
assert.ok(db.prepare("SELECT phone FROM premium WHERE phone='+2348031113333'").get(),
  "unticked approve still grants premium");
assert.strictEqual(db.prepare(
  "SELECT status FROM premium_requests WHERE phone='+2348031113333'").get().status,"approved");
r=await contacts({request:new Request(
  "https://x/api/contacts?action=list&state=Lagos&phone=08031113333"),env});
assert.strictEqual(r.status,200,"approved buyer can use premium state filter");
r=await admin({request:req({action:"analytics"},H),env});a=(await r.json()).analytics;
assert.strictEqual(a.revenue.lifetime.totalNgn,0); // approved on purpose, no payment ticked
assert.strictEqual(a.counts.premium,4,"premium count reread includes new approval");
// ticked + explicit amount: charged amount exact in ledger
db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES ('Efe','+2348031114444','Lagos','male')").run();
db.prepare("INSERT INTO premium_requests (phone) VALUES ('+2348031114444')").run();
const approveDay=lagosDay();
r=await admin({request:req({action:"approve",phone:"08031114444",paymentCollected:true,amountNgn:1000},H),env});
assert.strictEqual(r.status,200);
assert.ok(db.prepare("SELECT phone FROM premium WHERE phone='+2348031114444'").get());
let ledger=db.prepare(
  "SELECT kind,method,phone,amount_ngn FROM revenue_events WHERE phone='+2348031114444'").get();
assert.deepStrictEqual({...ledger},
  {kind:"premium",method:"owner-approved",phone:"+2348031114444",amount_ngn:1000},
  "ledger records exact charged amount for the buyer");
// ticked with NO amount: defaults to the settings price (₦1,500)
db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES ('Femi','+2348031115555','Oyo','male')").run();
db.prepare("INSERT INTO premium_requests (phone) VALUES ('+2348031115555')").run();
r=await admin({request:req({action:"approve",phone:"08031115555",paymentCollected:true},H),env});
assert.strictEqual(r.status,200);
ledger=db.prepare(
  "SELECT amount_ngn FROM revenue_events WHERE phone='+2348031115555'").get();
assert.strictEqual(ledger.amount_ngn,1500,
  "ticked approve without amount charges the settings price");
// codes: free = ₦0, ticked = exact amount, code row really exists
r=await admin({request:req({action:"make-code"},H),env});assert.strictEqual(r.status,201);
const freeCode=(await r.json()).code;
assert.ok(db.prepare("SELECT code FROM premium_codes WHERE code=? AND used_by IS NULL").get(freeCode));
r=await admin({request:req({action:"make-code",paymentCollected:true,amountNgn:1500},H),env});
j=await r.json();assert.strictEqual(j.paymentCollected,true);
ledger=db.prepare("SELECT kind,method,amount_ngn FROM revenue_events WHERE ref=?")
  .get("code:"+j.code);
assert.deepStrictEqual({...ledger},{kind:"premium",method:"code",amount_ngn:1500});
r=await admin({request:req({action:"analytics"},H),env});a=(await r.json()).analytics;
assert.strictEqual(a.revenue.lifetime.premiumNgn,2500); // 1000 + 1500 default
assert.strictEqual(a.revenue.lifetime.codeNgn,1500);
assert.strictEqual(a.revenue.lifetime.totalNgn,4000);
if(lagosDay()===approveDay){
  assert.strictEqual(a.revenue.today.totalNgn,4000);
  assert.strictEqual(a.daily[13].revenueNgn,4000);
}
// 165: period maths with backdated ledger rows (deterministic ages)
{
  const env2={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
  r=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"d"}),env:env2});
  const H2={"x-admin-token":(await r.json()).token};
  await admin({request:req({action:"analytics"},H2),env:env2}); // create tables
  const db2=env2.DB._db,now=Date.now();
  const seed=(ref,amount,ageMs)=>db2.prepare(
    "INSERT INTO revenue_events (ref,kind,method,amount_ngn,created_at) VALUES (?,?,?,?,?)")
    .run(ref,"premium","manual",amount,
      new Date(now-ageMs).toISOString().slice(0,19).replace("T"," "));
  const day0=lagosDay();
  seed("p-now",100,0);seed("p-40d",700,40*864e5);seed("p-400d",9000,400*864e5);
  r=await admin({request:req({action:"analytics"},H2),env:env2});
  const rev=(await r.json()).analytics.revenue;
  assert.strictEqual(rev.lifetime.totalNgn,9800,"lifetime sums all ages");
  assert.strictEqual(rev.lifetime.premiumSales,3);
  if(lagosDay()===day0)assert.strictEqual(rev.today.totalNgn,100,
    "today excludes backdated rows");
  assert.ok(rev.year.totalNgn>=800&&rev.year.totalNgn<=9800);
  assert.ok(rev.month.totalNgn<=800,"month excludes 40-day-old row");
}

// ---- 143: execute the real admin page script with a fake DOM ----
const page=readPage("admin-panel.html");
for(const t of ["overview","approvals","sponsored","members","reviews","settings","security"])
  assert.ok(page.includes(`data-tab="${t}"`),t);
assert.match(page,/clamp\(13\.5px,3\.7vw,15px\)/);
assert.match(page,/--fluid:\.85/);
assert.ok(page.includes("PIN-AUTO-BEGIN")&&page.includes('inputmode="numeric"'));
// Cascade: tab sections hidden unless .on, and no later rule overrides.
{
  const css=[...page.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m=>m[1]).join("\n");
  const rules=[...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(m=>({sel:m[1].trim(),body:m[2]}));
  const plain=rules.filter(x=>x.sel==="section[data-tab]");
  const on=rules.filter(x=>x.sel==="section[data-tab].on");
  assert.ok(plain.length&&/display:none/.test(plain[plain.length-1].body),
    "inactive tab sections are display:none (last rule wins)");
  assert.ok(on.length&&/display:block/.test(on[on.length-1].body),
    "active tab section is display:block");
  assert.ok(css.indexOf("section[data-tab].on")>css.indexOf("section[data-tab]{"),
    ".on rule comes after the hiding rule");
  assert.match(css,/\[hidden\]\{display:none!important\}/);
}
{
  const doc=makeDocument(page);
  const tabBtns=[...page.matchAll(/data-go="([a-z]+)"/g)].map(m=>{
    const b=makeElement();b.dataset.go=m[1];return b;});
  const sections=[...page.matchAll(/<section data-tab="([a-z]+)"/g)].map(m=>{
    const s=makeElement();s.dataset.tab=m[1];
    if(m[1]==="overview")s.classList.add("on");return s;});
  doc._queryAll=sel=>sel.includes("[data-go]")?tabBtns
    :sel.includes("section[data-tab]")?sections:[];
  const period={premiumSales:2,premiumNgn:2500,codeSales:1,codeNgn:1500,
    taskFree:1,sponsoredSales:1,sponsoredNgn:2000,totalNgn:6000};
  const analytics={premiumPriceNgn:1500,
    revenue:{today:period,week:period,month:period,year:period,lifetime:period},
    counts:{contacts:10,contactsToday:1,contactsWeek:2,contactsMonth:3,premium:4,
      free:6,conversionPct:40,hidden:0,male:5,female:5,genderUnknown:0,pushSubs:3,
      downloads:7,downloadsToday:1,downloadsWeek:2,unusedCodes:1,usedCodes:2},
    states:[{city:"Lagos",n:6}],byMethod:[{method:"paystack",n:2}],
    tasks:[{status:"pending",n:1}],ads:[{status:"live",n:1}],
    requests:[{status:"pending",n:1}],adByMethod:[{method:"collected",n:1,total:2000}],
    recentPremium:[],recentContacts:[],paystack:{payments:2,totalNgn:2500},
    daily:Array.from({length:14},(_,i)=>({date:"2026-12-"+String(i+10),revenueNgn:i*100,newContacts:i,downloads:0})),
    monthly:Array.from({length:12},(_,i)=>({month:"2026-"+String(i+1).padStart(2,"0"),revenueNgn:i*1000})),
    settings:{premiumPriceNgn:1500,dropDays:"1,3,5",dropHourLagos:20,announcement:"",
      registrationOpen:true,premiumSalesOpen:true,taskOpen:true,sponsoredOpen:true,maintenance:false}};
  const list={premium:[],pending:[{phone:"+2348031114444",name:"Efe",city:"Lagos",
      gender:"male",created_at:"2026-12-26 10:00:00"}],
    taskQueue:[],sponsoredQueue:[],sponsoredLive:[],
    sponsoredCfg:{priceNgn:2000,days:7,maxSlots:5,sectionVisible:true},
    reviews:[{id:9,rating:5,category:"idea",message:"Add state groups",name:"Ada",
      phone:"+2348031234567",city:"Lagos",status:"new",is_premium:1,
      created_at:"2026-12-26 10:00:00"}],
    newReviews:1,pendingCount:2,unusedCodes:1,totalContacts:10,
    security:{bans:[],events:[]}};
  const calls=[],alerts=[],blobs=[];
  const fetchStub=async(url,opts={})=>{
    const body=JSON.parse(opts.body||"{}");calls.push(body);
    const payload=body.action==="login"?{ok:true,token:"tok123"}
      :body.action==="list"?list
      :body.action==="analytics"?{ok:true,analytics}
      :body.action==="settings-save"?{ok:true,settings:body.settings}
      :body.action==="broadcast-push"?{ok:true,sent:3,subscriptions:4,failed:0,statuses:[]}
      :body.action==="members"?{ok:true,members:[{name:"Ada.TBC",phone:"+2348031234567",
          city:"Lagos",gender:"female",method:"paystack",hidden:0,created_at:"2026-12-26"}]}
      :{ok:true,phone:body.phone,status:"live",pushSent:1};
    return new Response(JSON.stringify(payload),
      {status:200,headers:{"content-type":"application/json"}});
  };
  const script=[...page.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(m=>m[1]).sort((x,y)=>y.length-x.length)[0];
  const replaced=[];
  const urlStub=Object.create(URL);
  urlStub.createObjectURL=b=>{blobs.push(b);return "blob:test"+blobs.length;};
  urlStub.revokeObjectURL=()=>{};
  new Function("document","localStorage","location","history","window",
    "navigator","fetch","alert","confirm","prompt","URL","setTimeout",
    "clearTimeout","CSS","parent",script)(
    doc,makeStorage(),{hash:"",search:"",href:"https://x/owner"},
    {replaceState:(a2,b2,u)=>replaced.push(u)},
    {scrollTo(){},addEventListener(){}},{},fetchStub,
    m=>alerts.push(String(m)),()=>true,()=>"1000",urlStub,()=>1,()=>{},
    {escape:s=>String(s)},{document:doc});
  // Login executes: panel shows, list + analytics really render.
  doc.getElementById("owner-code").value="123456";
  await doc.getElementById("login").click();await flush();
  assert.strictEqual(doc.getElementById("login-card").hidden,true,"login card hides");
  assert.strictEqual(doc.getElementById("panel").hidden,false,"panel shows after login");
  assert.ok(calls.some(c=>c.action==="login"&&c.code==="123456"),"login fetch sent");
  assert.match(doc.getElementById("rev-kpis").innerHTML,/₦6,000/,
    "revenue KPIs rendered; rev-note="+doc.getElementById("rev-note").textContent
    +" calls="+calls.map(c=>c.action).join(","));
  assert.strictEqual((doc.getElementById("chart-daily").innerHTML.match(/class="bar/g)||[]).length,14,
    "daily chart draws 14 bars");
  assert.strictEqual((doc.getElementById("chart-monthly").innerHTML.match(/class="bar/g)||[]).length,12,
    "monthly chart draws 12 bars");
  assert.match(doc.getElementById("reviews-list").innerHTML,/Add state groups/,
    "reviews render in admin");
  assert.strictEqual(doc.getElementById("set-premium-price").value,1500,
    "settings render into the form");
  // Approve button wiring with payment tick really sends tick + amount.
  const tick=doc.querySelector('[data-pay-tick="prem-+2348031114444"]');
  const amount=doc.querySelector('[data-pay-amount="prem-+2348031114444"]');
  assert.ok(tick&&amount,"pay tick + amount rendered for pending approval");
  tick.checked=true;amount.value="1500";
  const approveBtn=doc.querySelectorAll("[data-approve]")[0];
  assert.ok(approveBtn&&approveBtn.onclick,"approve handler wired (dead handler would fail)");
  await approveBtn.onclick();await flush();
  const approveCall=calls.find(c=>c.action==="approve");
  assert.deepStrictEqual(
    {phone:approveCall.phone,paymentCollected:approveCall.paymentCollected,
     amountNgn:approveCall.amountNgn},
    {phone:"+2348031114444",paymentCollected:true,amountNgn:1500},
    "approve sends ticked payment + exact amount");
  // Tabs really switch sections + hash.
  const membersBtn=tabBtns.find(b=>b.dataset.go==="members");
  assert.strictEqual(typeof membersBtn.onclick,"function","tab handler wired");
  membersBtn.onclick();
  assert.deepStrictEqual(sections.filter(s=>s.classList.contains("on")).map(s=>s.dataset.tab),
    ["members"],"only the members section is on");
  assert.strictEqual(replaced[replaced.length-1],"#members");
  // Settings save sends the edited form values.
  doc.getElementById("set-premium-price").value="2000";
  doc.getElementById("set-drop-hour").value="21";
  doc.getElementById("set-announcement").value="Hello";
  for(const k of ["registrationOpen","premiumSalesOpen","taskOpen","sponsoredOpen"])
    doc.getElementById("set-"+k).checked=true;
  doc.getElementById("set-maintenance").checked=false;
  await doc.getElementById("settings-save").click();await flush();
  const saveCall=calls.find(c=>c.action==="settings-save");
  assert.ok(saveCall,"settings-save fetch sent (dead handler would fail)");
  assert.strictEqual(saveCall.settings.premiumPriceNgn,2000);
  assert.strictEqual(saveCall.settings.dropHourLagos,21);
  assert.strictEqual(saveCall.settings.announcement,"Hello");
  assert.strictEqual(saveCall.settings.registrationOpen,true);
  assert.strictEqual(saveCall.settings.maintenance,false);
  assert.match(saveCall.settings.dropDays,/1/);
  // Broadcast sends exact text/audience and reports the result.
  doc.getElementById("broadcast-text").value="New contacts tonight";
  doc.getElementById("broadcast-premium").checked=true;
  await doc.getElementById("broadcast-send").click();await flush();
  const bc=calls.find(c=>c.action==="broadcast-push");
  assert.deepStrictEqual({text:bc.text,premiumOnly:bc.premiumOnly},
    {text:"New contacts tonight",premiumOnly:true});
  assert.match(doc.getElementById("broadcast-status").textContent,/3 phone/);
  // Member search + exports produce real CSV blobs.
  doc.getElementById("member-search").value="Ada";
  doc.getElementById("member-filter").value="all";
  await doc.getElementById("member-search-btn").click();await flush();
  assert.match(doc.getElementById("member-results").innerHTML,/Ada/);
  await doc.getElementById("export-members").click();await flush();
  assert.ok(blobs.length>=1,"export-members created a download blob");
  assert.match(await blobs[blobs.length-1].text(),/Ada\.TBC.*\+2348031234567/,
    "members CSV contains the member row");
  await doc.getElementById("export-analytics").click();await flush();
  const csv=await blobs[blobs.length-1].text();
  assert.match(csv,/"lifetime","2","2500"/,"analytics CSV lifetime row exact");
}
console.log("admin analytics/settings/members tests pass");
