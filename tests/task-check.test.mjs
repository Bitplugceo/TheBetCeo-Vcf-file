// The 24-hour check of the free task (owner 2026-12-29): Premium by task is
// forever only after a NEW screenshot of the same post, 24 hours later.
import assert from "node:assert/strict";
import {mockDB,logIn,postedTask,makePush,readPage} from "./helpers.test.mjs";
import {onRequest as task} from "../functions/api/task.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {activatePremiumAndNotify} from "../functions/api/verified.js";
import {notifyTick} from "../functions/api/notify-cron.js";
import {sweepChecks,AGAIN_FROM} from "../functions/api/task-check.js";
import {saveSettings} from "../functions/api/settings.js";
const push=await makePush(),stub=push.stubFetch(()=>new Response("",{status:201}));
const png=seed=>{const b=new Uint8Array(1000);b.set([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13],0);b.set([..."IHDR"].map(c=>c.charCodeAt(0)),12);for(let i=16;i<1000;i++)b[i]=(i*31+seed)%251;return b;};
let n=0;
async function world(){
  const env={DB:mockDB(),ADMIN_CODE:"73519248",...push.envFields},db=env.DB._db,w={env,db};
  const A=(body,t)=>admin({request:new Request("https://x/api/admin",{method:"POST",headers:{"content-type":"application/json",...(t?{"x-admin-token":t}:{})},body:JSON.stringify(body)}),env});
  const token=(await (await A({action:"login",code:"73519248"})).json()).token;w.A=body=>A(body,token);w.J=async body=>(await w.A(body)).json();
  w.member=async(phone="+2348031234567")=>{const key=await logIn(env,phone,{name:"Ada"}),m={phone,key};
    m.send=(seeds,kind="again",k=key)=>{const fd=new FormData();fd.append("phone",phone);fd.append("kind",kind);for(const s of [].concat(seeds))fd.append("proof",new File([png(s)],s+".png",{type:"image/png"}));
      return task({request:new Request("https://x/api/task",{method:"POST",headers:{"cf-connecting-ip":"2.2.3."+(n++%250),"x-device-token":k},body:fd}),env});};
    m.look=async()=>(await task({request:new Request("https://x/api/task?phone="+encodeURIComponent(phone),{headers:{"x-device-token":key}}),env})).json();
    m.age=h=>db.prepare("UPDATE task_checks SET approved_at=datetime(approved_at,?),opened_at=datetime(opened_at,?) WHERE phone=?").run(`-${h} hours`,`-${h} hours`,phone);
    m.approved=async(seeds=[1,2])=>{postedTask(env,phone);db.prepare("UPDATE task_starts SET started_at=datetime('now','-11 minutes')").run();
      assert.strictEqual((await m.send(seeds,"group")).status,201);
      const id=(await w.J({action:"list"})).taskQueue.find(t=>t.phone===phone).id;db.prepare("UPDATE task_submissions SET started_at=? WHERE id=?").run(AGAIN_FROM,id);
      const r=await w.J({action:"task-approve",id});assert.ok(r.premium&&r.check,"approved with a check");return m.first=id;};
    m.queue=async()=>(await w.J({action:"list"})).taskQueue.find(t=>t.phone===phone);
    await m.look();return m;};
  w.premium=p=>!!db.prepare("SELECT 1 FROM premium WHERE phone=?").get(p);
  w.pictures=()=>db.prepare("SELECT COUNT(DISTINCT sub_id) n FROM task_chunks").get().n;
  return w;
}
const words=async r=>(await r.json()).message;

// ---- 1: approved: Premium at once, the first screenshots stay, the upload opens after 24 hours ----
{
  const w=await world(),m=await w.member();
  assert.strictEqual((await m.look()).check,null);
  assert.strictEqual((await m.send(5)).status,409,"no check without Premium by task");
  await m.approved();assert.ok(w.premium(m.phone));assert.strictEqual(w.pictures(),1);
  let j=await m.look();assert.strictEqual(j.check.state,"wait");assert.ok(j.check.opensIn>86390&&j.check.opensIn<=86400);assert.match(j.message,/Leave your post/);
  let r=await m.send(5);assert.strictEqual(r.status,409);assert.match(await words(r),/opens 24 hours after/);
  assert.deepStrictEqual(await sweepChecks(w.env),[],"nothing to do on the first day");
  assert.strictEqual((await w.J({action:"list"})).taskChecks.length,1);
  m.age(24);j=await m.look();assert.strictEqual(j.check.state,"open");assert.ok(j.check.closesIn>86390);
  // the same pictures prove nothing, and nobody sends for another person
  r=await m.send([7,2]);assert.strictEqual(r.status,400);assert.match(await words(r),/same screenshot/);
  assert.strictEqual((await m.send(7,"again","f".repeat(64))).status,401);
  assert.deepStrictEqual((await sweepChecks(w.env)).map(f=>f.event),["task-again-open"]);assert.deepStrictEqual(await sweepChecks(w.env),[],"told one time");
  assert.strictEqual((await m.send([7,8])).status,201);
  j=await m.look();assert.deepStrictEqual(j.check,{state:"sent"});assert.ok(j.premium);
  assert.strictEqual((await m.send(9)).status,409,"one is enough");
  // the owner is slow: nobody loses Premium for that
  m.age(500);assert.deepStrictEqual(await sweepChecks(w.env),[]);assert.ok(w.premium(m.phone));
  // both are there to compare
  const q=await m.queue();assert.strictEqual(q.kind,"again");assert.strictEqual(q.first_id,m.first);assert.strictEqual(q.first_count,2);
  for(const [id,seed] of [[q.first_id,1],[q.id,7]]){const x=await w.A({action:"task-proof",id,index:0});assert.strictEqual(x.status,200);assert.deepStrictEqual(new Uint8Array(await x.arrayBuffer()),png(seed));}
  j=await w.J({action:"task-approve",id:q.id});assert.ok(j.ok&&j.premium&&!j.paused);
  assert.strictEqual((await w.A({action:"task-approve",id:q.id})).status,409,"decided one time");
  assert.strictEqual(w.pictures(),0,"all screenshots are gone now");assert.strictEqual((await m.look()).check,null);assert.match((await m.look()).message,/forever/);
  m.age(500);assert.deepStrictEqual(await sweepChecks(w.env),[]);assert.ok(w.premium(m.phone),"forever");
}
// ---- 2: not sent: warned 6 hours before, then paused; the task brings it back ----
{
  const w=await world(),m=await w.member(),other=await w.member("+2348039876543");await m.approved();
  await activatePremiumAndNotify(w.env,other.phone,"owner-approved");
  const code=()=>w.db.prepare("SELECT COALESCE(revoked,0) r FROM premium_codes WHERE used_by=? ORDER BY rowid LIMIT 1").get(m.phone).r;assert.strictEqual(code(),0);
  // the site did not run for days: the 24 hours count from the moment it opened
  m.age(200);await sweepChecks(w.env);assert.ok(w.premium(m.phone));assert.ok((await m.look()).check.closesIn>86390);
  m.age(17);assert.deepStrictEqual(await sweepChecks(w.env),[]);
  m.age(1);assert.deepStrictEqual((await sweepChecks(w.env)).map(f=>f.event),["task-again-warn"]);assert.deepStrictEqual(await sweepChecks(w.env),[]);
  await saveSettings(w.env.DB,{maintenance:true});m.age(7);await notifyTick(w.env);assert.ok(w.premium(m.phone),"nobody is paused while the site is closed");
  await saveSettings(w.env.DB,{maintenance:false});
  w.db.prepare("INSERT INTO task_submissions (phone,kind,status) VALUES (?,'again','uploading')").run(m.phone);
  assert.deepStrictEqual(await sweepChecks(w.env),[],"it is on its way right now");w.db.prepare("DELETE FROM task_submissions WHERE status='uploading'").run();
  const t=await notifyTick(w.env);assert.deepStrictEqual(t.errors,[]);assert.ok(t.fired.some(f=>f.event==="task-again-over"));
  assert.ok(!w.premium(m.phone));assert.ok(w.premium(other.phone),"who paid is not touched");assert.strictEqual(w.pictures(),0);
  assert.strictEqual(code(),1,"no old code brings it back");
  assert.deepStrictEqual((await m.look()).check,{state:"missed"});assert.strictEqual((await m.send(7)).status,409);
  await m.approved([11,12]);assert.ok(w.premium(m.phone));assert.strictEqual((await m.look()).check.state,"wait","a new task, a new check");
}
// ---- 3: the post is gone: the owner says no, Premium is paused with the reason ----
{
  const w=await world(),m=await w.member();await m.approved();m.age(25);
  await saveSettings(w.env.DB,{taskOpen:false});assert.strictEqual((await m.send(7)).status,201,"closed for new tasks, but not for this");
  assert.strictEqual((await m.send(7,"group")).status,403);await saveSettings(w.env.DB,{taskOpen:true});
  const j=await w.J({action:"task-reject",id:(await m.queue()).id,reason:"The post is not there any more."});assert.ok(j.paused&&!j.premium);
  assert.ok(!w.premium(m.phone));assert.strictEqual(w.pictures(),0);
  const l=await m.look();assert.strictEqual(l.status,"rejected");assert.strictEqual(l.kind,"again");assert.strictEqual(l.reason,"The post is not there any more.");
}
// ---- 4: paid or given by hand in between: nothing more is asked; taken off: closed ----
for(const how of ["paystack","owner-admin","off","removed"])for(const sent of [false,true]){
  const w=await world(),m=await w.member();await m.approved();m.age(25);if(sent)assert.strictEqual((await m.send(7)).status,201);
  if(how==="off")await w.A({action:"deactivate",phone:m.phone});
  else if(how==="removed")assert.strictEqual((await w.A({action:"remove-contacts",phones:[m.phone]})).status,200);
  else await activatePremiumAndNotify(w.env,m.phone,how);
  m.age(100);await sweepChecks(w.env);await sweepChecks(w.env);
  assert.strictEqual(w.premium(m.phone),how==="paystack"||how==="owner-admin",how);
  assert.strictEqual(w.pictures(),0,how+": no screenshots left");
  assert.strictEqual(w.db.prepare("SELECT COUNT(*) n FROM task_submissions WHERE status='pending'").get().n,0);
  assert.strictEqual(w.db.prepare("SELECT COUNT(*) n FROM task_checks WHERE state IN ('wait','sent')").get().n,0);
}
// ---- 5: who posted before the rule was promised "forever" for one proof ----
{
  const w=await world(),m=await w.member();postedTask(w.env,m.phone);await m.send(1,"group");
  w.db.prepare("UPDATE task_submissions SET started_at='2026-12-27 10:00:00',created_at='2026-12-27 10:15:00'").run();
  const r=await w.J({action:"task-approve",id:(await m.queue()).id});assert.ok(r.premium&&!r.check);
  assert.strictEqual((await m.look()).check,null);assert.strictEqual(w.pictures(),0);
  assert.deepStrictEqual(await sweepChecks(w.env),[]);assert.strictEqual((await m.look()).check,null,"never asked later either");
}
// ---- 5b: did it on the first day, approved before the check was built: told now, 24 hours from now ----
{
  const w=await world(),day="2026-12-29 06:00:00",add=(p,method,at)=>{w.db.prepare("INSERT INTO premium (phone,method) VALUES (?,?)").run(p,method);
    w.db.prepare("INSERT INTO task_submissions (phone,kind,status,created_at,decided_at,proof_deleted) VALUES (?,'group','approved',?,?,1)").run(p,at,day);};
  const m=await w.member(),two=await w.member("+2348039876543"),paid=await w.member("+2348035550001"),old=await w.member("+2348035550002");
  add(m.phone,"task-earned",day);add(two.phone,"task-earned",day);add(paid.phone,"paystack",day);add(old.phone,"task-earned","2026-12-28 20:00:00");
  assert.deepStrictEqual((await sweepChecks(w.env)).map(f=>f.event),["task-again-new","task-again-new"]);assert.deepStrictEqual(await sweepChecks(w.env),[],"one time");
  for(const x of [m,two]){const c=(await x.look()).check;assert.strictEqual(c.state,"wait");assert.ok(c.opensIn>86390);assert.ok(c.told_late);}
  for(const x of [paid,old])assert.strictEqual((await x.look()).check,null);
  m.age(24);assert.strictEqual((await m.send(7)).status,201);const q=await m.queue();assert.ok(!q.first_id);
  assert.ok((await w.J({action:"task-approve",id:q.id})).ok);assert.deepStrictEqual(await sweepChecks(w.env),[]);assert.strictEqual((await m.look()).check,null);assert.ok(w.premium(m.phone));
  await w.A({action:"activate",phone:two.phone});assert.strictEqual((await two.look()).check,null,"the owner can let somebody off by hand");
}
// ---- 6: many at once: two in one run, and it says that it is not done ----
{
  const w=await world();await w.member();for(let i=0;i<5;i++)w.db.prepare("INSERT INTO task_checks (phone,first_id,approved_at) VALUES (?,?,datetime('now','-25 hours'))").run("+23480355500"+(10+i),i+1);
  let runs=0;for(;;){const f=await sweepChecks(w.env);if(!f.length)break;runs++;assert.ok(f.length<=2);assert.strictEqual(f[0].more,runs<3);}
  assert.strictEqual(runs,3);
}
stub.restore();
const home=readPage("index.html");
assert.match(home,/Do not delete the post yet/);assert.match(home,/id="again-file"/);assert.doesNotMatch(home,/Approved = <b>Premium ⭐ forever/);
console.log("24-hour check: new screenshot, same picture refused, warned, paused, comes back, paid people never asked ✅");
