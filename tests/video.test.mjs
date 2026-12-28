// The guide video (owner 2026-12-28): an iPhone plays it only when the server
// sends parts; every "Watch" button opens an existing part; members see it only
// after the owner says go.
import assert from "node:assert/strict";
import {existsSync,statSync} from "node:fs";
import {onRequest,PART} from "../functions/api/video.js";
import {readPage} from "./helpers.test.mjs";
const size=PART*2+500,file=Uint8Array.from({length:size},(_,i)=>i%251);let loads=0,broken=true;
const env={ASSETS:{fetch:async u=>{loads++;if(broken)return new Response("<html>",{headers:{"content-type":"text/html"}});assert.match(new URL(u).pathname,/^\/guide\/(iphone|android)\.mp4$/);return new Response(file,{headers:{"content-type":"video/mp4"}});}}};
const ask=async(range,os="iphone",method="GET")=>{const r=await onRequest({env,request:new Request("https://x/api/video?os="+os,{method,headers:range?{range}:{}})});return {status:r.status,h:k=>r.headers.get(k),b:new Uint8Array(await r.arrayBuffer())};};
let r=await ask("bytes=0-1");assert.strictEqual(r.status,503);assert.strictEqual(r.h("cache-control"),"no-store","a fault is not kept");broken=false;
r=await ask("bytes=0-1");assert.deepStrictEqual([r.status,r.h("content-range"),r.h("content-length"),r.h("accept-ranges"),r.h("content-type"),r.b.length],[206,"bytes 0-1/"+size,"2","bytes","video/mp4",2]);
r=await ask("bytes=0-");assert.strictEqual(r.h("content-range"),`bytes 0-${PART-1}/${size}`);assert.strictEqual(r.b.length,PART);
r=await ask(`bytes=${PART}-${PART+9}`);assert.deepStrictEqual([...r.b],[...file.slice(PART,PART+10)]);
r=await ask("bytes=-3");assert.deepStrictEqual([...r.b],[...file.slice(-3)]);
r=await ask(`bytes=${size-2}-${size+90}`);assert.strictEqual(r.h("content-range"),`bytes ${size-2}-${size-1}/${size}`);
for(const bad of [`bytes=${size}-`,"bytes=9-3"])assert.strictEqual((await ask(bad)).status,416,bad);
r=await ask("");assert.strictEqual(r.status,200);assert.strictEqual(r.b.length,size);
r=await ask("bytes=0-99","iphone","HEAD");assert.deepStrictEqual([r.status,r.h("content-length"),r.b.length],[206,"100",0]);
assert.strictEqual((await ask("","../x")).status,400);assert.strictEqual((await ask("","constructor")).status,400);assert.strictEqual((await ask("","iphone","POST")).status,405);assert.strictEqual(loads,2,"read once, after the fault");
// The files are there, and small enough for a phone's data.
for(const f of ["iphone.mp4","android.mp4","poster.jpg"]){const p=new URL("../guide/"+f,import.meta.url);assert.ok(existsSync(p),f);assert.ok(statSync(p).size<15e6,f);}
const html=readPage("index.html"),parts=JSON.parse(html.match(/\/\*TOUR\*\/(.*?)\/\*TOUR\*\//)[1]);
for(const os of ["iphone","android"]){const at=parts[os].map(p=>p[2]);assert.deepStrictEqual(at,[...at].sort((a,b)=>a-b));assert.strictEqual(at[0],0);}
const asked=[...html.matchAll(/data-tour="([a-z]+)"/g)].map(m=>m[1]);assert.ok(asked.length>=6);
for(const a of asked)for(const os of ["iphone","android"])assert.ok(parts[os].some(p=>p[0]===a),a);
// Hidden until the owner says go: only the look from the Admin turns it on.
assert.match(html,/html:not\(\.next\) \.next-only,html\.next \.old-only\{display:none!important\}/);
assert.match(html,/__tbcNext=sessionStorage\.getItem\("tbc-admin-preview"\)==="1"&&sessionStorage\.getItem\("tbc-next"\)==="1"/);
for(const m of html.matchAll(/<button[^>]*data-tour="[^>]*>/g))assert.match(m[0],/next-only/,m[0]);
console.log("video.test.mjs all pass");
