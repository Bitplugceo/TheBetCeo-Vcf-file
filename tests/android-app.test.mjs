// The Android app file (owner 2026-12-29): private until the owner opens it,
// never in the public repository, and only an app with the right key is taken.
import assert from "node:assert/strict";
import {readdirSync,existsSync} from "node:fs";
import {deflateRawSync} from "node:zlib";
import vm from "node:vm";
import {mockDB,readPage} from "./helpers.test.mjs";
import {onRequest as page} from "../functions/_middleware.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as android,readApk,APP_KEY,APP_PACKAGE} from "../functions/api/android-app.js";

// ---- a small made-up app file: zip + manifest + signing block ----
const u16=n=>{const b=Buffer.alloc(2);b.writeUInt16LE(n);return b;},u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n>>>0);return b;},u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;},len=b=>Buffer.concat([u32(b.length),b]);
function manifest(pkg,code,name,utf8){
  const words=["versionCode","versionName","package","manifest",pkg,name];
  const data=words.map(w=>utf8?Buffer.concat([Buffer.from([w.length,w.length]),Buffer.from(w),Buffer.from([0])]):Buffer.concat([u16(w.length),Buffer.from(w,"utf16le"),u16(0)]));
  let at=0;const offs=data.map(d=>{const o=at;at+=d.length;return u32(o);});let body=Buffer.concat(data);body=Buffer.concat([body,Buffer.alloc((4-body.length%4)%4)]);
  const start=28+4*words.length,pool=Buffer.concat([u16(1),u16(28),u32(start+body.length),u32(words.length),u32(0),u32(utf8?256:0),u32(start),u32(0),...offs,body]);
  const ids=Buffer.concat([u16(0x180),u16(8),u32(16),u32(0x0101021b),u32(0x0101021c)]);
  const attr=(key,raw,type,val)=>Buffer.concat([u32(0xffffffff),u32(key),u32(raw),u16(8),Buffer.from([0,type]),u32(val)]);
  const attrs=[attr(0,0xffffffff,16,code),attr(1,5,3,5),attr(2,4,3,4)];
  const el=Buffer.concat([u16(0x102),u16(16),u32(36+60),u32(1),u32(0xffffffff),u32(0xffffffff),u32(3),u16(20),u16(20),u16(3),u16(0),u16(0),u16(0),...attrs]);
  const all=Buffer.concat([pool,ids,el]);return Buffer.concat([u16(3),u16(8),u32(all.length+8),all]);
}
function apk({pkg=APP_PACKAGE,code=3,name="1.0.2",cert="right",utf8=false,packed=true,signed=true}={}){
  const plain=manifest(pkg,code,name,utf8),data=packed?deflateRawSync(plain):plain,file=Buffer.from("AndroidManifest.xml"),how=u16(packed?8:0);
  const local=Buffer.concat([u32(0x04034b50),u16(20),u16(0),how,u32(0),u32(0),u32(data.length),u32(plain.length),u16(file.length),u16(0),file,data]);
  let block=Buffer.alloc(0);
  if(signed){
    const inner=Buffer.concat([len(Buffer.alloc(12)),len(len(Buffer.from("certificate "+cert)))]),signer=len(len(inner)),value=len(signer);
    const pair=Buffer.concat([u64(value.length+4),u32(0x7109871a),value]),size=pair.length+24;
    block=Buffer.concat([u64(size),pair,u64(size),Buffer.from("APK Sig Block 42")]);
  }
  const central=Buffer.concat([u32(0x02014b50),u16(20),u16(20),u16(0),how,u32(0),u32(0),u32(data.length),u32(plain.length),u16(file.length),u16(0),u16(0),u16(0),u16(0),u32(0),u32(0),file]);
  return new Uint8Array(Buffer.concat([local,block,central,u32(0x06054b50),u16(0),u16(0),u16(1),u16(1),u32(central.length),u32(local.length+block.length),u16(0)]));
}
// Nobody can make a certificate with the owner's fingerprint, so the test says
// which of its own counts as the right one.
const real=crypto.subtle.digest.bind(crypto.subtle);
crypto.subtle.digest=async(a,b)=>Buffer.from(b.buffer||b,b.byteOffset||0,b.byteLength).toString()==="certificate right"?new Uint8Array(Buffer.from(APP_KEY,"hex")).buffer:real(a,b);

const box=new Map(),R2={async put(k,b){box.set(k,b);},async get(k){return box.has(k)?{body:box.get(k)}:null;}};
const env={DB:mockDB(),ADMIN_CODE:"73519248",CONTACTS_R2:R2};
const token=(await (await admin({request:new Request("https://x/api/admin",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"login",code:"73519248"})}),env})).json()).token;
assert.match(token,/^[0-9a-f]{64}$/);
const me={"x-admin-token":token},FILE="/app/thebetceo.apk",VERSION="/app-version.json";
const get=(path,headers={},method="GET")=>page({request:new Request("https://x"+path,{headers,method}),env,next:async()=>new Response("PLAIN FILE")});
const call=(q="",opt={},e=env)=>android({request:new Request("https://x/api/android-app"+q,opt),env:e});
const put=(o,headers=me)=>call("",{method:"POST",headers,body:o instanceof Uint8Array?o:apk(o)});
const says=async(r,status,words)=>{assert.strictEqual(r.status,status);if(words)assert.match((await r.json()).error,words);};

// ---- 1: what is read out of a file ----
for(const o of [{},{utf8:true},{packed:false}])
  assert.deepStrictEqual(await readApk(apk(o)),{package:APP_PACKAGE,versionCode:3,versionName:"1.0.2",keys:[APP_KEY]});

// ---- 2: nobody but the Admin can put in, open, or see ----
for(const h of [{},{"x-admin-token":"f".repeat(64)},{"x-admin-token":"x"},{cookie:"tbc-admin-session="+token}]){
  await says(await put({},h),401);await says(await call("",{headers:h}),401);await says(await call("?public=1",{method:"POST",headers:h}),401);}
assert.strictEqual(box.size,0);
assert.deepStrictEqual(await (await call("",{headers:me})).json(),{stored:false,public:false});
await says(await call("?public=1",{method:"POST",headers:me}),409,/Put the app file in first/);
for(const p of [FILE,VERSION])assert.strictEqual((await get(p,me)).status,404,"nothing is there yet");

// ---- 3: only TheBetCeo, with the right key, and never an older one ----
await says(await put(new TextEncoder().encode("hello")),415,/not an Android app/);
await says(await put({pkg:"com.other.app"}),415,/another app/);
await says(await put({cert:"wrong"}),409,/another key/);
await says(await put({signed:false}),409,/another key/);
await says(await put({code:0}),415,/no version/);
assert.strictEqual(box.size,0,"a refused file is not kept");
let r=await put({});assert.strictEqual(r.status,200);let j=await r.json();
assert.ok(j.stored&&!j.public&&j.versionCode===3&&j.versionName==="1.0.2"&&j.size===apk().length);
await says(await put({code:2,name:"1.0.1"}),409,/older version/);

// ---- 4: closed: only the Admin gets it ----
const refused=async()=>{for(const p of [FILE,VERSION])for(const h of [{},{"x-admin-token":"f".repeat(64)}]){
  const q=await get(p,h);assert.strictEqual(q.status,404);assert.strictEqual(await q.text(),"Not found");}};
await refused();
const same=async h=>{const q=await get(FILE,h);assert.strictEqual(q.status,200);assert.strictEqual(q.headers.get("content-type"),"application/vnd.android.package-archive");
  assert.match(q.headers.get("content-disposition"),/TheBetCeo\.apk/);assert.deepStrictEqual(new Uint8Array(await q.arrayBuffer()),apk());};
await same(me);await same({cookie:"tbc-admin-session="+token});

// ---- 5: opened: the file and the version together, then closed again ----
await says(await call("?public=2",{method:"POST",headers:me}),400);
assert.strictEqual((await (await call("?public=1",{method:"POST",headers:me})).json()).public,true);
await same({});assert.strictEqual(await (await get(FILE,{},"HEAD")).text(),"");
assert.deepStrictEqual(await (await get(VERSION)).json(),{versionCode:3,versionName:"1.0.2",apk:FILE});
assert.ok((await (await put({code:4,name:"1.0.3"})).json()).public,"a new version stays open");
assert.strictEqual((await (await get(VERSION)).json()).versionCode,4,"the app hears of it at once");
assert.strictEqual((await (await call("?public=0",{method:"POST",headers:me})).json()).public,false);await refused();

// ---- 6: the short link to the guide is open for everybody ----
for(const p of ["/app","/app/","/App"]){const q=await get(p);assert.strictEqual(q.status,302);assert.strictEqual(q.headers.get("location"),"/#app-guide");}
const routes=JSON.parse(readPage("_routes.json")).include;
for(const p of [FILE,VERSION])assert.ok(routes.includes(p),p+" goes through the lock");
assert.ok(!routes.some(x=>x.endsWith("*")&&"/app".startsWith(x.slice(0,-1))),"the short link is no closed door");

// ---- 7: the file is not in the public repository, and the key is the same everywhere ----
const root=new URL("../",import.meta.url);
assert.ok(!existsSync(new URL("app-version.json",root)));
assert.deepStrictEqual(readdirSync(root,{recursive:true}).filter(f=>/\.(apk|aab|jks|keystore|p12)$/i.test(f)&&!/node_modules|\.git[\\/]/.test(f)),[]);
const links=JSON.parse(readPage(".well-known/assetlinks.json"));
assert.ok(links.some(l=>l.target.package_name===APP_PACKAGE&&l.target.sha256_cert_fingerprints.includes(APP_KEY.toUpperCase().match(/../g).join(":"))));

// ---- 8: a word in the address does not make a browser the app ----
{
  const code=readPage("index.html").match(/window\.__tbcIsApp=(function\(\)\{[\s\S]*?\});window\.__tbcSetHasApp/)[1];
  const isApp=({ua="Mozilla/5.0 (Linux; Android 13) Chrome/131",from="",search="",mode=""}={})=>vm.runInNewContext("("+code+")()",
    {navigator:{userAgent:ua},document:{referrer:from},location:{search},window:{matchMedia:q=>({matches:!!mode&&q.includes(mode)})}});
  for(const search of ["","?app=apk","?x=1&app=apk"])assert.strictEqual(isApp({search}),false,search);
  assert.strictEqual(isApp({from:"https://evil.example/android-app://com.thebetceo.vcf"}),false);
  assert.ok(isApp({ua:"Mozilla/5.0 TheBetCeoAPK/1.0.1"})&&isApp({from:"android-app://com.thebetceo.vcf/"})&&isApp({mode:"standalone"}));
}

// ---- 9: the download button: only while the file is public, only where it can be used ----
{
  const html=readPage("index.html"),code=html.match(/\(function apkBox\(\)\{[\s\S]*?\n\}\)\(\);/)[0];
  const ANDROID="Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36";
  const see=async({ua=ANDROID,open=true,win={},search=""}={})=>{
    const els={};for(const id of ["apk-box","apk-only","apk-link"])els[id]={hidden:id!=="apk-link",textContent:"Download the Android app"};
    let asked=0;
    vm.runInNewContext(code,{document:{getElementById:i=>els[i]},navigator:{userAgent:ua},location:{search},window:{__tbcIsApp:()=>/TheBetCeoAPK/.test(ua),...win},
      fetch:async u=>{asked++;assert.strictEqual(u,VERSION);return open?new Response('{"versionCode":3,"versionName":"1.0.2"}'):new Response("Not found",{status:404});}});
    for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));
    return {shown:!els["apk-box"].hidden,note:!els["apk-only"].hidden,words:els["apk-link"].textContent,asked};
  };
  assert.deepStrictEqual(await see(),{shown:true,note:false,words:"Download the Android app 1.0.2",asked:1});
  assert.strictEqual((await see({open:false})).shown,false,"closed: no button");
  for(const ua of ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Safari/604.1",ANDROID+" [FB_IAB/FB4A]",ANDROID+" TheBetCeoAPK/1.0.2"])
    assert.deepStrictEqual(await see({ua}).then(x=>[x.shown,x.asked]),[false,0],ua);
  assert.strictEqual((await see({win:{__tbcOwner:true}})).shown,false);
  const PRE={win:{__tbcPreviewUnverified:true},ua:"iPhone",open:false};
  assert.deepStrictEqual(await see({...PRE,search:"?preview=unverified&apk=1"}).then(x=>[x.shown,x.note]),[true,true],"the owner looks first, on any phone");
  assert.strictEqual((await see({...PRE,search:"?preview=unverified"})).shown,false);
  assert.strictEqual((await see({ua:"iPhone",open:false,search:"?preview=unverified&apk=1"})).shown,false,"the address alone is not enough");
  assert.match(html,/<div id="apk-box" hidden>/);assert.match(html,/id="apk-link" href="\/app\/thebetceo\.apk"/);
  assert.match(readPage("admin-panel.html"),/\$\("apk-see"\)\.onclick=\(\)=>openPreview\("\/\?preview=unverified&apk=1#app-guide"\)/);

  // true words on the file page: nobody on Android is sent to Safari
  const words=html.match(/const inBuiltIn = [\s\S]*?const toSafari = [^\n]*/)[0];
  const says=(ua,win={},nav={})=>vm.runInNewContext("(()=>{"+words+";return [fileWords(),toSafari()];})()",{window:win,navigator:{userAgent:ua,...nav},shareFile:{}});
  const at=(...a)=>[...says(...a)];
  assert.deepStrictEqual(at(ANDROID,{TheBetCeoAndroid:{saveVcf(){}}}),["Your Contacts app opens right away.",false]);
  assert.deepStrictEqual(at(ANDROID,{},{canShare:()=>true}),["It downloads to your phone. When it is finished, tap Open.",false]);
  assert.deepStrictEqual(at("iPhone",{},{canShare:()=>true}),["The share sheet opens right away.",false]);
  assert.strictEqual(at("iPhone")[1],true);
}
console.log("android app: private until opened, right key only, version check, short link, no trick in the address ✅");
