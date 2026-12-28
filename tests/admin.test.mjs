import assert from "node:assert/strict";
import {mockDB,makeDocument,makeElement,makeStorage,flush,readPage,cssRules,winningDeclaration,logIn} from "./helpers.test.mjs";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {getSettings,saveSettings,dropTimesFrom} from "../functions/api/settings.js";
import {ensureSponsoredTables} from "../functions/api/sponsored.js";
const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
const req=(body,headers={})=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":"1.1.1.1",...headers},body:JSON.stringify(body)});
// Lagos period starts (UTC+1), computed independently of the server:
// today / this week (Mon) / month / year, as UTC instants.
const lagosStarts=(now=new Date())=>{
  const lagos=new Date(now.getTime()+3600000);
  const today=new Date(Date.UTC(lagos.getUTCFullYear(),lagos.getUTCMonth(),
    lagos.getUTCDate())-3600000);
  const dow=(lagos.getUTCDay()+6)%7; // Mon=0
  return {today,week:new Date(today.getTime()-dow*864e5),
    month:new Date(Date.UTC(lagos.getUTCFullYear(),lagos.getUTCMonth(),1)-3600000),
    year:new Date(Date.UTC(lagos.getUTCFullYear(),0,1)-3600000)};
};
const sqlT=d=>d.toISOString().slice(0,19).replace("T"," ");
// Analytics with Lagos boundaries stable across the call (retry on a
// midnight flip instead of silently skipping "today" assertions).
async function analyticsStable(envArg,headers){
  for(let i=0;i<5;i++){
    const before=lagosStarts();
    const rr=await admin({request:req({action:"analytics"},headers),env:envArg});
    const analytics=(await rr.json()).analytics;
    if(JSON.stringify(lagosStarts())===JSON.stringify(before))
      return {analytics,starts:before};
  }
  throw new Error("Lagos boundary kept flipping during analytics");
}
// seed contacts + premium sales (paid, code, task) + sponsored paid live
let adaDevice="";
for(const [name,phone,city,gender] of [["Ada","08031234567","Lagos","female"],["Bob","08039876543","Oyo","male"],["Cee","08035554444","Lagos","female"]]){
  const r=await contacts({request:req({name,phone,city,gender}),env});assert.strictEqual(r.status,201);
}
adaDevice=await logIn(env,"+2348031234567");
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
// Round-2 issue 140: distinct switch pattern (F/T/F/T/F) so any swapped
// pair changes the saved object; asserted whole, then round-tripped.
const savedSettings={premiumPriceNgn:1500,dropDays:"2,4",dropHourLagos:21,
  registrationOpen:false,premiumSalesOpen:true,taskOpen:false,
  sponsoredOpen:true,maintenance:false,announcement:"Hello 🔥"};
r=await admin({request:req({action:"settings-save",settings:savedSettings},H),env});
let j=await r.json();
assert.ok(Date.parse(j.settings.dropChangedAt)>0,"new days are remembered with their time");
delete j.settings.dropChangedAt;
assert.deepStrictEqual(j.settings,savedSettings,
  "settings-save returns the exact distinct-pattern object");
const s=await getSettings(env.DB);assert.strictEqual(s.announcement,"Hello 🔥");
await saveSettings(env.DB,{announcement:"  One\r\n\n\n\nTwo\u0007 "});assert.strictEqual((await getSettings(env.DB)).announcement,"One\n\nTwo");
await assert.rejects(saveSettings(env.DB,{announcement:"x".repeat(301)}),/too long/);assert.strictEqual((await getSettings(env.DB)).announcement,"One\n\nTwo","never cut without a word");
await saveSettings(env.DB,{announcement:"Hello 🔥"});
assert.strictEqual(s.premiumPriceNgn,1500,"settings reread from DB, not just response");
r=await admin({request:req({action:"settings-get"},H),env});
j=await r.json();
delete j.settings.dropChangedAt;
assert.deepStrictEqual(j.settings,savedSettings,
  "settings-get round-trips the exact saved object");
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
// download tracking: list fetch records an event; downloadsToday
// asserted unconditionally from the recorded event time vs the Lagos
// today boundary stable across the analytics call (issue 138).
r=await contacts({request:new Request("https://x/api/contacts?action=list&phone=08031234567",{headers:{"x-device-token":adaDevice}}),env});
assert.strictEqual(r.status,200);
{
  const stable=await analyticsStable(env,H);a=stable.analytics;
  assert.strictEqual(a.counts.downloads,1);
  const eventAt=db.prepare("SELECT created_at FROM download_events").get().created_at;
  assert.strictEqual(a.counts.downloadsToday,
    eventAt>=sqlT(stable.starts.today)?1:0,
    "downloadsToday exact for the recorded event");
}
// Approve flows: unticked = ₦0 but premium really granted (142 reread)
await logIn(env,"+2348031113333",{name:"Dee2"});
db.prepare("INSERT INTO premium_requests (phone) VALUES ('+2348031113333')").run();
r=await admin({request:req({action:"approve",phone:"08031113333"},H),env});assert.strictEqual(r.status,200);
assert.ok(db.prepare("SELECT phone FROM premium WHERE phone='+2348031113333'").get(),
  "unticked approve still grants premium");
assert.strictEqual(db.prepare(
  "SELECT status FROM premium_requests WHERE phone='+2348031113333'").get().status,"approved");
r=await contacts({request:new Request(
  "https://x/api/contacts?action=list&state=Lagos&phone=08031113333"),env});
assert.strictEqual(r.status,401,"an approved number without its login gets nothing");
r=await admin({request:req({action:"analytics"},H),env});a=(await r.json()).analytics;
assert.strictEqual(a.revenue.lifetime.totalNgn,0); // approved on purpose, no payment ticked
assert.strictEqual(a.counts.premium,4,"premium count reread includes new approval");
// ticked + explicit amount: charged amount exact in ledger
await logIn(env,"+2348031114444",{name:"Efe",gender:"male"});
db.prepare("INSERT INTO premium_requests (phone) VALUES ('+2348031114444')").run();
r=await admin({request:req({action:"approve",phone:"08031114444",paymentCollected:true,amountNgn:1000},H),env});
assert.strictEqual(r.status,200);
assert.ok(db.prepare("SELECT phone FROM premium WHERE phone='+2348031114444'").get());
let ledger=db.prepare(
  "SELECT kind,method,phone,amount_ngn FROM revenue_events WHERE phone='+2348031114444'").get();
assert.deepStrictEqual({...ledger},
  {kind:"premium",method:"owner-approved",phone:"+2348031114444",amount_ngn:1000},
  "ledger records exact charged amount for the buyer");
// ticked with NO amount: defaults to the settings price (₦1,500)
await logIn(env,"+2348031115555",{name:"Femi",city:"Oyo",gender:"male"});
db.prepare("INSERT INTO premium_requests (phone) VALUES ('+2348031115555')").run();
r=await admin({request:req({action:"approve",phone:"08031115555",paymentCollected:true},H),env});
assert.strictEqual(r.status,200);
ledger=db.prepare(
  "SELECT amount_ngn FROM revenue_events WHERE phone='+2348031115555'").get();
assert.strictEqual(ledger.amount_ngn,1500,
  "ticked approve without amount charges the settings price");
// Activation keys removed: make-code is refused, creates no code/revenue.
r=await admin({request:req({action:"make-code"},H),env});
assert.strictEqual(r.status,400,"make-code removed");
r=await admin({request:req({action:"make-code",paymentCollected:true,amountNgn:1500},H),env});
assert.strictEqual(r.status,400,"make-code with tick also removed");
assert.strictEqual(db.prepare(
  "SELECT COUNT(*) n FROM revenue_events WHERE method='code'").get().n,0,
  "no code revenue recorded");
{
  const stable=await analyticsStable(env,H);a=stable.analytics;
  assert.strictEqual(a.revenue.lifetime.premiumNgn,2500); // 1000 + 1500 default
  assert.strictEqual(a.revenue.lifetime.codeNgn,0);
  assert.strictEqual(a.revenue.lifetime.totalNgn,2500);
  // Today/daily[13] exact from ledger timestamps vs the stable Lagos
  // boundary — asserted even if midnight flipped since the approvals.
  const todayTotal=db.prepare(
    "SELECT COALESCE(SUM(amount_ngn),0) AS t FROM revenue_events WHERE created_at>=?")
    .get(sqlT(stable.starts.today)).t;
  assert.strictEqual(a.revenue.today.totalNgn,todayTotal,
    "revenue today exact (no silent skip on a day flip)");
  assert.strictEqual(a.daily[13].revenueNgn,todayTotal,
    "daily[13] is exactly today's revenue");
  assert.strictEqual(a.daily[13].date,
    new Date(stable.starts.today.getTime()+3600000).toISOString().slice(0,10),
    "daily[13] is the Lagos today date");
}
// Round-2 issue 138: EXACT period boundaries. Rows sit on the last
// second before and the first second of Lagos today/week/month/year
// with power-of-two amounts, so every period total identifies exactly
// which rows were included — lifetime-as-year, a 60-day month, or a
// month excluding today all change a total and fail. If a Lagos
// boundary flips mid-scenario the whole scenario retries with fresh
// boundaries instead of silently skipping the assertions.
async function revenueBoundaryScenario(){
  const env2={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
  let rr=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"d"}),env:env2});
  const H2={"x-admin-token":(await rr.json()).token};
  await admin({request:req({action:"analytics"},H2),env:env2}); // create tables
  const db2=env2.DB._db;
  const starts=lagosStarts();
  const sec=1000,day=864e5;
  // [ref, kind, method, amount, timestamp]
  const rows=[
    ["y-before","premium","manual",1,new Date(starts.year-sec)],
    ["y-first","premium","manual",2,starts.year],
    ["m-before","premium","manual",4,new Date(starts.month-sec)],
    ["m-first","premium","manual",8,starts.month],
    ["w-before","premium","manual",16,new Date(starts.week-sec)],
    ["w-first","premium","manual",32,starts.week],
    ["t-before","premium","manual",64,new Date(starts.today-sec)],
    ["t-first","premium","manual",128,starts.today],
    ["code-month","premium","code",256,starts.month],
    ["ad-year","sponsored","collected",512,starts.year],
    ["daily-first","premium","manual",1024,new Date(starts.today-13*day)],
    ["daily-before","premium","manual",2048,new Date(starts.today-14*day)],
  ];
  for(const [ref,kind,method,amount,at] of rows)
    db2.prepare("INSERT INTO revenue_events (ref,kind,method,amount_ngn,created_at) VALUES (?,?,?,?,?)")
      .run(ref,kind,method,amount,sqlT(at));
  // Task-earned premium activated at week start / before month start.
  db2.prepare("INSERT INTO premium (phone,method,activated_at) VALUES ('+2348000000001','task-earned',?)")
    .run(sqlT(starts.week));
  db2.prepare("INSERT INTO premium (phone,method,activated_at) VALUES ('+2348000000002','task-earned',?)")
    .run(sqlT(new Date(starts.month-sec)));
  rr=await admin({request:req({action:"analytics"},H2),env:env2});
  const analytics=(await rr.json()).analytics;
  if(JSON.stringify(lagosStarts())!==JSON.stringify(starts))return null; // flipped: retry
  const inPeriod=(at,from)=>at.getTime()>=from.getTime();
  const expectedPeriod=from=>{
    const sel=rows.filter(([, , , ,at])=>from===null||inPeriod(at,from));
    const prem=sel.filter(([,k,m])=>k==="premium"&&m!=="code");
    const code=sel.filter(([,k,m])=>k==="premium"&&m==="code");
    const ads=sel.filter(([,k])=>k==="sponsored");
    const sum=list=>list.reduce((t,[, , ,amt])=>t+amt,0);
    const taskFrom=from===null?new Date(0):from;
    return {premiumSales:prem.length,premiumNgn:sum(prem),
      codeSales:code.length,codeNgn:sum(code),
      taskFree:[starts.week,new Date(starts.month-sec)]
        .filter(at=>at>=taskFrom).length,
      sponsoredSales:ads.length,sponsoredNgn:sum(ads),
      totalNgn:sum(prem)+sum(code)+sum(ads)};
  };
  for(const [name,from] of [["today",starts.today],["week",starts.week],
      ["month",starts.month],["year",starts.year],["lifetime",null]])
    assert.deepStrictEqual(analytics.revenue[name],expectedPeriod(from),
      "revenue."+name+" exact at Lagos boundaries");
  // Daily[0..13] and monthly[0..11] values exact, bucketed by Lagos
  // calendar day/month independently of the server queries.
  const lagosDate=at=>new Date(at.getTime()+3600000).toISOString().slice(0,10);
  const expectedDaily=Array.from({length:14},(_,i)=>{
    const dayStart=new Date(starts.today-(13-i)*day);
    const date=lagosDate(dayStart);
    return {date,
      revenueNgn:rows.filter(([, , , ,at])=>lagosDate(at)===date)
        .reduce((t,[, , ,amt])=>t+amt,0),
      newContacts:0,downloads:0};
  });
  assert.deepStrictEqual(analytics.daily,expectedDaily,
    "daily chart exact for all 14 Lagos days");
  const lagosMonth=at=>new Date(at.getTime()+3600000).toISOString().slice(0,7);
  const lagosNow=new Date(Date.now()+3600000);
  const expectedMonthly=Array.from({length:12},(_,i)=>{
    const mStart=new Date(Date.UTC(lagosNow.getUTCFullYear(),
      lagosNow.getUTCMonth()-(11-i),1)-3600000);
    const month=lagosMonth(mStart);
    return {month,
      revenueNgn:rows.filter(([, , , ,at])=>lagosMonth(at)===month)
        .reduce((t,[, , ,amt])=>t+amt,0)};
  });
  assert.deepStrictEqual(analytics.monthly,expectedMonthly,
    "monthly chart exact for all 12 Lagos months");
  return true;
}
{
  let done=null;
  for(let attempt=0;attempt<5&&!done;attempt++)
    done=await revenueBoundaryScenario();
  assert.strictEqual(done,true,"revenue boundary scenario ran (no silent skip)");
}

// Round-2 issue 139: EVERY analytics count asserted exactly against a
// seeded mixed population, including premium-but-unregistered and a
// hidden contact, so premium != premiumContacts and conversion maths
// is pinned. Distinct byMethod counts pin the ordering too.
async function countsScenario(){
  const env3={DB:mockDB(),ADMIN_CODE:"OwnerPin9"};
  let rr=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"d"}),env:env3});
  const H3={"x-admin-token":(await rr.json()).token};
  await admin({request:req({action:"analytics"},H3),env:env3}); // create tables
  const db3=env3.DB._db,starts=lagosStarts(),sec=1000;
  const contact=(name,phone,city,gender,at)=>db3.prepare(
    "INSERT INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,?,?)")
    .run(name,phone,city,gender,sqlT(at));
  contact("Ada","+2348031234567","Lagos","female",starts.today);
  contact("Bob","+2348039876543","Oyo","male",starts.week);
  contact("Cee","+2348035554444","Lagos","female",new Date(starts.week-sec));
  contact("Dee","+2348031112222","Abuja",null,new Date(starts.month-sec));
  contact("Efe","+2348031113333","Lagos","male",new Date(starts.year-sec));
  const premium=(phone,method,hidden,at)=>db3.prepare(
    "INSERT INTO premium (phone,method,hidden,activated_at) VALUES (?,?,?,?)")
    .run(phone,method,hidden,sqlT(at));
  premium("+2348031234567","paystack",0,starts.today);
  premium("+2348039876543","paystack",1,starts.week); // hidden contact
  premium("+2348035554444","code",0,new Date(starts.month-sec));
  premium("+2348099998888","manual",0,starts.month); // premium, unregistered
  premium("+2348099997777","paystack",0,new Date(starts.year-sec)); // unregistered
  db3.prepare("INSERT INTO premium_codes (code,used_by) VALUES ('TBC-FREE1',NULL)").run();
  db3.prepare("INSERT INTO premium_codes (code,used_by) VALUES ('TBC-FREE2',NULL)").run();
  db3.prepare("INSERT INTO premium_codes (code,used_by) VALUES ('TBC-USED1','+2348031234567')").run();
  for(const [endpoint,phone] of [["https://push.example/a","+2348031234567"],
      ["https://push.example/b",null],["https://push.example/c","+2348039876543"]])
    db3.prepare("INSERT INTO push_subscriptions (endpoint,p256dh,auth,phone) VALUES (?,'p','a',?)")
      .run(endpoint,phone);
  for(const at of [starts.today,starts.week,new Date(starts.week-sec),
      new Date(starts.month-sec)])
    db3.prepare("INSERT INTO download_events (phone,created_at) VALUES ('+2348031234567',?)")
      .run(sqlT(at));
  db3.prepare("INSERT INTO revenue_events (ref,kind,method,amount_ngn,created_at) VALUES ('ps1','premium','paystack',1000,?)")
    .run(sqlT(starts.today));
  db3.prepare("INSERT INTO revenue_events (ref,kind,method,amount_ngn,created_at) VALUES ('ps2','premium','paystack',1500,?)")
    .run(sqlT(new Date(starts.year-sec)));
  db3.prepare("INSERT INTO revenue_events (ref,kind,method,amount_ngn,created_at) VALUES ('ad1','sponsored','collected',2000,?)")
    .run(sqlT(starts.month));
  db3.prepare("INSERT INTO revenue_events (ref,kind,method,amount_ngn,created_at) VALUES ('ad2','sponsored','opay-claim',3000,?)")
    .run(sqlT(starts.month));
  rr=await admin({request:req({action:"analytics"},H3),env:env3});
  const analytics=(await rr.json()).analytics;
  if(JSON.stringify(lagosStarts())!==JSON.stringify(starts))return null;
  const since=(list,from)=>list.filter(at=>at>=from).length;
  const contactAts=[starts.today,starts.week,new Date(starts.week-sec),
    new Date(starts.month-sec),new Date(starts.year-sec)];
  const premiumAts=[starts.today,starts.week,new Date(starts.month-sec),
    starts.month,new Date(starts.year-sec)];
  const downloadAts=[starts.today,starts.week,new Date(starts.week-sec),
    new Date(starts.month-sec)];
  assert.deepStrictEqual(analytics.counts,{
    contacts:5,
    contactsToday:since(contactAts,starts.today),
    contactsWeek:since(contactAts,starts.week),
    contactsMonth:since(contactAts,starts.month),
    premium:5,
    premiumWeek:since(premiumAts,starts.week),
    premiumMonth:since(premiumAts,starts.month),male:2,female:2,genderUnknown:1,
    pushSubs:3,pushPremium:2,pushFree:0,apps:0,savedPeople:downloadAts.some(at=>at<new Date("2026-12-28T19:50:00Z"))?1:0,tappedPeople:0,tappedToday:0,tappedWeek:0,downloadPeople:1,downloadPeopleToday:1,downloadPeopleWeek:1,downloads:4,
    pushOwner:0,pushWithApp:0,pushNoAppApple:0,pushNoApp:2,pushNobody:1,
    downloadsToday:since(downloadAts,starts.today),
    downloadsWeek:since(downloadAts,starts.week),
    unusedCodes:2,usedCodes:1,
    premiumContacts:3,premiumUnregistered:2,free:2,conversionPct:60,
  },"every analytics count exact for the seeded population");
  assert.deepStrictEqual(analytics.byMethod[0],{method:"paystack",n:3},
    "byMethod top method exact");
  assert.deepStrictEqual(
    [...analytics.byMethod].sort((x,y)=>x.method.localeCompare(y.method)),
    [{method:"code",n:1},{method:"manual",n:1},{method:"paystack",n:3}],
    "byMethod exact (paystack 3, code 1, manual 1)");
  assert.deepStrictEqual(
    [...analytics.adByMethod].sort((x,y)=>x.method.localeCompare(y.method)),
    [{method:"collected",n:1,total:2000},
     {method:"opay-claim",n:1,total:3000}],
    "adByMethod exact totals");
  assert.deepStrictEqual(analytics.paystack,{payments:2,totalNgn:2500},
    "paystack totals exact");
  assert.deepStrictEqual(
    [...analytics.states].sort((x,y)=>x.city.localeCompare(y.city)),
    [{city:"Abuja",n:1},{city:"Lagos",n:3},{city:"Oyo",n:1}],
    "states exact");
  return true;
}
{
  let done=null;
  for(let attempt=0;attempt<5&&!done;attempt++)
    done=await countsScenario();
  assert.strictEqual(done,true,"counts scenario ran (no silent skip)");
}

// ---- 143: execute the real admin page script with a fake DOM ----
const page=readPage("admin-panel.html");
for(const t of ["overview","approvals","sponsored","members","reviews","notifications","settings","security"])
  assert.ok(page.includes(`data-tab="${t}"`),t);
assert.match(page,/clamp\(13\.5px,3\.7vw,15px\)/);
assert.match(page,/--fluid:\.85/);
assert.ok(page.includes("PIN-AUTO-BEGIN")&&page.includes('inputmode="numeric"'));
// Round-2 issue 141: tab display by full cascade (specificity +
// !important + source order over every matching rule, @media
// included) — a later #panel section{display:block} must fail here.
{
  const rules=cssRules(page);
  const ancestors=[{tag:"body",classes:[],attrs:{}},
    {tag:"div",id:"panel",classes:[],attrs:{}},
    {tag:"main",classes:[],attrs:{}}];
  for(const tab of ["overview","approvals","sponsored","members",
      "reviews","notifications","settings","security"]){
    const plain={tag:"section",classes:[],attrs:{"data-tab":tab}};
    const on={tag:"section",classes:["on"],attrs:{"data-tab":tab}};
    for(const width of [360,430,800]){
      assert.strictEqual(
        winningDeclaration(rules,plain,"display",{ancestors,width})?.value,
        "none",tab+" tab hidden without .on at "+width+"px");
      assert.strictEqual(
        winningDeclaration(rules,on,"display",{ancestors,width})?.value,
        "block",tab+" tab shown with .on at "+width+"px");
    }
  }
  const hiddenWin=winningDeclaration(rules,
    {tag:"div",id:"panel",classes:[],attrs:{hidden:""}},"display",
    {ancestors:[ancestors[0]]});
  assert.strictEqual(hiddenWin?.value,"none","[hidden] wins display:none");
  assert.strictEqual(hiddenWin?.important,true,"[hidden] rule is !important");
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
      free:6,conversionPct:40,hidden:0,male:5,female:5,genderUnknown:0,pushSubs:3,pushPremium:1,pushFree:1,apps:4,savedPeople:2,downloadPeople:5,
      downloads:7,downloadsToday:1,downloadsWeek:2,unusedCodes:1,usedCodes:2},
    states:[{city:"Lagos",n:6}],byMethod:[{method:"paystack",n:2}],
    tasks:[{status:"pending",n:1}],ads:[{status:"live",n:1}],
    requests:[{status:"pending",n:1}],adByMethod:[{method:"collected",n:1,total:2000}],
    recentPremium:[],recentContacts:[],paystack:{payments:2,totalNgn:2500},
    daily:Array.from({length:14},(_,i)=>({date:"2026-12-"+String(i+10),revenueNgn:i*100,newContacts:i,downloads:0})),
    monthly:Array.from({length:12},(_,i)=>({month:"2026-"+String(i+1).padStart(2,"0"),revenueNgn:i*1000})),
    settings:{premiumPriceNgn:1500,dropDays:"1,3,5",dropHourLagos:20,announcement:"",
      registrationOpen:true,premiumSalesOpen:false,taskOpen:true,sponsoredOpen:false,maintenance:true}};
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
  // Round-2 issue 140: rendered switches are bound label->key with the
  // distinct stub pattern T/F/T/F/T; drop-day buttons show exactly
  // Mon/Wed/Fri selected. Then save the inverse pattern plus a changed
  // day set and assert the WHOLE settings object exactly — swapped
  // switches or truncated dropDays cannot pass.
  {
    const expectedSwitches=[
      ["registrationOpen","Registration open",true],
      ["premiumSalesOpen","Premium sales open",false],
      ["taskOpen","Earn-by-task open",true],
      ["maintenance","Maintenance mode",true]];
    const switchesHtml=doc.getElementById("set-switches").innerHTML;
    for(const [key,label,checked] of expectedSwitches){
      const seg=switchesHtml.match(new RegExp(
        "<b>"+label+"</b>[\\s\\S]*?id=\"set-"+key+"\"([^>]*)>"));
      assert.ok(seg,label+" label is bound to set-"+key);
      assert.strictEqual(/\bchecked\b/.test(seg[1]),checked,
        label+" rendered checked="+checked);
      assert.strictEqual(doc.getElementById("set-"+key).checked,checked,
        label+" switch element checked="+checked);
    }
    const dayBtns=doc.querySelectorAll("[data-drop-day]")
      .sort((x,y)=>+x.dataset.dropDay-+y.dataset.dropDay);
    assert.deepStrictEqual(dayBtns.map(b=>b.dataset.dropDay),
      ["0","1","2","3","4","5","6"],"seven drop-day buttons rendered");
    assert.deepStrictEqual(
      dayBtns.map(b=>b.classList.contains("ghost")),
      [true,false,true,false,true,false,true],
      "exactly Mon/Wed/Fri (1,3,5) selected, others ghost");
    // Change the day set: Fri off, Sat on -> "1,3,6".
    dayBtns[5].onclick();dayBtns[6].onclick();
    assert.deepStrictEqual(
      dayBtns.map(b=>b.classList.contains("ghost")),
      [true,false,true,false,true,true,false],
      "day toggles flip exactly Fri/Sat");
  }
  doc.getElementById("set-premium-price").value="2000";
  doc.getElementById("set-drop-hour").value="21";
  doc.getElementById("announce-text").value="Hello\nyou";
  for(const [k,v] of [["registrationOpen",false],["premiumSalesOpen",true],
      ["taskOpen",false],["maintenance",false]])
    doc.getElementById("set-"+k).checked=v;
  await doc.getElementById("settings-save").click();await flush();
  const saveCall=calls.find(c=>c.action==="settings-save");
  assert.ok(saveCall,"settings-save fetch sent (dead handler would fail)");
  assert.deepStrictEqual(saveCall.settings,{
    premiumPriceNgn:2000,dropHourLagos:21,dropDays:"1,3,6",
    registrationOpen:false,premiumSalesOpen:true,
    taskOpen:false,maintenance:false},
    "settings-save sends the exact inverse-pattern object + full dropDays");
  // The announcement is saved alone, and a too long one is not sent.
  const said=()=>calls.filter(c=>c.action==="settings-save").map(c=>c.settings);
  doc.getElementById("announce-text").value="Hello\nyou";
  await doc.getElementById("announce-save").click();await flush();
  assert.deepStrictEqual(said().slice(1),[{announcement:"Hello\nyou"}]);
  doc.getElementById("announce-text").value="x".repeat(301);
  await doc.getElementById("announce-save").click();await flush();assert.strictEqual(said().length,2);
  // Broadcast sends exact text/audience and reports the result.
  doc.getElementById("broadcast-text").value="New contacts tonight";
  doc.getElementById("to-premium").checked=true;
  await doc.getElementById("broadcast-send").click();await flush();
  const bc=calls.find(c=>c.action==="broadcast-push");
  assert.deepStrictEqual({text:bc.text,audience:bc.audience},
    {text:"New contacts tonight",audience:"premium"});
  assert.match(doc.getElementById("broadcast-status").textContent,/3 of 4 phone/);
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
// Diana 2026-12-27: correct PIN showed "server error". Login must
// survive D1 write failures in its own chain: with the session insert
// AND the security-attempts table broken, a wrong PIN is still a 401
// (never 500) and the correct PIN still unlocks, issuing the signed
// fallback session that panel actions accept.
{
  const raw=mockDB();
  const broken={_db:raw._db,batch:s=>raw.batch(s),exec:s=>raw.exec(s),
    prepare(sql){
      if(/INSERT INTO admin_sessions|security_attempts/.test(sql))
        throw new Error("simulated D1 failure");
      return raw.prepare(sql);
    }};
  const envB={DB:broken,ADMIN_CODE:"OwnerPin9",SEND_SECRET:"s"};
  let rr=await admin({request:req({action:"login",code:"WrongPin9",deviceId:"diana"}),env:envB});
  assert.strictEqual(rr.status,401,"wrong PIN with broken D1 writes is 401, not server error");
  rr=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"}),env:envB});
  assert.strictEqual(rr.status,200,"correct PIN unlocks despite broken session insert");
  const jB=await rr.json();
  assert.match(jB.token,/^[0-9a-f]{64}$/,"fallback session token is 64 hex");
  assert.match(rr.headers.get("set-cookie")||"",/tbc-admin-session=[0-9a-f]{64}/,
    "fallback session cookie set for owner download identity");
  rr=await admin({request:req({action:"settings-get"},{"x-admin-token":jB.token}),env:envB});
  assert.strictEqual(rr.status,200,"signed fallback session authorizes panel actions");
  rr=await admin({request:req({action:"settings-get"},{"x-admin-token":"0".repeat(64)}),env:envB});
  assert.strictEqual(rr.status,401,"forged 64-hex token still refused");
}
// Diana 2026-12-27 (Members tab): unlock worked but the panel showed
// "server error", counts "-", members Loading. Panel actions ran the
// ~70-statement DDL chain BEFORE auth and died with any DDL hiccup.
// Now: unauthenticated panel probes run zero DDL, and with every DDL
// statement failing, list/members/analytics still answer from the
// existing tables.
{
  const raw=mockDB();
  const envC={DB:raw,ADMIN_CODE:"OwnerPin9"};
  let rr=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"diana"}),env:envC});
  const tokC=(await rr.json()).token;
  rr=await admin({request:req({action:"list"},{"x-admin-token":tokC}),env:envC});
  assert.strictEqual(rr.status,200,"seed list ok (schema created)");
  rr=await admin({request:req({action:"analytics"},{"x-admin-token":tokC}),env:envC});
  assert.strictEqual(rr.status,200,"seed analytics ok (revenue schema created)");
  let ddl=0;
  const noDdl={_db:raw._db,batch:s=>raw.batch(s),exec:s=>raw.exec(s),
    prepare(sql){
      if(/^\s*(CREATE|ALTER|DROP)\b/i.test(sql)){ddl++;throw new Error("simulated DDL failure");}
      return raw.prepare(sql);
    }};
  const envD={DB:noDdl,ADMIN_CODE:"OwnerPin9"};
  rr=await admin({request:req({action:"list"}),env:envD});
  assert.strictEqual(rr.status,401,"unauthenticated list refused");
  assert.strictEqual(ddl,0,"unauthenticated panel probe runs zero DDL");
  for(const action of ["list","members","analytics","settings-get"]){
    rr=await admin({request:req({action},{"x-admin-token":tokC}),env:envD});
    assert.strictEqual(rr.status,200,action+" survives total DDL failure");
  }
  const jD=await (await admin({request:req({action:"list"},{"x-admin-token":tokC}),env:envD})).json();
  assert.strictEqual(typeof jD.totalContacts,"number","list counts present despite DDL failure");
}
console.log("admin analytics/settings/members tests pass");
