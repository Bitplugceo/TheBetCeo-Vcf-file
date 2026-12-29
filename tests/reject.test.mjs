// Reject with a reason: one member hears it, nobody else, and does it again.
// And: nobody is stopped because other people use the same connection.
import assert from "node:assert/strict";
import {mockDB,logIn,makePush,postedTask,validPngBytes,readPage,openHours} from "./helpers.test.mjs";
import {onRequest as admin,rejectReason,REASON_MAX} from "../functions/api/admin.js";
import {onRequest as task} from "../functions/api/task.js";
import {onRequest as premium} from "../functions/api/premium.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as pay} from "../functions/api/paystack-init.js";
import {onRequest as verify} from "../functions/api/paystack-verify.js";
import {ensureSubs} from "../functions/api/subscribe.js";
const push=await makePush(),PIN="73519248",A="+2348031234567",B="+2348039876543",C="+2348051112223";
const env={DB:mockDB(),ADMIN_CODE:PIN,SEND_SECRET:"made-up-secret",...push.envFields},db=env.DB._db,K={};openHours(db);
// The live table is older than the reason: the Admin alone must add it.
db.exec("CREATE TABLE premium_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT, proof_mime TEXT, proof_data BLOB)");
for(const [p,n] of [[A,"Ada"],[B,"Bola"],[C,"Chi"]])K[p]=await logIn(env,p,{name:n});
const post=(fn,body,head={})=>fn({request:new Request("https://x/api",{method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":"4.4.4.4",...head},body:JSON.stringify(body)}),env});
const token=(await (await post(admin,{action:"login",code:PIN,deviceId:"d"})).json()).token;assert.ok(token);
const say=async b=>{const r=await post(admin,b,{"x-admin-token":token});return {status:r.status,...await r.json()};};
const look=async(p,k=K[p])=>{const r=await task({request:new Request("https://x/api/task?phone="+encodeURIComponent(p),{headers:{"x-device-token":k}}),env});return {code:r.status,...await r.json()};};
const upload=async p=>{postedTask(env,p);const f=new FormData();f.append("phone",p);f.append("kind","group");f.append("proof",new File([validPngBytes(),new Uint8Array(400)],"a.png",{type:"image/png"}));
  return (await task({request:new Request("https://x/api/task",{method:"POST",headers:{"cf-connecting-ip":"4.4.4.4","x-device-token":K[p]},body:f}),env})).status;};
const idOf=p=>db.prepare("SELECT id FROM task_submissions WHERE phone=? ORDER BY id DESC LIMIT 1").get(p).id;
await ensureSubs(env.DB);await look(A);
const phones={};for(const p of [A,B,C]){phones[p]=await push.receiver();await push.seedSub(env,"https://push.example/"+p.slice(1),phones[p],p);}

assert.deepStrictEqual(rejectReason("  Too\n early \u202e "),{text:"Too early"});assert.deepStrictEqual(rejectReason(undefined),{text:""});
assert.strictEqual(rejectReason("x".repeat(REASON_MAX)).text.length,200);assert.ok(rejectReason("x".repeat(REASON_MAX+1)).error);

const stub=push.stubFetch(()=>new Response("",{status:201}));
try{
  // ---- task proof ----
  assert.strictEqual(await upload(A),201);assert.strictEqual(await upload(B),201);stub.calls.length=0;
  let r=await say({action:"task-reject",id:idOf(A),reason:"y".repeat(201)});assert.strictEqual(r.status,400);
  assert.strictEqual((await look(A)).status,"pending","a reason that is too long decides nothing");assert.strictEqual(stub.calls.length,0);
  const why="Posted 8:44, picture 8:45. Leave it <b>10 minutes</b>.";
  r=await say({action:"task-reject",id:idOf(A),reason:why});
  assert.strictEqual(r.status,200);assert.strictEqual(r.premium,false);assert.strictEqual(r.pushSent,1);
  assert.deepStrictEqual(stub.calls.map(c=>c.url),["https://push.example/"+A.slice(1)],"one message, to that one phone");
  const got=await push.decrypt(phones[A],new Uint8Array(stub.calls[0].body));
  assert.match(got.body,/^Task not approved yet ❌\nReason: Posted 8:44, picture 8:45\. Leave it <b>10 minutes<\/b>\.\nDo it again: post the link in 2 groups, leave it there for 10 minutes/);assert.match(got.url,/#earn-premium$/);
  assert.strictEqual((await look(A)).reason,why);assert.strictEqual((await look(B)).reason,null);assert.strictEqual((await look(B)).status,"pending");
  assert.strictEqual((await look(A,K[B])).code,401,"nobody else reads it");assert.ok(!JSON.stringify(await look(A,K[B])).includes("8:44"));
  stub.calls.length=0;await say({action:"task-reject",id:idOf(A),reason:"again"});
  assert.strictEqual(stub.calls.length,0,"a second tap sends nothing");assert.strictEqual((await look(A)).reason,why);
  // They do it again: post, wait, upload. The old reason is gone.
  assert.strictEqual(await upload(A),201);let a=await look(A);assert.strictEqual(a.status,"pending");assert.strictEqual(a.reason,null);
  // Without words (an older Admin page) the message still goes out.
  stub.calls.length=0;r=await say({action:"task-reject",id:idOf(B)});assert.strictEqual(r.pushSent,1);
  assert.ok(!(await push.decrypt(phones[B],new Uint8Array(stub.calls[0].body))).body.includes("Reason"));
  // Premium by payment in between: no rejection reaches them.
  db.prepare("INSERT INTO premium (phone,method) VALUES (?,'paystack')").run(A);stub.calls.length=0;
  r=await say({action:"task-reject",id:idOf(A),reason:"no"});assert.strictEqual(r.alreadyPremium,true);assert.strictEqual(stub.calls.length,0);assert.strictEqual((await look(A)).reason,null);
  // ---- payment receipt ----
  const receipt=async p=>{db.prepare("INSERT INTO premium_requests (phone) VALUES (?)").run(p);};
  await receipt(C);stub.calls.length=0;
  r=await say({action:"reject",phone:C,reason:"I have not received this money."});assert.strictEqual(r.status,200);assert.strictEqual(r.pushSent,1);
  assert.deepStrictEqual(stub.calls.map(c=>c.url),["https://push.example/"+C.slice(1)]);
  assert.match((await push.decrypt(phones[C],new Uint8Array(stub.calls[0].body))).body,/^Payment not approved yet ❌\nReason: I have not received this money\.\nUpload a clear receipt/);
  assert.deepStrictEqual((await look(C)).payRejected,{reason:"I have not received this money."});assert.strictEqual((await look(B)).payRejected,null);
  await receipt(C);assert.strictEqual((await look(C)).payRejected,null,"a new receipt waits: the old answer is gone");
  r=await say({action:"approve",phone:C,reason:"x"});assert.strictEqual(r.premium,true);assert.strictEqual((await look(C)).payRejected,null);
  assert.strictEqual(db.prepare("SELECT reason FROM premium_requests WHERE phone=? ORDER BY id DESC LIMIT 1").get(C).reason,null);
  // Notifications off: rejected all the same, and the Admin is told.
  db.prepare("DELETE FROM push_subscriptions WHERE phone=?").run(B);assert.strictEqual(await upload(B),201);
  r=await say({action:"task-reject",id:idOf(B),reason:"Only 1 group"});assert.strictEqual(r.pushSent,0);assert.strictEqual((await look(B)).reason,"Only 1 group");
}finally{stub.restore();}

// ---- downloads count for each person, not for each connection ----
{
  const get=(p,ip="4.4.4.4")=>contacts({request:new Request("https://x/api/contacts?action=list&phone="+encodeURIComponent(p),{headers:{"x-device-token":K[p],"cf-connecting-ip":ip}}),env});
  assert.strictEqual((await get(A)).status,200);assert.strictEqual((await get(B)).status,200);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM download_budget").get().n,2,"one count for each person");
  const n=db.prepare("SELECT MIN(rows_served) n FROM download_budget").get().n;assert.ok(n>=3);
  db.prepare("DELETE FROM download_budget").run();await get(A);db.prepare("UPDATE download_budget SET rows_served=150000").run();
  const no=await get(A);assert.strictEqual(no.status,429);assert.match((await no.json()).message,/You downloaded many times this hour/);
  assert.strictEqual((await get(A,"7.7.7.7")).status,429,"another connection does not start again");
  assert.strictEqual((await get(B)).status,200,"the next person behind the same address downloads");
}
// ---- payments: 100 an hour from one connection ----
{
  const at=(kind,n)=>db.prepare("UPDATE security_attempts SET fails=? WHERE kind=?").run(n,kind);
  const e={...env,PAYSTACK_SECRET_KEY:"sk_made_up"},real=globalThis.fetch;globalThis.fetch=async()=>new Response("{}",{status:500});
  const call=async(fn,b)=>(await fn({request:new Request("https://x/api",{method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":"4.4.4.4"},body:JSON.stringify(b)}),env:e})).status;
  try{
    for(const [fn,kind,body,max] of [[pay,"paystack-init",{phone:B,deviceToken:K[B]},100],[premium,"premium-request",{action:"request",phone:B,deviceToken:K[B]},100],[verify,"paystack-verify",{reference:"ref-1234"},300]]){
      await call(fn,body);at(kind,max-1);assert.notStrictEqual(await call(fn,body),429,kind+" "+max);assert.strictEqual(await call(fn,body),429,kind+" "+(max+1));
    }
  }finally{globalThis.fetch=real;}
}
// ---- the pages ----
{
  const adm=readPage("admin-panel.html"),home=readPage("index.html"),mine=readPage("profile.html");
  assert.match(adm,/<textarea id="reject-text"[^>]*maxlength="200"/);assert.match(adm,/if\(!reason\)\{[^\n]*Type the reason first/);
  assert.ok(!/confirm\("Reject the (task proof|payment)/.test(adm));
  for(const id of ["earn-rejected","pay-rejected"])assert.ok(home.includes('id="'+id+'" class="not-ok"'));
  assert.match(home,/"<br><b>Reason:<\/b> "\+escHtml\(j\.reason\)/,"the words are shown as words, never as page code");
  assert.match(home,/✅ Correct<br>Post: <b>8:44<\/b><br>Phone clock: <b>8:55<\/b>/);assert.match(home,/❌ Too early<br>Post: <b>8:44<\/b><br>Phone clock: <b>8:45<\/b>/);
  assert.match(mine,/st\.textContent="❌ Task not approved yet\. "\+\(j\.reason\?"Reason: "\+j\.reason/);
}
// ---- the install question: everybody on the website, Premium too ----
{
  const home=readPage("index.html"),body=home.slice(home.indexOf("function maybeShowInstall("),home.indexOf('$("install-close").addEventListener("click", () => hideInstall'));
  const run=({app=false,owner=false,premium=false,seen=false,ask=true,ua="Android"})=>{const on=new Set(),el=id=>({classList:{contains:()=>false,add:()=>on.add(id)}});
    new Function("$","installStandalone","isPremiumLocal","window","installDismissedThisPage","navigator",body+";maybeShowInstall(0)")(el,()=>app,()=>premium,{__tbcOwner:owner,__tbcAskInstall:ask},seen,{userAgent:ua});return on.has("install-sheet");};
  assert.strictEqual(run({}),true);assert.strictEqual(run({premium:true}),true,"Premium members too");
  assert.strictEqual(run({ask:false}),false,"after the login the app screen decides; who has the app is not asked");
  assert.strictEqual(run({app:true}),false,"never inside the app");assert.strictEqual(run({owner:true}),false);assert.strictEqual(run({seen:true}),false,"closed: not again on this page");
  assert.ok(!/premium[^\n]*\$\("install-sheet"\)/i.test(home),"nothing closes it because somebody is Premium");
  // Without an install box of the phone, the steps come in a box above the login.
  const guide=home.slice(home.indexOf("function installFallbackGuide()"),home.indexOf('$("install-btn").addEventListener("click", async'));
  const tap=ua=>{let out="";new Function("window","navigator","openIphoneInstallGuide","setOS","$","notice",guide+";installFallbackGuide()")({},{userAgent:ua,platform:""},()=>out="pictures",()=>{},()=>null,(a,b)=>out=a+"\n"+b);return out;};
  assert.match(tap("Android 13 Chrome/130 Mobile"),/^Install TheBetCeo 📲\n1\. Tap ⋮ at the top right of Chrome\.\n2\. .*\n3\. Tap Install\./);
  assert.match(tap("Android 13; wv) [FB_IAB/FB4A;FBAV/450]"),/1\. .*Open in Chrome/);
  assert.strictEqual(tap("iPhone Version/17.5 Safari/604.1"),"pictures");assert.match(tap("iPhone Instagram 330.0"),/^Open it in Safari first/);
}
console.log("reject.test.mjs OK");
