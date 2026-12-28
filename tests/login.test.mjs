// The one login of the site (owner 2026-12-27): number + 4-digit PIN.
import assert from "node:assert/strict";
import {mockDB,readPage,ownerPhone,ownerLocal,logIn,TEST_PIN,makeDocument,makeStorage,flush,validPngBytes} from "./helpers.test.mjs";
import {onRequest as account,startLogin,easyPin} from "../functions/api/account.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as contacts,ensureTables} from "../functions/api/contacts.js";
import {onRequest as premium} from "../functions/api/premium.js";
import {onRequest as task} from "../functions/api/task.js";
import {onRequest as photo} from "../functions/api/profile-photo.js";
import {onRequest as sponsored} from "../functions/api/sponsored.js";
import {onRequest as psInit} from "../functions/api/paystack-init.js";
import {onRequest as subscribe} from "../functions/api/subscribe.js";
import {onRequest as verify} from "../functions/api/paystack-verify.js";
import {issueDeviceToken} from "../functions/api/device-token.js";

const A="+2348031234567",B="+2348039876543",PIN="246810";
const newEnv=()=>({DB:mockDB(),ADMIN_KEY:PIN,SEND_SECRET:"made-up",PAYSTACK_SECRET_KEY:"made-up"});
const post=(fn,env,body,h={})=>fn({env,request:new Request("https://x/api",{method:"POST",
  headers:{"content-type":"application/json","cf-connecting-ip":"1.1.1.1",...h},body:JSON.stringify(body)})});
const ask=async(env,body,h)=>{const r=await post(account,env,body,h);return {status:r.status,cookie:r.headers.get("set-cookie")||"",...(await r.json())};};
const one=(env,sql,...a)=>env.DB._db.prepare(sql).get(...a);
const run=(env,sql,...a)=>env.DB._db.prepare(sql).run(...a);
const person={name:"Ada ⭐️",city:"Lagos",gender:"female",pin:TEST_PIN};
const openAdmin=async env=>({"x-admin-token":(await (await post(admin,env,{action:"login",code:PIN,deviceId:"d"})).json()).token});

// ---- create: the account and the saved number are one step ----
{
  const env=newEnv();
  assert.deepStrictEqual((await ask(env,{action:"check",phone:"08031234567"})).hasLogin,false);
  for(const [bad,words] of [[{name:" "},/name/],[{city:"Paris"},/state/],[{city:"Unknown"},/state/],[{gender:"x"},/Female or Male/],
      [{pin:"12"},/4 numbers/],[{pin:"12345"},/4 numbers/],[{pin:"abcd"},/4 numbers/],[{pin:""},/4 numbers/],
      [{pin:"0000"},/easy/],[{pin:"7777"},/easy/],[{pin:"1234"},/easy/],[{pin:"4321"},/easy/],[{pin:"4567"},/easy/]]){
    const r=await ask(env,{action:"create",phone:A,...person,...bad});
    assert.strictEqual(r.status,400,JSON.stringify(bad));assert.match(r.message,words);assert.strictEqual(r.deviceToken,undefined);
  }
  for(const phone of ["12345","","06031234567","08000000000"])assert.strictEqual((await ask(env,{action:"create",phone,...person})).status,400);
  assert.strictEqual(one(env,"SELECT COUNT(*) n FROM login_accounts").n+one(env,"SELECT COUNT(*) n FROM contacts").n,0,"a refusal leaves nothing");
  let r=await ask(env,{action:"create",phone:"0803 123 4567",...person});
  assert.strictEqual(r.status,200);assert.strictEqual(r.created,true);assert.strictEqual(r.phone,A);
  assert.match(r.deviceToken,/^[0-9a-f]{64}$/);assert.match(r.cookie,/tbc-device-token=[0-9a-f]{64}.*HttpOnly/);
  assert.deepStrictEqual(r.me,{name:"Ada",city:"Lagos",gender:"female"});
  assert.deepStrictEqual({...one(env,"SELECT name,city,gender FROM contacts WHERE phone=?",A)},{name:"Ada.TBC",city:"Lagos",gender:"female"},"the number is saved");
  const row=one(env,"SELECT * FROM login_accounts");assert.ok(!JSON.stringify(row).includes(TEST_PIN),"the PIN is never stored as text");
  // Nobody can take a number that has an account.
  r=await ask(env,{action:"create",phone:A,...person,name:"Thief",pin:"5208"});
  assert.strictEqual(r.status,409);assert.strictEqual(r.hasLogin,true);assert.strictEqual(r.deviceToken,undefined);
  assert.strictEqual(one(env,"SELECT name n FROM contacts WHERE phone=?",A).n,"Ada.TBC");
  assert.strictEqual((await ask(env,{action:"check",phone:A})).hasLogin,true);
  // A number the owner put in the list: the person's own words count, the old ones are kept for the owner.
  run(env,"INSERT INTO contacts (name,phone,city) VALUES ('Old Name.TBC',?,'Unknown')",B);
  await logIn(env,B,{name:"Bob",city:"Oyo",gender:"male"});
  assert.strictEqual(one(env,"SELECT name||city||gender v FROM contacts WHERE phone=?",B).v,"Bob.TBCOyomale");
  assert.strictEqual(one(env,"SELECT old_name v FROM login_accounts WHERE phone=?",B).v,"Old Name.TBC");
  assert.strictEqual(one(env,"SELECT COUNT(*) n FROM contacts WHERE phone=?",B).n,1);
  for(const [body,status] of [[null,400],[[],400],[{action:"x"},400],[{},400]])assert.strictEqual((await ask(env,body)).status,status);
  assert.strictEqual((await account({env,request:new Request("https://x/api/account")})).status,405);
}
// ---- the owner's number is never open here ----
{
  const env=newEnv();
  for(const action of ["check","create","login"])for(const phone of [ownerPhone(),ownerLocal()]){
    const r=await ask(env,{action,phone,...person});assert.strictEqual(r.status,403);assert.strictEqual(r.owner,true);assert.strictEqual(r.deviceToken,undefined);}
  const H=await openAdmin(env);
  assert.strictEqual((await post(admin,env,{action:"reset-pin",phone:ownerPhone()},H)).status,404);
}
// ---- 3 trials, then a wait that grows; the right PIN is refused too while it lasts ----
{
  const env=newEnv();await logIn(env,A);
  const go=(pin,ip="7.7.7.7")=>ask(env,{action:"login",phone:A,pin},{"cf-connecting-ip":ip});
  const minutes=()=>Math.round(one(env,"SELECT (julianday(locked_until)-julianday('now'))*1440 m FROM login_accounts").m);
  const over=()=>run(env,"UPDATE login_accounts SET locked_until=datetime('now','-1 second')");
  assert.strictEqual((await ask(env,{action:"login",phone:B,pin:TEST_PIN})).status,404,"no account");
  assert.deepStrictEqual([(await go("1111")).triesLeft,(await go("1112")).triesLeft],[2,1]);
  let r=await go("1113");assert.strictEqual(r.status,429);assert.strictEqual(r.locked,true);assert.match(r.message,/Wait 15 minutes/);
  r=await go(TEST_PIN,"8.8.8.8");assert.strictEqual(r.status,429,"also for the right PIN, from anywhere");assert.strictEqual(minutes(),15);
  over();for(const p of ["1","2","3"])await go("222"+p);assert.strictEqual(minutes(),60);
  over();for(const p of ["1","2","3"])await go("333"+p);assert.strictEqual(minutes(),1440);
  over();r=await go(TEST_PIN);assert.strictEqual(r.status,200);assert.match(r.deviceToken,/^[0-9a-f]{64}$/);
  assert.strictEqual(one(env,"SELECT tries t FROM login_accounts").t,0,"counted from the start again");
  assert.strictEqual((await go("1111")).triesLeft,2);
  // One connection that guesses at many numbers is stopped.
  const e2=newEnv();for(let i=0;i<40;i++)await logIn(e2,"+23480310"+String(20011+i*13),{ip:"10.1.1."+i});
  let looked=0,stopped=false;
  for(let i=0;i<40&&!stopped;i++)for(let k=0;k<3;k++){
    r=await ask(e2,{action:"login",phone:"+23480310"+String(20011+i*13),pin:"111"+k},{"cf-connecting-ip":"6.6.6.6"});
    if(r.error==="too many"){stopped=true;break;}looked++;}
  assert.ok(stopped&&looked<=100,"stopped after "+looked);
}
// ---- one time everybody starts again; the owner stays; the list is kept ----
{
  const env=newEnv();
  env.DB._db.exec(`CREATE TABLE premium (phone TEXT PRIMARY KEY, hidden INTEGER NOT NULL DEFAULT 0, method TEXT, activated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE push_subscriptions (id INTEGER PRIMARY KEY, endpoint TEXT, phone TEXT);CREATE TABLE verify_pass (phone TEXT)`);
  for(const [p,m] of [[A,"paystack"],[B,"task-earned"],[ownerPhone(),"owner"]])run(env,"INSERT INTO premium (phone,method,activated_at) VALUES (?,?,'2026-12-20 10:00:00')",p,m);
  const key=await issueDeviceToken(env.DB,A),own=await issueDeviceToken(env.DB,ownerPhone());
  run(env,"INSERT INTO push_subscriptions (endpoint,phone) VALUES ('a',?),('o',?)",A,ownerPhone());run(env,"INSERT INTO verify_pass VALUES (?)",A);
  await startLogin(env.DB);await startLogin(env.DB);
  assert.deepStrictEqual(env.DB._db.prepare("SELECT phone FROM premium").all().map(r=>r.phone),[ownerPhone()]);
  assert.deepStrictEqual(env.DB._db.prepare("SELECT phone,method,activated_at FROM premium_before_login ORDER BY phone").all().map(r=>({...r})),
    [{phone:A,method:"paystack",activated_at:"2026-12-20 10:00:00"},{phone:B,method:"task-earned",activated_at:"2026-12-20 10:00:00"}]);
  assert.deepStrictEqual(env.DB._db.prepare("SELECT phone p FROM push_subscriptions ORDER BY endpoint").all().map(r=>r.p),[null,ownerPhone()],"messages still come, private ones wait for the login");
  assert.strictEqual(one(env,"SELECT COUNT(*) n FROM verify_pass").n,0);
  assert.strictEqual((await ask(env,{action:"me",phone:A,deviceToken:key})).loggedIn,false,"the old key is dead");
  assert.strictEqual((await ask(env,{action:"me",phone:ownerPhone(),deviceToken:own})).loggedIn,true,"the owner stays");
  // It fails halfway: nothing is lost and it is tried again.
  const e2=newEnv();e2.DB._db.exec("CREATE TABLE premium (phone TEXT PRIMARY KEY, hidden INTEGER DEFAULT 0, method TEXT, activated_at TEXT)");run(e2,"INSERT INTO premium (phone,method) VALUES (?,'paystack')",A);
  const batch=e2.DB.batch;e2.DB.batch=async()=>{throw new Error("down");};
  await assert.rejects(startLogin(e2.DB));assert.strictEqual(one(e2,"SELECT COUNT(*) n FROM premium").n,1);
  e2.DB.batch=batch;await startLogin(e2.DB);assert.strictEqual(one(e2,"SELECT COUNT(*) n FROM premium").n,0);
}
// ---- everything private needs the login of exactly that number ----
{
  const env=newEnv(),mine=await logIn(env,A),other=await logIn(env,B,{name:"Bob"});
  run(env,"INSERT INTO premium (phone,method) VALUES (?,'test')",A);
  const get=(fn,q,k)=>fn({env,request:new Request("https://x/api?"+q,{headers:{"cf-connecting-ip":"1.1.1.1",...(k?{"x-device-token":k}:{})}})});
  const form=(fields,k)=>{const f=new FormData();for(const [a,b] of Object.entries(fields))f.append(a,b);
    return new Request("https://x/api",{method:"POST",headers:{"cf-connecting-ip":"1.1.1.1",...(k?{"x-device-token":k}:{})},body:f});};
  const pic=()=>new File([validPngBytes()],"p.png",{type:"image/png"});
  const P="phone="+encodeURIComponent(A);
  const doors={
    "download":k=>get(contacts,"action=list&"+P,k),"filtered file":k=>get(contacts,"action=list&state=Lagos&"+P,k),
    "search":k=>get(contacts,"action=directory&q=Ada&"+P,k),
    "downloaded":k=>post(contacts,env,{action:"mark-seen",phone:A,phones:[B]},{"x-device-token":k||""}),
    "forget downloaded":k=>post(contacts,env,{action:"reset-seen",phone:A},{"x-device-token":k||""}),
    "gender":k=>post(contacts,env,{action:"set-gender",phone:A,gender:"male"},{"x-device-token":k||""}),
    "profile":k=>get(task,P,k),"premium":k=>get(premium,P,k),"picture":k=>get(photo,P,k),
    "new picture":k=>photo({env,request:form({phone:A,photo:pic()},k)}),
    "task proof":k=>task({env,request:form({phone:A,kind:"group",proof:pic()},k)}),
    "receipt":k=>premium({env,request:form({action:"request",phone:A,proof:pic()},k)}),
    "ad":k=>sponsored({env,request:form({phone:A,business:"Shop",text:"Good things",picture:pic()},k)}),
    "ad paid":k=>post(sponsored,env,{action:"paid-claim",phone:A},{"x-device-token":k||""}),
    "pay":k=>post(psInit,env,{phone:A},{"x-device-token":k||""}),"pay ad":k=>post(psInit,env,{phone:A,purpose:"sponsored"},{"x-device-token":k||""})};
  const before=JSON.stringify(["contacts","premium","task_submissions","sponsored_ads"].map(t=>{try{return env.DB._db.prepare("SELECT * FROM "+t).all();}catch(e){return [];}}));
  for(const [name,open] of Object.entries(doors))for(const k of ["",other,"0".repeat(64),"x"]){
    const r=await open(k);assert.strictEqual(r.status,401,name+" with "+(k===other?"another login":k||"nothing"));
    const j=await r.json();assert.strictEqual(j.needLogin,true,name);assert.strictEqual(j.contacts,undefined);assert.strictEqual(j.profile,undefined);}
  assert.strictEqual(JSON.stringify(["contacts","premium","task_submissions","sponsored_ads"].map(t=>{try{return env.DB._db.prepare("SELECT * FROM "+t).all();}catch(e){return [];}})),before,"nothing changed");
  for(const name of ["download","search","profile","premium"])assert.strictEqual((await doors[name](mine)).status,200,name+" with the login");
  // What stays open for everybody: the count and the business cards.
  assert.strictEqual((await get(contacts,"action=count")).status,200);assert.strictEqual((await get(sponsored,"")).status,200);
  // Me, by key or by cookie; log out ends this phone only.
  assert.deepStrictEqual((await ask(env,{action:"me"},{cookie:"tbc-device-token="+mine})).phone,A,"an emptied phone store comes back by its cookie");
  const second=(await ask(env,{action:"login",phone:A,pin:TEST_PIN})).deviceToken;assert.notStrictEqual(second,mine);
  let r=await ask(env,{action:"logout",phone:A,deviceToken:mine});assert.match(r.cookie,/tbc-device-token=;.*Max-Age=0/);
  assert.strictEqual((await doors.profile(mine)).status,401);assert.strictEqual((await doors.profile(second)).status,200,"the other phone stays in");
  assert.strictEqual((await ask(env,{action:"logout",phone:A,deviceToken:other})).ok,true);
  assert.strictEqual((await ask(env,{action:"me",phone:B,deviceToken:other})).loggedIn,true,"nobody logs another out");
}
// ---- Admin: Verify needs an account; Reset PIN puts every phone out ----
{
  const env=newEnv();await ensureTables(env.DB);const H=await openAdmin(env);await post(admin,env,{action:"list"},H);
  run(env,"INSERT INTO contacts (name,phone,city,gender) VALUES ('Ada.TBC',?,'Lagos','female')",A);
  run(env,"INSERT INTO premium_before_login (phone,method) VALUES (?,'paystack')",A);
  run(env,"INSERT INTO premium_requests (phone) VALUES (?)",A);
  for(const action of ["activate","approve"])for(const extra of [{},{confirm:true},{paymentCollected:true}]){
    const r=await post(admin,env,{action,phone:A,...extra},H);assert.strictEqual(r.status,409);
    const j=await r.json();assert.strictEqual(j.noLogin,true);assert.match(j.error+(j.message||""),/account|log in|login/i);}
  assert.strictEqual(one(env,"SELECT COUNT(*) n FROM premium WHERE phone=?",A).n,0);
  assert.strictEqual(one(env,"SELECT status s FROM premium_requests").s,"pending","the receipt still waits");
  const members=async filter=>(await (await post(admin,env,{action:"members",filter},H)).json()).members;
  let m=(await members("before"))[0];assert.strictEqual(m.phone,A);assert.strictEqual(m.was_verified,1);assert.strictEqual(m.has_login,0);
  assert.deepStrictEqual(await members("login"),[]);
  assert.strictEqual((await post(admin,env,{action:"reset-pin",phone:A},H)).status,404,"nothing to reset yet");
  const key=await logIn(env,A,{name:"Ada O"});
  m=(await members("login"))[0];assert.strictEqual(m.has_login,1);assert.strictEqual(m.was_verified,1);assert.strictEqual(m.old_name,"Ada.TBC");
  assert.strictEqual((await post(admin,env,{action:"approve",phone:A},H)).status,200);
  assert.strictEqual((await ask(env,{action:"me",phone:A,deviceToken:key})).loggedIn,true);
  assert.strictEqual((await (await premium({env,request:new Request("https://x/api?phone="+encodeURIComponent(A),{headers:{"x-device-token":key}})})).json()).premium,true);
  // Verified stays: log out and in again on a new phone.
  await ask(env,{action:"logout",phone:A,deviceToken:key});
  const again=(await ask(env,{action:"login",phone:A,pin:TEST_PIN})).deviceToken;
  assert.strictEqual((await (await premium({env,request:new Request("https://x/api?phone="+encodeURIComponent(A),{headers:{"x-device-token":again}})})).json()).premium,true,"verified is for ever");
  for(let i=0;i<3;i++)await ask(env,{action:"login",phone:A,pin:"111"+i});
  assert.strictEqual((await members("premium")).find(x=>x.phone===A).pin_locked,1);
  assert.strictEqual((await post(admin,env,{action:"reset-pin",phone:A})).status,401,"only the owner");
  const pin=(await (await post(admin,env,{action:"reset-pin",phone:A},H)).json()).pin;
  assert.match(pin,/^\d{4}$/);assert.strictEqual(easyPin(pin,A),false);
  assert.strictEqual((await ask(env,{action:"me",phone:A,deviceToken:again})).loggedIn,false,"out on every phone");
  assert.strictEqual((await ask(env,{action:"login",phone:A,pin})).status,200,"the new PIN opens, the lock is gone");
  if(pin!==TEST_PIN)assert.strictEqual((await ask(env,{action:"login",phone:A,pin:TEST_PIN})).status,403,"the old PIN is dead");
  // Removed from the site: the account goes too, and the number is free again.
  await post(admin,env,{action:"remove-contacts",phones:[A]},H);
  assert.strictEqual(one(env,"SELECT COUNT(*) n FROM login_accounts").n+one(env,"SELECT COUNT(*) n FROM premium_before_login").n+one(env,"SELECT COUNT(*) n FROM device_tokens WHERE phone=?",A).n,0);
  assert.strictEqual((await ask(env,{action:"check",phone:A})).hasLogin,false);
}
// ---- saving a second number: no account, no key, the login stays ----
{
  const env=newEnv(),key=await logIn(env,A);
  const r=await post(contacts,env,{name:"Ada",phone:B,city:"Lagos",gender:"female"},{"x-device-token":key});
  assert.strictEqual(r.status,201);assert.strictEqual(r.headers.get("set-cookie"),null);assert.ok(!(await r.json()).deviceToken);
  assert.strictEqual((await ask(env,{action:"check",phone:B})).hasLogin,false);
  assert.strictEqual((await ask(env,{action:"me",phone:A,deviceToken:key})).loggedIn,true);
}
// ---- the pages ----
{
  const html=readPage("index.html"),panel=readPage("admin-panel.html");
  const blocks=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
  // Before anything is drawn: no login = the login screen. Never for the owner page or a preview.
  const first=blocks.find(b=>b.includes("need-login")&&b.includes("__tbcSetCookie=function"));
  const start=(store,cookie="",win={})=>{const cl=new Set();new Function("document","localStorage","window","location",first)(
    {cookie,documentElement:{classList:{add:c=>cl.add(c)}}},makeStorage(store),win,{search:""});return cl.has("need-login");};
  assert.strictEqual(start({}),true);assert.strictEqual(start({"bitplug-my-phone":A}),true,"a number of before is no login: everybody logs in again");
  assert.strictEqual(start({"tbc-login":A}),false);assert.strictEqual(start({},"tbc-login="+encodeURIComponent(A)),false);
  assert.strictEqual(start({},"",{__tbcOwner:true}),false);assert.strictEqual(start({},"",{__tbcPreviewUnverified:true}),false);
  assert.ok(html.indexOf('id="login"')<html.indexOf('class="hero"')&&html.indexOf('id="tbc-splash"')<html.indexOf('id="login"'));
  // The install question still comes first, above the login.
  const z=sel=>+(html.match(new RegExp(sel+"[^{]*\\{[^}]*z-index:(\\d+)"))||[])[1];
  assert.ok(z("\\.install-backdrop")>z("html\\.need-login #login"),"install sheet above the login");
  // The login script, run for real.
  const script=blocks.find(b=>b.includes("(function login(){"));
  const world=(answers,win={},saved={})=>{
    const doc=makeDocument(html),storage=makeStorage(saved),sent=[],went=[],classes=new Set(["need-login"]);
    const root={classList:{add:c=>classes.add(c),contains:c=>classes.has(c)}},session=makeStorage();
    doc.getElementById("login-state").add=()=>{};
    for(const id of ["login-pin","login-new","login-again"])Object.defineProperty(doc.getElementById(id),"parentNode",{value:{querySelectorAll:()=>[]}});
    const d={getElementById:i=>doc.getElementById(i),documentElement:root,cookie:""};
    const window={...win,__tbcSetCookie(){},__tbcFetch:async(u,o)=>{const b=JSON.parse(o.body);sent.push(b);const [status,j]=answers(b);return new Response(JSON.stringify(j),{status});}};
    new Function("document","window","localStorage","sessionStorage","location","Option","Event",script)(d,window,storage,session,{search:"?next=profile&complete=1",replace:u=>went.push(u),reload:()=>went.push("reload")},class{},Event);
    const type=async(id,v)=>{const el=doc.getElementById(id);el.value=v;await el.dispatch("input");await flush();};
    const send=async id=>{await doc.getElementById(id).dispatch("submit",{preventDefault(){}});await flush();};
    return {doc,storage,sent,went,type,send,shown:id=>!doc.getElementById(id).hidden,bad:()=>doc.getElementById("login-bad").textContent};
  };
  let w=world(b=>b.action==="me"?[200,{ok:true,loggedIn:false}]:b.action==="check"?[200,{ok:true,hasLogin:true}]:
    b.pin==="7391"?[200,{ok:true,loggedIn:true,phone:A,deviceToken:"k",me:{name:"Ada",city:"Lagos",gender:"female"}}]:[403,{error:"wrong pin",message:"Wrong PIN. 2 trials left."}]);
  await flush();
  await w.type("login-phone","123");await w.send("login-number");assert.match(w.bad(),/Check your number/);
  assert.ok(!w.sent.some(b=>b.action==="check"),"a wrong number is not sent");
  await w.type("login-phone","0803 123 4567");await w.send("login-number");
  assert.ok(w.shown("login-enter")&&!w.shown("login-number")&&w.shown("login-forgot"));
  for(const part of ["1","11","111"])await w.type("login-pin",part);
  await w.send("login-enter");
  assert.ok(!w.sent.some(b=>b.action==="login"),"LOCKED: an unfinished PIN is never sent");
  assert.strictEqual((script.match(/action:"login"/g)||[]).length,1);
  w.doc.getElementById("login-pin").value="1111";await w.send("login-enter");assert.match(w.bad(),/2 trials left/);
  w.doc.getElementById("login-pin").value="7391";await w.send("login-enter");
  assert.deepStrictEqual(w.went,["/profile?complete=1"],"back to where the person wanted to go");
  assert.strictEqual(w.storage.getItem("tbc-login"),A);assert.strictEqual(w.storage.getItem("tbc-device-token-"+A),"k");
  assert.deepStrictEqual(JSON.parse(w.storage.getItem("tbc-me")),{phone:A,name:"Ada",city:"Lagos",gender:"female"});
  // New number: the account form; two different PINs are not sent.
  w=world(b=>b.action==="check"?[200,{ok:true,hasLogin:false}]:b.action==="create"?[200,{ok:true,created:true,phone:A,deviceToken:"k",me:{}}]:[200,{ok:true,loggedIn:false}]);
  await flush();await w.type("login-phone","08031234567");await w.send("login-number");assert.ok(w.shown("login-create"));
  const set=(id,v)=>{w.doc.getElementById(id).value=v;};
  for(const [id,v,words] of [["login-name","Ada",/state/],["login-state","Lagos",/Female or Male/],["login-gender","female",/4 numbers/],["login-new","7391",/not the same/]]){
    set(id,v);await w.send("login-create");assert.match(w.bad(),words);}
  assert.ok(!w.sent.some(b=>b.action==="create"));
  set("login-again","7391");await w.send("login-create");
  assert.deepStrictEqual(w.sent.find(b=>b.action==="create"),{action:"create",phone:A,pin:"7391",name:"Ada",city:"Lagos",gender:"female"});
  // Log in and Sign up apart (owner 2026-12-28). Members see it only after the owner says go (__tbcNext).
  const on={__tbcNext:true},server=has=>b=>b.action==="check"?[200,{ok:true,hasLogin:has}]:[200,{ok:true,loggedIn:false}];
  const side=w=>w.doc.getElementById("login-title").textContent,note=w=>w.shown("login-note")?w.doc.getElementById("login-note").textContent:"";
  assert.strictEqual(side(world(server(true))),"Log in or join","not live yet: the old page");
  assert.strictEqual(side(world(server(true),on)),"Sign up","a phone nobody logged in on");
  assert.strictEqual(side(world(server(true),on,{"bitplug-my-phone":A})),"Log in");assert.strictEqual(side(world(server(true),on,{"tbc-had-login":"1"})),"Log in","logged out before");
  for(const [tab,has,page,words] of [["login-tab-up",true,"login-enter",/has an account already/],["login-tab-up",false,"login-create",/^$/],["login-tab-in",true,"login-enter",/^$/],["login-tab-in",false,"login-create",/no account yet/]]){
    w=world(server(has),on);await flush();await w.doc.getElementById(tab).dispatch("click");assert.strictEqual(side(w),tab==="login-tab-up"?"Sign up":"Log in");
    await w.type("login-phone","08031234567");await w.send("login-number");assert.ok(w.shown(page),tab+has);assert.match(note(w),words);assert.ok(!w.shown("login-tabs"));}
  // The owner's look from the Admin sends nothing.
  w=world(()=>{throw new Error("sent");},{...on,__tbcPreviewUnverified:true});await flush();await w.type("login-phone","08031234567");await w.send("login-number");assert.ok(w.shown("login-create"));assert.deepStrictEqual(w.sent,[]);
  // The words of the server's "log in" close the page, for every request; a broken connection never does.
  const fetcher=blocks.find(b=>b.includes("window.__tbcFetch="));
  for(const [status,j,want] of [[401,{needLogin:true},1],[401,{error:"wrong"},0],[500,{needLogin:true},0],[200,{ok:true},0]]){
    let n=0;const win={__tbcNeedLogin:()=>{n++;}};
    new Function("window","fetch","setTimeout","clearTimeout","AbortController","FormData","document","navigator",fetcher)(win,async()=>new Response(JSON.stringify(j),{status}),setTimeout,clearTimeout,AbortController,FormData,{},{});
    const r=await win.__tbcFetch("/x");await r.json();await flush();assert.strictEqual(n,want,status+JSON.stringify(j));}
  // A second number: name, state and gender stand there already.
  assert.match(html,/id="add-another"[^>]*>Add another number/);assert.match(html,/id="my-contact" hidden/);
  assert.match(panel,/Reset PIN/);assert.match(panel,/Was verified before/);assert.match(panel,/No login yet/);
}
// A paid answer never carries a key.
{
  const env=newEnv();const r=await post(verify,env,{reference:"nope"});
  const j=await r.json();assert.ok(!j.deviceToken&&!j.code&&!j.proofCode);
  assert.strictEqual((await post(subscribe,env,{endpoint:"x"})).status,400);
}
console.log("login.test.mjs all pass");
