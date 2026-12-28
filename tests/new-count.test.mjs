// The notification tells how many people are really new in this drop, never the
// whole list, and a full file once taken is never forgotten (owner 2026-12-28).
import assert from "node:assert/strict";
import {mockDB,readPage,logIn,ownerPhone} from "./helpers.test.mjs";
import {onRequest as contacts,dropTimes} from "../functions/api/contacts.js";
import {releasedAt} from "../functions/api/settings.js";

const RealDate=Date,T="2027-01-04T19:09:00Z"; // Monday 20:09 Lagos, a drop day; the drop before was Thursday
const at=async(iso,fn)=>{const shift=RealDate.parse(iso)-RealDate.now();
  globalThis.Date=class extends RealDate{constructor(...a){super(...(a.length?a:[RealDate.now()+shift]));}static now(){return RealDate.now()+shift;}};
  try{return await fn();}finally{globalThis.Date=RealDate;}};
const NEW="+2348030009001",MEMBER="+2348030009002",FREE="+2348030009003";
const env={DB:mockDB()},db=env.DB._db,key={};
await contacts({request:new Request("https://x/api/contacts?action=count"),env});
for(const p of [NEW,MEMBER,FREE])key[p]=await logIn(env,p,{name:"M"+p.slice(-1)});
db.prepare("UPDATE contacts SET created_at='2026-12-01 00:00:00'").run();
const add=(n,from,when,city="Lagos")=>{for(let i=0;i<n;i++)db.prepare("INSERT INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,?,?)").run("P"+(from+i),"+23480"+(40000000+from+i),city,"male",when);};
db.prepare("INSERT OR IGNORE INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,?,?)").run("Owner",ownerPhone(),"Lagos","male","2026-12-01 00:00:00");
add(300,0,"2026-12-02 10:00:00");              // the whole old list
add(7,1000,"2027-01-02 10:00:00");             // joined after Thursday's drop
add(50,2000,"2027-01-03 10:00:00","Unknown");  // a list the owner put in
for(const p of [NEW,MEMBER])db.prepare("INSERT INTO premium (phone,activated_at) VALUES (?,'2026-12-20 00:00:00')").run(p);
let ip=0;const h=p=>({"x-device-token":key[p],"cf-connecting-ip":"9.9.9."+(++ip%200),"content-type":"application/json"});
const ask=async(p,q)=>(await contacts({request:new Request("https://x/api/contacts?"+q+"&mode=new&phone="+encodeURIComponent(p),{headers:h(p)}),env})).json();
const count=p=>ask(p,"action=count&state=all&gender=all&fresh=1"),list=p=>ask(p,"action=list&limit=5000");
const mark=async(p,phones,watermark)=>{const r=await contacts({request:new Request("https://x/api/contacts",{method:"POST",headers:h(p),body:JSON.stringify({action:"mark-seen",phone:p,phones,watermark})}),env});assert.strictEqual(r.status,200);};

await at(T,async()=>{
  // Premium, never downloaded: the page says everybody, the notification only the new ones.
  let j=await count(NEW);
  assert.ok(j.count>300);assert.strictEqual(j.fresh,7,"not the whole list, and not the list the owner put in");
  assert.strictEqual((await ask(NEW,"action=count&state=all&gender=all")).fresh,undefined,"only when it is asked");
  // Three of them downloaded: four are left.
  await mark(NEW,[0,1,2].map(i=>"+23480"+(40001000+i)));
  assert.strictEqual((await count(NEW)).fresh,4);
  await mark(NEW,[3,4,5,6].map(i=>"+23480"+(40001000+i)));
  assert.strictEqual((await count(NEW)).fresh,0,"nobody new: no notification");

  // The full file was taken on Thursday; then a small Premium download, or a second phone.
  await mark(MEMBER,[],{filter:"all||all|0",cutoff:"2026-12-31T19:00:00.000Z",total:303});
  assert.strictEqual((await count(MEMBER)).count,57);
  await mark(MEMBER,["+2348040001000"]);
  j=await count(MEMBER);assert.strictEqual(j.count,56,"the full file is not forgotten");assert.strictEqual(j.fresh,6);
  assert.strictEqual((await list(MEMBER)).contacts.length,j.count,"the number and the file say the same");
  // An older phone sends an older date: nothing comes back.
  await mark(MEMBER,[],{filter:"all||all|0",cutoff:"2026-12-28T19:00:00.000Z",total:1});
  assert.strictEqual((await count(MEMBER)).count,56);
  // Reset still gives everybody again.
  await contacts({request:new Request("https://x/api/contacts",{method:"POST",headers:h(MEMBER),body:JSON.stringify({action:"reset-seen",phone:MEMBER})}),env});
  assert.ok((await count(MEMBER)).count>300);

  // A free member, right after the drop: the same rule.
  j=await count(FREE);assert.strictEqual(j.fresh,7);assert.strictEqual((await list(FREE)).contacts.length,j.count);
});
// The very first drops: never further back than the day the site opened.
assert.strictEqual(releasedAt(dropTimes(new Date("2026-12-28T18:59:59Z")).last).toISOString(),"2026-12-27T11:04:00.000Z");

// ---- the page ----
{
  const page=readPage("index.html"),body=page.slice(page.indexOf("async function newSinceLast()"),page.indexOf("function swReady("));
  const run=async(answer,{seen=[],synced=true}={})=>new Function("myPhone","seenSet","syncSeenToServer","api",body+";return newSinceLast();")(()=>NEW,()=>new Set(seen),async()=>synced,async()=>answer);
  assert.strictEqual(await run({count:2194,fresh:12}),12);
  assert.strictEqual(await run({count:2194,fresh:0}),0);
  assert.strictEqual(await run({count:2194}),null,"no real number: nothing is told");
  assert.strictEqual(await run({count:2194,fresh:12},{seen:["x"],synced:false}),null);
  assert.strictEqual((page.match(/in this drop 🔥/g)||[]).length,2);assert.doesNotMatch(page,/everything you missed\.",icon/);
}

// ---- The same people twice (a member, 2026-12-28): the mark of yesterday's full
// file is gone and the app is a fresh phone. The log of the files knows it. ----
{
  const env={DB:mockDB()},db=env.DB._db,OLA="+2348030009101",key={};
  await contacts({request:new Request("https://x/api/contacts?action=count"),env});
  key[OLA]=await logIn(env,OLA,{name:"Ola"});
  db.prepare("UPDATE contacts SET created_at='2026-12-01 00:00:00'").run();
  const put=(n,from,when)=>{for(let i=0;i<n;i++)db.prepare("INSERT INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,?,?)").run("P"+(from+i),"+23480"+(50000000+from+i),"Lagos","male",when);};
  db.prepare("INSERT OR IGNORE INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,?,?)").run("Owner",ownerPhone(),"Lagos","male","2026-12-01 00:00:00");
  put(40,0,"2026-12-20 10:00:00");put(5,100,"2026-12-28 09:00:00");
  let n=0;const h=()=>({"x-device-token":key[OLA],"cf-connecting-ip":"8.8.8."+(++n),"content-type":"application/json"});
  const get=async q=>(await contacts({request:new Request("https://x/api/contacts?"+q+"&state=all&gender=all&mode=new&phone="+encodeURIComponent(OLA),{headers:h()}),env})).json();
  const send=async b=>{const r=await contacts({request:new Request("https://x/api/contacts",{method:"POST",headers:h(),body:JSON.stringify({phone:OLA,...b})}),env});assert.strictEqual(r.status,200);};
  const log=(when,o={})=>db.prepare("INSERT INTO download_events (phone,premium,state,gender,n,truncated,created_at,saved_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(OLA,o.premium||0,o.state||"all",o.gender||"all",41,o.truncated||0,when,o.saved||null);
  const got=async()=>{const [c,l]=[await get("action=count&t="+(++n)),await get("action=list&limit=5000")];assert.strictEqual(c.count,l.contacts.length,"page and file say the same");return l.contacts.length;};
  const clear=()=>{db.prepare("DELETE FROM download_events").run();};
  let clock=0;const T0=RealDate.parse("2026-12-28T21:19:00Z");
  const step=f=>at(new RealDate(T0+(clock+=120000)).toISOString(),f); // two minutes later: past the one-minute memory
  const everybody=await step(got);assert.ok(everybody>=46,String(everybody));clear();
  // Not complete, one state only, or taken and never said to be saved: no proof.
  for(const o of [{truncated:1},{state:"Lagos"},{gender:"male"}]){log("2026-12-27 11:56:00",o);assert.strictEqual(await step(got),everybody,JSON.stringify(o));clear();}
  log("2026-12-28 20:30:00");assert.strictEqual(await step(got),everybody,"after the button: only a tap counts");clear();
  // The server says when it knows of no download, so that the phone can tell it; not after a reset (below).
  assert.strictEqual((await step(()=>get("action=count"))).nothingTaken,true);
  // Yesterday's full file: only who came later is new. Free and Premium.
  for(const premium of [0,1]){log("2026-12-27 11:56:00",{premium});assert.strictEqual(await step(got),5,"premium "+premium);clear();}
  log("2026-12-28 20:30:00",{saved:"2026-12-28 20:40:00"});assert.strictEqual(await step(got),0,"tapped Yes: has them all");
  // Reset gives everybody again, whatever the log says.
  db.prepare("UPDATE download_events SET created_at=datetime('now','-1 hour')").run();
  await send({action:"reset-seen"});assert.strictEqual(await step(got),everybody,"reset wins over the log");
  assert.strictEqual((await step(()=>get("action=count"))).nothingTaken,undefined,"after a reset the phone does not put them back");
}
// ---- the phone tells a download the server did not hear about, one time, and never after a reset ----
{
  const page=readPage("index.html"),body=page.slice(page.indexOf("let caughtUp=null;"),page.indexOf("function countFor(val"));
  const run=(kept,seen,...answers)=>{const store={...kept},sent=[];
    const f=new Function("store","perNumber","seenSet","syncSeenToServer",body+";return catchUp;")({get:k=>store[k]??null,del:k=>{delete store[k];}},k=>k,()=>new Set(seen),async l=>{sent.push(l.length);return true;});
    return Promise.all(answers.map(f)).then(()=>({sent,store}));};
  const all={"tbc-seen-synced":"[1]"},yes={serverSeen:true,count:9};
  let x=await run(all,["a","b"],{...yes,nothingTaken:true},{...yes,nothingTaken:true});
  assert.deepStrictEqual(x.sent,[2],"one time");assert.strictEqual(x.store["tbc-seen-synced"],undefined,"all of them again");
  assert.deepStrictEqual((await run({"tbc-seen-unsent":"1",...all},["a"],yes)).sent,[1]);
  assert.deepStrictEqual((await run(all,["a"],yes)).sent,[],"the server knows, or it was a reset");
  assert.deepStrictEqual((await run(all,[],{...yes,nothingTaken:true})).sent,[],"a new phone");
  assert.deepStrictEqual((await run(all,["a"],{count:9,nothingTaken:true})).sent,[],"not logged in");
  assert.match(page,/id="ph-go" hidden/);assert.match(page,/\$\("ph-go"\)\.hidden=!n;\$\("ph-none"\)\.hidden=!!n;/);
}
console.log("new-count.test.mjs OK");
