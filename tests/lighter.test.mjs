// The site does less for nothing, and big days fit (owner 2026-12-27).
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {mockDB,logIn,sqlTime,readPage,validPngBytes,postedTask,scriptContaining} from "./helpers.test.mjs";
import {onRequest as page} from "../functions/_middleware.js";
import {onRequestGet as icon} from "../functions/api/icon.js";
import {onRequest as account,MANY_NEW} from "../functions/api/account.js";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as task} from "../functions/api/task.js";
import {dropTimesFrom,OPENED_AT} from "../functions/api/settings.js";
const post=(fn,env,body,head={})=>fn({request:new Request("https://x/api",{method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":"9.9.9.9",...head},body:JSON.stringify(body)}),env});

// ---- 1: only the addresses that need the server reach it ----
{
  const routes=JSON.parse(readFileSync(new URL("../_routes.json",import.meta.url),"utf8")),rules=[...routes.include,...routes.exclude];
  assert.strictEqual(routes.version,1);assert.ok(rules.length<=100&&rules.every(r=>r.startsWith("/")&&r.length<=100));
  for(const r of routes.include.filter(r=>r.endsWith("*")))assert.ok(!routes.include.some(o=>o!==r&&o.startsWith(r.slice(0,-1))),"Cloudflare refuses rules that lie inside each other: "+r);
  const server=p=>routes.include.some(r=>r.endsWith("*")?p.startsWith(r.slice(0,-1)):p===r);
  for(const p of ["/","/index.html","/profile","/admin-panel","/sw.js","/manifest.json","/manifest-admin.json","/icons/192.png"])assert.ok(!server(p),p+" is a plain file");
  // Everything the page rule changes or hides still goes through it.
  const next=()=>new Response("file"),ASSETS={fetch:async()=>new Response(readPage("index.html"))};
  for(const p of ["/owner","/owner/","/Owner","/OWNER","/admin","/admin/","/Admin","/tests/x.mjs","/.github/workflows/tests.yml","/migrations/a.sql","/data/a.json","/LOCKED-NOTES.md","/README.md","/CLAUDE.md","/wrangler.toml","/api/contacts"]){
    assert.ok(server(p),p+" needs the server");
    if(p.startsWith("/api/"))continue;
    const r=await page({request:new Request("https://x"+p),env:{ASSETS},next});assert.notStrictEqual(await r.text(),"file",p);
  }
  for(const p of ["/","/profile","/admin-panel","/icons/192.png"])assert.strictEqual(await (await page({request:new Request("https://x"+p),env:{ASSETS},next})).text(),"file",p+" loses nothing");
}
// ---- 2: the pictures are plain files, and the old address gives the same ones ----
for(const s of ["32","180","192","512","full"]){
  const old=Buffer.from(await (await icon({request:new Request("https://x/api/icon?size="+s)})).arrayBuffer());
  assert.ok(readFileSync(new URL("../icons/"+s+".png",import.meta.url)).equals(old),s);
}
for(const f of ["index.html","profile.html","owner.html","admin-panel.html","manifest.json","manifest-admin.json","sw.js"]){
  const text=readPage(f);assert.ok(!text.includes("/api/icon"),f);
  for(const m of text.matchAll(/\/icons\/(\w+\.png)/g))assert.ok(existsSync(new URL("../icons/"+m[1],import.meta.url)),f+" "+m[0]);
}
assert.match(readPage("_headers"),/\/icons\/\*\n  Cache-Control: public, max-age=604800/);
// ---- 3: behind the login nothing is loaded ----
{
  const src=readPage("index.html"),names=["need-login"],document={documentElement:{classList:{contains:n=>names.includes(n)}}};
  const api=new Function("document","store","myPhone","fetch",src.match(/    async function api\(path, opts\) \{[\s\S]*?\n    \}\n/)[0]+"return api;");
  let asked=0;const go=api(document,{get:()=>""},()=>"",async()=>{asked++;return new Response('{"count":1}');});
  await assert.rejects(go("?action=count"),e=>e.status===401);assert.strictEqual(asked,0);
  names.pop();assert.strictEqual((await go("?action=count")).count,1);assert.strictEqual(asked,1);
  assert.match(src,/function loadSettings\(\)\{\n    if\([^\n]*"need-login","need-app"[^\n]*\)return Promise\.resolve\(\);/);
  assert.match(src,/function load\(\)\{\n    if\([^\n]*"need-login"\)[^\n]*"need-app"\)\)\)return;/);
}
// ---- 4: a member's own page writes nothing; strangers are counted ----
{
  const env={DB:mockDB()},db=env.DB._db,A="+2348031234567",key=await logIn(env,A);
  const n=()=>db.prepare("SELECT COALESCE(SUM(fails),0) n FROM security_attempts WHERE kind='task-read'").get().n;
  const look=head=>task({request:new Request("https://x/api/task?phone="+encodeURIComponent(A),{headers:{"cf-connecting-ip":"1.2.3.4",...head}}),env});
  assert.strictEqual((await look({"x-device-token":key})).status,200);
  const before=db.prepare("SELECT total_changes() t").get().t;
  for(let i=0;i<5;i++)assert.strictEqual((await look({"x-device-token":key})).status,200);
  assert.strictEqual(db.prepare("SELECT total_changes() t").get().t,before,"nothing written");
  assert.strictEqual((await look({})).status,401);assert.strictEqual(n(),1);
  db.prepare("UPDATE security_attempts SET fails=1200 WHERE kind='task-read'").run();
  assert.strictEqual((await look({"x-device-token":"f".repeat(64)})).status,429,"a stranger is stopped");
  assert.strictEqual((await look({"x-device-token":key})).status,200,"a member behind the same address is not");
  // 60 proofs an hour from one shared address, still one for each account.
  const send=async(p,k)=>{postedTask(env,p);const f=new FormData();f.append("phone",p);f.append("kind","group");f.append("proof",new File([validPngBytes(),new Uint8Array(400)],"a.png",{type:"image/png"}));
    return task({request:new Request("https://x/api/task",{method:"POST",headers:{"cf-connecting-ip":"5.5.5.5","x-device-token":k},body:f}),env});};
  for(let i=0;i<7;i++){const p="+23480312000"+String(10+i);assert.strictEqual((await send(p,await logIn(env,p))).status,201,"person "+(i+1)+" behind one address");}
  assert.strictEqual((await send("+2348031200010",await logIn(env,"+2348031200010",{action:"login"}))).status,409,"one waiting proof for each account");
  db.prepare("UPDATE security_attempts SET fails=60 WHERE kind='task-upload'").run();
  const p="+2348031200099";assert.strictEqual((await send(p,await logIn(env,p))).status,429);
}
// ---- new accounts: 3,000 an hour from one address, and the owner hears of 500 ----
{
  const env={DB:mockDB()},db=env.DB._db,make=(i,ip="9.9.9.9")=>post(account,env,{action:"create",phone:"0803"+String(5000000+i*7),pin:"7391",name:"P",city:"Lagos",gender:"male"},{"cf-connecting-ip":ip});
  const told=()=>{try{return db.prepare("SELECT event_key k,body b FROM notify_events WHERE event_key LIKE 'many-new:%'").all();}catch(e){return [];}};
  assert.strictEqual((await make(1)).status,200);
  db.prepare("UPDATE security_attempts SET fails=2999 WHERE kind='account-create'").run();
  assert.strictEqual((await make(2)).status,200,"number 3,000");assert.strictEqual((await make(3)).status,429,"number 3,001");
  const fill=(from,to,when)=>{const s=db.prepare("INSERT INTO login_accounts (rowid,phone,salt,hash,created_at) VALUES (?,?,'s','h',?)");for(let i=from;i<=to;i++)s.run(i,"+234810"+String(1000000+i),when);};
  const ago=m=>sqlTime(Date.now()-m*60000);
  fill(3,MANY_NEW-1,ago(61));db.prepare("UPDATE login_accounts SET created_at=?").run(ago(61));
  assert.strictEqual((await make(4,"8.8.8.1")).status,200);assert.strictEqual(told().length,0,"500 accounts, but over more than an hour");
  db.prepare("UPDATE login_accounts SET created_at=?").run(ago(30));fill(MANY_NEW+1,MANY_NEW+49,ago(1));
  assert.strictEqual((await make(5,"8.8.8.2")).status,200);
  assert.strictEqual(told().length,1);assert.match(told()[0].b,/More than 500 new accounts in one hour/);
  fill(MANY_NEW+51,MANY_NEW+99,ago(1));assert.strictEqual((await make(6,"8.8.8.3")).status,200);assert.strictEqual(told().length,1,"told once in the hour");
}
// ---- 5: the free list is kept 10 minutes, new at the drop and when Premium changes ----
{
  const store=new Map();let puts=0;
  const CONTACTS_R2={async get(k){const o=store.get(k);return o?{customMetadata:o.meta,json:async()=>JSON.parse(o.text)}:null;},async put(k,text,o){puts++;store.set(k,{text,meta:o.customMetadata});}};
  const env={DB:mockDB(),CONTACTS_R2},db=env.DB._db,BOB="+2348039876543",ADE="+2348031234567",CHI="+2348051112223";
  const kB=await logIn(env,BOB,{name:"Bob"}),kA=await logIn(env,ADE,{name:"Ade"});
  const {last,next}=dropTimesFrom({dropDays:"1,3,5",dropHourLagos:20}),drop=last>OPENED_AT?last:OPENED_AT;
  db.prepare("UPDATE contacts SET created_at=?").run(sqlTime(drop.getTime()-60000));
  const names=async(p,k)=>(await (await contacts({request:new Request("https://x/api/contacts?action=list&phone="+encodeURIComponent(p),{headers:{"x-device-token":k}}),env})).json()).contacts.map(c=>c.name);
  const age=min=>{for(const o of store.values())o.meta.generatedAt=String(Date.now()-min*60000);};
  const has=async(n,p=BOB,k=kB)=>(await names(p,k)).some(x=>x.startsWith(n));
  await names(BOB,kB);assert.strictEqual(puts,1);
  age(9);await names(BOB,kB);assert.strictEqual(puts,1,"nine minutes old: used again, no read of all contacts");
  age(10);await names(BOB,kB);assert.strictEqual(puts,2,"ten minutes: made again");
  // A new number waits for the drop; the moment it is Premium the kept list is not used.
  await logIn(env,CHI,{name:"Chi"});db.prepare("UPDATE contacts SET created_at=? WHERE phone=?").run(sqlTime(drop.getTime()+1000),CHI);
  assert.strictEqual(await has("Chi"),false);assert.strictEqual(puts,2);
  db.prepare("INSERT INTO premium (phone,method) VALUES (?,'code')").run(CHI);assert.strictEqual(await has("Chi"),true,"Premium: out at once");assert.strictEqual(puts,3);
  db.prepare("DELETE FROM premium WHERE phone=?").run(CHI);assert.strictEqual(await has("Chi"),false,"not Premium any more: waits again");
  // A Premium file follows new people within a minute.
  db.prepare("INSERT INTO premium (phone,method) VALUES (?,'code')").run(ADE);assert.strictEqual(await has("Chi",ADE,kA),true);
  await logIn(env,"+2348061112223",{name:"Dan"});assert.strictEqual(await has("Dan",ADE,kA),false);age(1);assert.strictEqual(await has("Dan",ADE,kA),true);
  // 8pm: a new list, however young the old one is.
  assert.strictEqual(await has("Dan"),false);age(0);
  const Real=Date,shift=next.getTime()+1000-Real.now();
  globalThis.Date=class extends Real{constructor(...a){super(...(a.length?a:[Real.now()+shift]));}static now(){return Real.now()+shift;}};
  try{assert.strictEqual(await has("Dan"),true,"one second after 8pm");}finally{globalThis.Date=Real;}
}
console.log("lighter.test.mjs OK");
