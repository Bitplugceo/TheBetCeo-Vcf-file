// "Did you save it to your phone?", the groups of a message, and the new numbers
// in the Admin (owner 2026-12-28).
import assert from "node:assert/strict";
import {mockDB,makePush,readPage,logIn,ownerPhone} from "./helpers.test.mjs";
import {onRequest as contacts,ensureTables} from "../functions/api/contacts.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {notifyTick} from "../functions/api/notify-cron.js";
import {ensureSponsoredTables} from "../functions/api/sponsored.js";

const push=await makePush();
const ADA="+2348031234567",BOB="+2348039876543",CAROL="+2348035554444",DAN="+2348035554445";
const env={DB:mockDB(),...push.envFields,ADMIN_CODE:"73519248"},db=env.DB._db;
await ensureTables(env.DB);await ensureSponsoredTables(env.DB);
await contacts({request:new Request("https://x/api/contacts?action=count"),env});
const key={},recs={};
for(const [n,p] of [["ada",ADA],["bob",BOB],["carol",CAROL],["dan",DAN]]){key[p]=await logIn(env,p,{name:n});
  if(p!==DAN){recs[n]=await push.receiver();await push.seedSub(env,"https://push.example/"+n,recs[n],p);}}
recs.owner=await push.receiver();await push.seedSub(env,"https://push.example/owner",recs.owner,ownerPhone());
recs.out=await push.receiver();await push.seedSub(env,"https://push.example/out",recs.out,null);
db.prepare("INSERT INTO premium (phone,method) VALUES (?,'test')").run(ADA);

const stub=push.stubFetch();
try{
  // Tuesday 2027-01-05 is no drop day: only this reminder can go out.
  const tick=async iso=>{const from=stub.calls.length;const r=await notifyTick(env,new Date(iso));assert.deepStrictEqual(r.errors,[]);
    return stub.calls.slice(from).map(c=>c.url.split("/").pop()).sort();};
  assert.deepStrictEqual(await tick("2027-01-05T19:30:00Z"),[],"nobody downloaded");
  const file=(p,at)=>db.prepare("INSERT INTO download_events (phone,premium,state,gender,n,created_at) VALUES (?,0,'all','all',300,?)").run(p,at);
  file(BOB,"2027-01-05 22:00:00");file(ADA,"2026-12-20 10:00:00");file(DAN,"2027-01-05 22:00:00"); // Ada's is old, Dan has no notifications
  assert.deepStrictEqual(await tick("2027-01-05T22:05:00Z"),[],"not while the file is still being opened");
  assert.deepStrictEqual(await tick("2027-01-05T22:15:00Z"),["bob"],"some minutes later, a free member too, also late in the evening");
  const got=await push.decrypt(recs.bob,stub.calls.at(-1).body);
  assert.match(got.body,/^Did you save your contacts to your phone\? 📲\nDownloading alone is not enough\./);assert.strictEqual(got.url,"/?saved=ask");
  assert.deepStrictEqual(await tick("2027-01-05T22:30:00Z"),[],"once");
  assert.deepStrictEqual(await tick("2027-01-05T23:10:00Z"),[],"a new day in Lagos, but it is night");
  assert.deepStrictEqual(await tick("2027-01-06T08:59:00Z"),[],"before 10am");
  assert.deepStrictEqual(await tick("2027-01-06T09:00:00Z"),["bob"],"the next day at 10am");
  assert.deepStrictEqual(await tick("2027-01-06T15:00:00Z"),[],"once a day");
  await Promise.all([tick("2027-01-08T10:00:00Z"),tick("2027-01-08T10:00:01Z")]); // Ada gets the new file message of Thursday here
  assert.strictEqual(stub.calls.filter(c=>c.url.endsWith("/bob")).length,3,"two runs at once: one message");
  assert.deepStrictEqual(await tick("2027-01-13T10:00:00Z"),[],"a week later it stops");

  // "I have saved it": only with the own login, and it ends the reminders for this file.
  const saved=(p,k)=>contacts({request:new Request("https://x/api/contacts",{method:"POST",headers:{"content-type":"application/json",...(k?{"x-device-token":k}:{})},body:JSON.stringify({action:"file-saved",phone:p})}),env});
  file(CAROL,"2027-01-13 10:00:00");
  assert.strictEqual((await saved(CAROL)).status,401);assert.strictEqual((await saved(CAROL,key[BOB])).status,401);
  assert.strictEqual((await saved(CAROL,key[CAROL])).status,200);
  db.prepare("UPDATE save_reminders SET saved_at='2027-01-13 10:05:00' WHERE phone=?").run(CAROL);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM download_events WHERE saved_at IS NOT NULL AND phone=?").get(CAROL).n,1);
  assert.deepStrictEqual(await tick("2027-01-13T10:30:00Z"),[]);assert.deepStrictEqual(await tick("2027-01-14T10:30:00Z").then(x=>x.filter(n=>n==="carol")),[]);
  file(CAROL,"2027-01-15 10:00:00");
  assert.ok((await tick("2027-01-15T10:30:00Z")).includes("carol"),"a new file starts again");
  // The site is paused: nothing goes out, and nobody is written down as told.
  file(BOB,"2027-01-20 09:00:00");
  const A=async b=>{const r=await admin({request:new Request("https://x/api/admin",{method:"POST",headers:{"content-type":"application/json","x-admin-token":tok},body:JSON.stringify(b)}),env});return {status:r.status,...await r.json()};};
  let tok="";tok=(await A({action:"login",code:"73519248"})).token;assert.ok(tok);
  assert.strictEqual((await A({action:"settings-save",settings:{maintenance:true}})).status,200);
  assert.deepStrictEqual(await tick("2027-01-20T10:00:00Z"),[]);
  assert.strictEqual((await A({action:"settings-save",settings:{maintenance:false}})).status,200);
  assert.deepStrictEqual(await tick("2027-01-20T10:15:00Z"),["bob","carol"],"Carol did not save her second file yet");

  // The owner's message: everybody, only Premium, only not Premium.
  const send=async b=>{const from=stub.calls.length;const r=await A({action:"broadcast-push",text:"Hello",...b});return [r.status,stub.calls.slice(from).map(c=>c.url.split("/").pop()).sort()];};
  assert.deepStrictEqual(await send({audience:"all"}),[200,["ada","bob","carol","out","owner"]]);
  assert.deepStrictEqual(await send({audience:"premium"}),[200,["ada"]]);
  assert.deepStrictEqual(await send({audience:"free"}),[200,["bob","carol"]],"not the owner, not a phone nobody is logged in on");
  assert.deepStrictEqual(await send({premiumOnly:true}),[200,["ada"]],"an Admin page that was open before");
  for(const audience of ["save:x","owner","",null,"Premium"])assert.deepStrictEqual(await send({audience}),[400,[]],"never everybody by accident");

  // The numbers.
  db.prepare("UPDATE login_accounts SET app_counted_at='2027-01-01 00:00:00' WHERE phone IN (?,?)").run(ADA,BOB);
  const {analytics:a}=await A({action:"analytics",fresh:true});
  const {pushSubs,pushPremium,pushFree,apps,savedPeople,tappedPeople,downloadPeople,downloads}=a.counts;
  assert.deepStrictEqual({pushSubs,pushPremium,pushFree,apps,savedPeople,tappedPeople,downloadPeople,downloads},
    {pushSubs:5,pushPremium:1,pushFree:2,apps:2,savedPeople:2,tappedPeople:1,downloadPeople:4,downloads:6},"6 files, but 4 people; Ada took hers before the button, Carol tapped");
  assert.deepStrictEqual((await A({action:"notes"})).messages.map(m=>m.audience).sort(),["all","free","premium","premium"]);
  assert.deepStrictEqual((await A({action:"members",query:"",filter:"app"})).members.map(m=>m.phone).sort(),[ADA,BOB].sort());
}finally{stub.restore();}

// ---- the pages ----
{
  const page=readPage("index.html"),panel=readPage("admin-panel.html");
  assert.match(page,/id="saved-btn">Yes, I have saved it ✅/);
  assert.match(page,/store\.del\(perNumber\("tbc-file-saved"\)\); askSaved\(true\);/,"asked on the file page after every file, also without notifications");
  const box=page.slice(page.indexOf('id="filebox"'),page.indexOf("<script",page.indexOf('id="filebox"')));
  assert.ok(box.includes('id="saved-btn"'),"the button stands on the download page");
  assert.match(page,/"file-close"\)\.addEventListener\("click", \(\) => \{ if \(waiting\) return;/,"no way back before it is tapped");
  const card=page.slice(page.indexOf('<section id="download"'),page.indexOf('<section id="premium"'));
  assert.ok(card.includes('id="reset-btn"'),"Reset my downloads stands at the download");
  const tab=n=>{const i=panel.indexOf('<section data-tab="'+n+'"');return panel.slice(i,panel.indexOf("</section>",i));};
  for(const id of ["to-all","to-premium","to-free","broadcast-text","broadcast-send","broadcast-list","owner-push-btn"]){
    assert.ok(tab("notifications").includes('id="'+id+'"'),id);assert.ok(!tab("settings").includes('id="'+id+'"'),id+" left Settings");}
  for(const w of ["People with the app 📲","Phones with notifications 🔔","People who saved","People who downloaded","Files downloaded"])assert.ok(panel.includes(w),w);
}
console.log("save-reminder.test.mjs OK");
