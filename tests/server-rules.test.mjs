// Server rules of 27 December 2026 (second part): one message per phone,
// waiting while hidden or paused, money lines, limits, Admin lists, codes.
import assert from "node:assert/strict";
import {mockDB,makePush,ownerPhone,readPage,validJpegBytes,logIn,postedTask} from "./helpers.test.mjs";
import {onRequest as admin,ensureProofCode} from "../functions/api/admin.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as subscribe} from "../functions/api/subscribe.js";
import {onRequest as task} from "../functions/api/task.js";
import {onRequest as premium} from "../functions/api/premium.js";
import {onRequest as sendPush,pushHostOk,buildPayload} from "../functions/api/send-push.js";
import {notifyBroadcast,notifyPhone,retryFailedEvents,cleanNotifyRecords,canAnnounce} from "../functions/api/notify.js";
import {notifyTick} from "../functions/api/notify-cron.js";
import {ensureTables} from "../functions/api/contacts.js";
import {ensureSponsoredTables,sponsoredSettings,invalidateSponsoredSettings} from "../functions/api/sponsored.js";
import {saveSettings,getSettings,invalidateSettings} from "../functions/api/settings.js";
import {recordRevenue,paymentFrom} from "../functions/api/revenue.js";
import {issueDeviceToken} from "../functions/api/device-token.js";
import {activatePremiumAndNotify} from "../functions/api/verified.js";
import {recordFail} from "../functions/api/security.js";
import {ensureSubs} from "../functions/api/subscribe.js";

const push=await makePush();
const PIN="246810",ip=(a="1.1.1.1")=>({"content-type":"application/json","cf-connecting-ip":a});
const post=(fn,env,body,h={})=>fn({request:new Request("https://x/api",{method:"POST",headers:{...ip(),...h},body:JSON.stringify(body)}),env});
const login=async(env,h={},dev="own-dev",code=PIN)=>(await post(admin,env,{action:"login",code,deviceId:dev},h));
const open=async env=>({"x-admin-token":(await (await login(env)).json()).token});
const newEnv=()=>({DB:mockDB(),ADMIN_KEY:PIN,SEND_SECRET:"made-up-secret",...push.envFields});

// ---- one phone fails: only that phone gets it again; no phones = done ----
{
  const env=newEnv();await ensureTables(env.DB);await ensureSubs(env.DB);await ensureSponsoredTables(env.DB);
  const names=["a","b","c"];
  for(const [i,n] of names.entries())await push.seedSub(env,"https://push.example/"+n,await push.receiver(),"+23480312345"+(10+i));
  let bad=true;
  const stub=push.stubFetch(call=>new Response("",{status:bad&&call.url.endsWith("/b")?500:201}));
  try{
    let r=await notifyBroadcast(env,{key:"m1",audience:"all",body:"hi"});
    assert.strictEqual(r.sent,2);assert.strictEqual(stub.calls.length,3);
    bad=false;stub.calls.length=0;
    env.DB._db.prepare("UPDATE notify_events SET next_retry_at=NULL").run();
    await retryFailedEvents(env);
    assert.deepStrictEqual(stub.calls.map(c=>c.url),["https://push.example/b"],"only the phone that missed it");
    const row=env.DB._db.prepare("SELECT sent,status FROM notify_events WHERE event_key='m1'").get();
    assert.deepStrictEqual({...row},{sent:3,status:"done"},"all three counted, finished");
    // No phone at all: finished, nothing is tried again and again.
    await notifyPhone(env,{key:"m2",phone:"+2348099990001",body:"x"});
    assert.strictEqual(env.DB._db.prepare("SELECT status FROM notify_events WHERE event_key='m2'").get().status,"done");
  }finally{stub.restore();}
}
// ---- the server's own limit per run: the rest goes out next, at once ----
{
  const env=newEnv();await ensureTables(env.DB);await ensureSubs(env.DB);await ensureSponsoredTables(env.DB);
  for(let i=0;i<60;i++)await push.seedSub(env,"https://push.example/p"+i,await push.receiver(),null);
  let room=45;const got=[];
  const stub=push.stubFetch(call=>{if(room--<=0)throw new Error("Too many subrequests.");got.push(call.url);return new Response("",{status:201});});
  try{
    const r=await notifyBroadcast(env,{key:"big",audience:"all",body:"hi"});
    assert.strictEqual(r.more,true,"says that there is more");
    room=45;await retryFailedEvents(env);
    assert.strictEqual(new Set(got).size,60,"everybody got it");assert.strictEqual(got.length,60,"nobody twice");
    assert.strictEqual(env.DB._db.prepare("SELECT status FROM notify_events WHERE event_key='big'").get().status,"done");
  }finally{stub.restore();}
}
// ---- hidden section or paused site: no public words, the advertiser is told ----
{
  const env=newEnv();await ensureTables(env.DB);await ensureSubs(env.DB);await ensureSponsoredTables(env.DB);
  env.DB._db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES ('Ada.TBC','+2348031234567','Lagos','female')").run();
  env.DB._db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348031234567','paystack')").run();
  await push.seedSub(env,"https://push.example/ada",await push.receiver(),"+2348031234567");
  await push.seedSub(env,"https://push.example/other",await push.receiver(),null);
  const H=await open(env);
  await post(admin,env,{action:"sponsored-section",show:false},H);
  assert.strictEqual((await canAnnounce(env)).sponsored,false);
  env.DB._db.prepare("INSERT INTO sponsored_ads (id,phone,business,ad_text,status,paid,payment_method) VALUES (7,'+2348031234567','Ada Shop','good things','pending',1,'paystack')").run();
  const stub=push.stubFetch();
  try{
    const r=await post(admin,env,{action:"sponsored-approve",id:7},H);assert.strictEqual(r.status,200);
    assert.deepStrictEqual(stub.calls.map(c=>c.url),["https://push.example/ada"],"only the advertiser hears it");
    await post(admin,env,{action:"sponsored-section",show:true},H);
    assert.strictEqual((await canAnnounce(env)).sponsored,true);
    await saveSettings(env.DB,{maintenance:true});
    assert.deepStrictEqual(await canAnnounce(env),{site:false,sponsored:false});
  }finally{stub.restore();}
}
// ---- old records go, new ones stay; word for word kinds ----
{
  const env=newEnv();await notifyBroadcast(env,{key:"x",audience:"all",body:"x"});
  const ins=env.DB._db.prepare("INSERT INTO notify_events (event_key,audience,status,created_at) VALUES (?,'all','done',datetime('now',?))");
  ins.run("tick:1","-8 days");ins.run("tick:2","-1 days");ins.run("old","-91 days");ins.run("young","-80 days");
  await cleanNotifyRecords(env);
  assert.deepStrictEqual(env.DB._db.prepare("SELECT event_key FROM notify_events WHERE event_key<>'x' ORDER BY 1").all().map(r=>r.event_key),["tick:2","young"]);
}
// ---- drop days changed: no drop is told that never was ----
{
  const env=newEnv();await ensureTables(env.DB);await ensureSponsoredTables(env.DB);
  const now=new Date("2027-02-09T10:00:00Z"); // Tuesday; Monday 20:00 is in the last 24 hours
  await saveSettings(env.DB,{downloadsOpen:true});
  env.DB._db.prepare("INSERT INTO site_settings (key,value) VALUES ('dropChangedAt',?)").run(JSON.stringify("2027-02-09T09:00:00.000Z"));invalidateSettings(env.DB);
  let r=await notifyTick(env,now);
  assert.ok(!r.fired.some(f=>f.event==="drop-live"),"changed after it: silent");
  env.DB._db.prepare("UPDATE site_settings SET value=? WHERE key='dropChangedAt'").run(JSON.stringify("2027-02-01T09:00:00.000Z"));invalidateSettings(env.DB);
  r=await notifyTick(env,now);
  assert.ok(r.fired.some(f=>f.event==="drop-live"),"a real drop is told");
  await assert.rejects(saveSettings(env.DB,{premiumPriceNgn:99.6}));
  await assert.rejects(saveSettings(env.DB,{premiumPriceNgn:1000.5}));
  await assert.rejects(saveSettings(env.DB,{dropDay:"1"}),/Unknown setting/);
}
// ---- a long text is cut at a word ----
{
  const b=JSON.parse(buildPayload({title:"",body:"word ".repeat(400),url:"/"})).body;
  assert.match(b,/word…$/);
}
// ---- push addresses: known hosts, old address only with its keys ----
{
  for(const h of ["fcm.googleapis.com","web.push.apple.com","updates.push.services.mozilla.com","db5p.notify.windows.com"])assert.ok(pushHostOk(h),h);
  for(const h of ["evil.example","notify.windows.com.evil.example","fcm.googleapis.com.evil.example"])assert.ok(!pushHostOk(h),h);
  const env=newEnv();const rec=await push.receiver(),neu=await push.receiver();
  const key=await issueDeviceToken(env.DB,"+2348031234567");
  const E="https://fcm.googleapis.com/fcm/send/";
  let r=await post(subscribe,env,{endpoint:E+"old",keys:{p256dh:rec.p256dh,auth:rec.authB64},phone:"08031234567"},{"x-device-token":key});
  assert.strictEqual((await r.json()).tagged,true);
  r=await post(subscribe,env,{endpoint:E+"thief",keys:{p256dh:neu.p256dh,auth:neu.authB64},oldEndpoint:E+"old"});
  assert.strictEqual((await r.json()).tagged,false,"the address alone moves nothing");
  assert.ok(env.DB._db.prepare("SELECT 1 FROM push_subscriptions WHERE endpoint=?").get(E+"old"));
  r=await post(subscribe,env,{endpoint:E+"new",keys:{p256dh:neu.p256dh,auth:neu.authB64},oldEndpoint:E+"old",oldKeys:{p256dh:rec.p256dh,auth:rec.authB64}});
  assert.strictEqual((await r.json()).tagged,true,"with its keys it moves");
  assert.ok(!env.DB._db.prepare("SELECT 1 FROM push_subscriptions WHERE endpoint=?").get(E+"old"));
}
// ---- the push key is the same in every file ----
{
  const found=["index.html","profile.html","admin-panel.html","sw.js"]
    .map(f=>[...readPage(f).matchAll(/["'](B[A-Za-z0-9_-]{86})["']/g)].map(m=>m[1]));
  const all=new Set(found.flat());
  assert.ok(found.every(x=>x.length>=1),"each page has it");
  assert.strictEqual(all.size,1,"one and the same key");
}
// ---- money: every approved receipt, never what is given free (owner 2026-12-29) ----
{
  const env=newEnv();await ensureTables(env.DB);const db=env.DB._db,H=await open(env),P=n=>"+23480312345"+n;
  const money=async()=>{const v=(await (await post(admin,env,{action:"analytics",fresh:true},H)).json()).analytics;return [v.revenue.lifetime.premiumSales,v.revenue.lifetime.totalNgn,v.daily.reduce((a,d)=>a+d.revenueNgn,0),v.monthly.reduce((a,d)=>a+d.revenueNgn,0)];};
  for(const n of [61,62,63,64,65,66,67])await logIn(env,P(n));
  assert.deepStrictEqual(await money(),[0,0,0,0]);
  const day=db.prepare("SELECT datetime('now','-1 day') t").get().t,old=(n,m)=>db.prepare("INSERT INTO premium (phone,method,activated_at) VALUES (?,?,?)").run(P(n),m,day);
  // As it was: five receipts approved, three of them with the tick; one by hand, one by task.
  for(const n of [61,62,63,64,65])old(n,"owner-approved");old(66,"owner-admin");old(67,"task-earned");
  for(const n of [61,62,63])db.prepare("INSERT INTO revenue_events (ref,kind,method,phone,amount_ngn,created_at) VALUES (?,'premium','owner-approved',?,1000,?)").run("premium-activation:"+P(n)+":x",P(n),day);
  assert.deepStrictEqual(await money(),[5,5000,5000,5000],"all five");assert.deepStrictEqual(await money(),[5,5000,5000,5000],"looking again adds nothing");
  assert.strictEqual(db.prepare("SELECT created_at t FROM revenue_events WHERE phone=?").get(P(65)).t,day,"on the day it was approved");
  let r=await (await post(admin,env,{action:"approve",phone:P(64)},H)).json();assert.strictEqual(r.revenueRecorded,false,"approved again: not twice");
  await post(admin,env,{action:"activate",phone:P(66),paymentCollected:true,amountNgn:1000},H);
  await recordRevenue(env.DB,{ref:"premium-activation:tick",kind:"premium",method:"owner-admin",phone:P(66),amountNgn:1000});
  assert.deepStrictEqual(await money(),[5,5000,5000,5000],"given by hand or for a task is free");
  // Somebody new: counts at once.
  await logIn(env,P(68));r=await (await post(admin,env,{action:"approve",phone:P(68)},H)).json();assert.deepStrictEqual([r.revenueRecorded,r.amountNgn],[true,1000]);
  assert.deepStrictEqual(await money(),[6,6000,6000,6000]);
}
// ---- money: paid later by Paystack, refunds, amounts ----
{
  const env=newEnv();await ensureTables(env.DB);
  await logIn(env,"+2348031234567");
  const H=await open(env);
  let r=await post(admin,env,{action:"activate",phone:"08031234567"},H);assert.strictEqual((await r.json()).name,"Ada.TBC");
  env.DB._db.prepare("UPDATE premium SET activated_at=datetime('now','-9 days')").run();
  await recordRevenue(env.DB,{ref:"paystack:R1",kind:"premium",method:"paystack",phone:"+2348031234567",amountNgn:1000});
  r=await post(admin,env,{action:"approve",phone:"08031234567"},H);
  assert.strictEqual((await r.json()).revenueRecorded,false,"the same money, not twice");
  await recordRevenue(env.DB,{ref:"paystack-refund:R1",kind:"premium-refund",method:"paystack-refund",phone:"+2348031234567",amountNgn:-1000});
  await recordRevenue(env.DB,{ref:"paystack:A1",kind:"sponsored",method:"paystack",phone:"+2348031234567",amountNgn:2000});
  await recordRevenue(env.DB,{ref:"paystack-refund:A1",kind:"sponsored-refund",method:"paystack-refund",phone:"+2348031234567",amountNgn:-2000});
  const a=(await (await post(admin,env,{action:"analytics",fresh:true},H)).json()).analytics;
  assert.deepStrictEqual(a.paystack,{payments:2,totalNgn:0});
  assert.deepStrictEqual(a.adByMethod.map(x=>({...x})),[{method:"paystack",n:1,total:0}]);
  const pay=v=>paymentFrom({paymentCollected:true,amountNgn:v},1000);
  assert.strictEqual(pay("₦1,000").amountNgn,1000);assert.strictEqual(pay("1000").amountNgn,1000);
  assert.ok(pay("1,00").error);assert.ok(pay("10,00").error);
  // Nobody is verified without an account, saved or not, and there is no way round it.
  r=await post(admin,env,{action:"activate",phone:"08035550001"},H);
  assert.strictEqual(r.status,409);assert.strictEqual((await r.json()).noLogin,true);
  assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM premium WHERE phone='+2348035550001'").get().n,0);
  r=await post(admin,env,{action:"activate",phone:"08035550001",confirm:true},H);assert.strictEqual(r.status,409);
  await logIn(env,"+2348035550001");
  r=await post(admin,env,{action:"activate",phone:"08035550001"},H);assert.strictEqual(r.status,200);
  // The owner corrects a name, state and gender.
  r=await post(admin,env,{action:"edit-contact",phone:"08031234567",name:"Ada Obi ⭐️",city:"Oyo",gender:"female"},H);
  assert.deepStrictEqual((await r.json()).contact,{name:"Ada Obi.TBC",phone:"+2348031234567",city:"Oyo",gender:"female"});
  for(const b of [{city:"Paris"},{gender:"x"},{name:" "}])assert.strictEqual((await post(admin,env,{action:"edit-contact",phone:"08031234567",...b},H)).status,400);
  assert.strictEqual((await post(admin,env,{action:"edit-contact",phone:"08039990001",name:"No"},H)).status,404);
  assert.strictEqual((await post(admin,env,{action:"edit-contact",phone:"08031234567",name:"Thief"})).status,401);
}
// ---- one code for one member, also when two actions meet ----
{
  const env=newEnv();
  const [a,b]=await Promise.all([ensureProofCode(env.DB,"+2348031234567"),ensureProofCode(env.DB,"+2348031234567")]);
  assert.strictEqual(a,b);
  assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM premium_codes WHERE revoked=0").get().n,1);
}
// ---- lists: 201 waiting, all can be reached ----
{
  const env=newEnv();await ensureTables(env.DB);const H=await open(env);
  await post(admin,env,{action:"list"},H);
  const ins=env.DB._db.prepare("INSERT INTO premium_requests (phone,status) VALUES (?,'pending')");
  for(let i=0;i<201;i++)ins.run("+2348031"+String(200000+i));
  const one=await (await post(admin,env,{action:"list"},H)).json();
  assert.strictEqual(one.totals.pending,201);assert.strictEqual(one.pending.length,200);assert.strictEqual(one.truncated.pending,true);
  const two=await (await post(admin,env,{action:"list",part:"pending",offset:200},H)).json();
  assert.strictEqual(two.pending.length,1);assert.strictEqual(two.truncated.pending,false);
  assert.ok(!one.pending.some(x=>x.id===two.pending[0].id));
  assert.strictEqual((await post(admin,env,{action:"list",part:"x"},H)).status,400);
}
// ---- big bodies that hide their size ----
{
  const env=newEnv();
  const stream=(mb,type)=>new Request("https://x/api",{method:"POST",duplex:"half",headers:{"cf-connecting-ip":"9.9.9.9","content-type":type},
    body:new ReadableStream({start(c){this.n=mb*4;},pull(c){if(this.n--<=0)c.close();else c.enqueue(new Uint8Array(262144).fill(65));}})});
  assert.strictEqual((await admin({request:stream(3,"application/json"),env})).status,413);
  assert.strictEqual((await task({request:stream(20,"multipart/form-data; boundary=q"),env})).status,413);
  assert.strictEqual((await premium({request:stream(9,"multipart/form-data; boundary=q"),env})).status,413);
}
// ---- locks: end stays, one alert, the owner's phone keeps its trials, log out ----
{
  const env=newEnv();await ensureTables(env.DB);await ensureSubs(env.DB);
  const ownerKey=(await (await login(env)).json()).deviceToken;assert.match(ownerKey,/^[0-9a-f]{64}$/);
  const wrong=(dev,a)=>login(env,ip(a),dev,"000000");
  for(let i=0;i<3;i++)await wrong("bad-dev","2.2.2.2");
  const until=()=>env.DB._db.prepare("SELECT MAX(locked_until) u FROM security_attempts WHERE kind='admin' AND fails>=3").get().u;
  env.DB._db.prepare("UPDATE security_attempts SET locked_until=datetime('now','+5 hours') WHERE locked_until IS NOT NULL").run();
  const u=until();await wrong("bad-dev","2.2.2.2");
  assert.strictEqual(until(),u,"a new wrong try does not move the end");
  for(let i=0;i<24;i++)await wrong("dev"+i,"3.3.3."+(i%5));
  let r=await login(env,ip("8.8.8.8"),"stranger");assert.strictEqual(r.status,429,"closed for strangers, also with the right PIN");
  r=await login(env,{...ip("3.3.3.1"),"x-device-token":ownerKey},"own-dev");assert.strictEqual(r.status,200,"the owner's phone gets in");
  const tok={"x-admin-token":(await r.json()).token};
  assert.strictEqual((await post(admin,env,{action:"settings-get"},tok)).status,200);
  r=await post(admin,env,{action:"logout",deviceToken:ownerKey},tok);assert.strictEqual(r.status,200);
  assert.strictEqual((await post(admin,env,{action:"settings-get"},tok)).status,401,"the session is over on the server");
  r=await login(env,{...ip("3.3.3.1"),"x-device-token":ownerKey},"own-dev");assert.strictEqual(r.status,429,"after log out it is no owner phone");
}
{
  // Changing phones on one connection: the owner is told once.
  const env=newEnv();await ensureTables(env.DB);await ensureSubs(env.DB);
  const from=new Request("https://x",{headers:ip("4.4.4.4")});
  for(let i=0;i<40;i++)await recordFail(env,from,"activation","rot"+i);
  const n=env.DB._db.prepare("SELECT COUNT(*) n FROM security_events WHERE detail LIKE 'alert email:%'").get().n;
  assert.strictEqual(n,1,"one alert, not none and not many: "+n);
}
// ---- removed while uploading: no private picture stays ----
{
  const kept=new Map();let key;
  const env={...newEnv(),PROOFS:{put:async(k,v)=>{kept.set(k,v);
      env.DB._db.prepare("UPDATE task_submissions SET status='removed'").run();},
    delete:async k=>{kept.delete(k);},get:async k=>kept.get(k)||null}};
  key=await logIn(env,"+2348031234567");
  await post(task,env,{action:"start",phone:"08031234567",deviceToken:key});postedTask(env);
  const f=new FormData();f.set("phone","08031234567");f.set("kind","group");f.set("deviceToken",key);
  const pic=new Uint8Array(9000);const j=validJpegBytes();pic.set(j.slice(0,-2),0);pic.fill(0x33,j.length-2,8998);pic[8998]=0xff;pic[8999]=0xd9;
  f.append("proof",new Blob([pic],{type:"image/jpeg"}),"a.jpg");
  const r=await task({request:new Request("https://x/api/task",{method:"POST",headers:{"cf-connecting-ip":"5.5.5.5"},body:f}),env});
  assert.strictEqual(r.status,500);assert.strictEqual(kept.size,0,"the picture is gone");
  assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM task_submissions").get().n,0);
}
// ---- send secret: wrong ones stop, the right one passes ----
{
  const env=newEnv();let last;
  for(let i=0;i<11;i++)last=await post(sendPush,env,{dry:true},{"x-send-secret":"no"+i});
  assert.strictEqual(last.status,429);
  assert.strictEqual((await post(sendPush,env,{dry:true},{"x-send-secret":env.SEND_SECRET})).status,200);
}
// ---- broadcast answer in Admin ----
{
  const env=newEnv();delete env.VAPID_PRIVATE_KEY;await ensureTables(env.DB);const H=await open(env);
  const r=await post(admin,env,{action:"broadcast-push",text:"hi"},H);
  assert.strictEqual(r.status,503);assert.match((await r.json()).error,/not set up/);
}
console.log("server-rules tests pass");
