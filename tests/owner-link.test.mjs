import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {readPage,siteDomain} from "./helpers.test.mjs";
import {onRequest as middleware} from "../functions/_middleware.js";
import {onRequestGet as icon} from "../functions/api/icon.js";
const index=readPage("index.html"),owner=readPage("owner.html"),admin=readPage("admin.html");
const manifest=JSON.parse(readPage("manifest-admin.json"));
const normal=JSON.parse(readPage("manifest.json"));

// Head owner-detection script = first script that sets __tbcOwner
const headScript=[...index.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(m=>m[1]).find(s=>s.includes("__tbcOwner")&&s.includes("tbc-owner-mode"));
assert.ok(headScript,"head owner script exists");
// Inline header swap must sit right after </header>, before sponsored section
const swapAt=index.indexOf('a.textContent="⭐ Admin"');
assert.ok(swapAt>0&&swapAt<index.indexOf('id="sponsored"'),
  "star swap is immediate, not end-of-page");

function run({search="",pathname="/",standalone=false,stored=false,cookie=""}){
  const store=stored?{"tbc-owner-mode":"1"}:{};
  const classes=new Set();
  const manifestEl={href:"manifest.json"};
  const titleEl={content:""};
  const ctx={
    URLSearchParams,console,
    location:{search,pathname},
    history:{replaceState:(a,b,u)=>{ctx.__replaced=u;}},
    navigator:{standalone},
    localStorage:{getItem:k=>store[k]??null,setItem:(k,v)=>{store[k]=v;}},
    document:{
      cookie,title:"",
      documentElement:{classList:{add:c=>classes.add(c)}},
      getElementById:id=>id==="app-manifest"?manifestEl:null,
      querySelector:()=>titleEl,
    },
  };
  ctx.window={matchMedia:()=>({matches:standalone})};
  vm.createContext(ctx);vm.runInContext(headScript,ctx);
  return {owner:ctx.window.__tbcOwner,store,manifestEl,title:ctx.document.title,
    classes,replaced:ctx.__replaced,cookie:ctx.document.cookie};
}
// Fresh device via /owner or /admin redirect target
assert.strictEqual(run({search:"?owner=1"}).owner,true,"fresh ?owner=1 shows star");
assert.strictEqual(run({pathname:"/owner"}).owner,true);
assert.strictEqual(run({pathname:"/admin"}).owner,true);
// STRICT: stored flag alone never makes normal app owner/Premium;
// owner app starts at /owner (manifest start_url), tested above.
assert.strictEqual(run({standalone:true,stored:true}).owner,false,"normal app stored flag no owner");
assert.strictEqual(run({standalone:true,cookie:"tbc-owner=1"}).owner,false,"cookie flag no owner");
// Normal users never get the star
assert.strictEqual(run({}).owner,false,"normal browser no star");
assert.strictEqual(run({standalone:true}).owner,false,"normal installed app no star");
assert.strictEqual(run({stored:true}).owner,false,"browser / after owner visit stays normal");
// Owner run persists flag + admin manifest/title, and rewrites the
// address bar to /owner BEFORE Add to Home Screen (147: captured, exact)
const r=run({search:"?owner=1"});
assert.strictEqual(r.store["tbc-owner-mode"],"1");
assert.strictEqual(r.manifestEl.href,"manifest-admin.json");
assert.match(r.title,/⭐ Admin/);
assert.ok(r.replaced&&r.replaced.startsWith("/owner"),
  "?owner=1 rewrites address bar to /owner, got "+r.replaced);
assert.ok(r.classes.has("owner-mode"),"owner-mode class set");
const r2=run({pathname:"/owner"});
assert.strictEqual(r2.replaced,undefined,"already /owner: no rewrite needed");

// 147: invoke the real middleware with fake requests + ASSETS serving
// the real index.html; assert the served body/headers, not regexes.
async function invoke(path,method="GET"){
  let nextCalled=false;
  const res=await middleware({
    request:new Request("https://x"+path,{method}),
    env:{ASSETS:{fetch:async()=>new Response(index,
      {status:200,headers:{"content-type":"text/html"}})}},
    next:async()=>{nextCalled=true;return new Response("next",{status:200});},
  });
  return {res,nextCalled,body:await res.text()};
}
for(const path of ["/owner","/admin","/owner/"]){
  const {res,nextCalled,body}=await invoke(path);
  assert.strictEqual(nextCalled,false,path+" served directly, no redirect/next");
  assert.strictEqual(res.status,200);
  assert.match(body,/rel="manifest" href="\/manifest-admin\.json"/,
    path+" serves admin manifest");
  assert.doesNotMatch(body,/rel="manifest" href="manifest\.json"/,
    path+" does not serve the normal manifest");
  assert.match(body,/<title>TheBetCeo ⭐ Admin<\/title>/,path+" admin title");
  assert.match(body,/apple-mobile-web-app-title" content="TheBetCeo ⭐ Admin"/,
    path+" apple title");
  assert.match(body,/og:url" content="https:\/\/x\/owner"/,
    path+" og:url derived from request origin + /owner");
  assert.strictEqual(res.headers.get("cache-control"),"no-store");
  assert.match(res.headers.get("x-robots-tag")||"",/noindex/);
  assert.strictEqual(res.headers.get("x-owner-rewrite"),"ok",
    path+" rewrite reports ok (a partial rewrite would be caught)");
}
{
  const {nextCalled}=await invoke("/owner?install=1");
  assert.strictEqual(nextCalled,true,"install instructions page passes through");
  const normalRes=await invoke("/");
  assert.strictEqual(normalRes.nextCalled,true,"normal / untouched by middleware");
  const post=await invoke("/owner","POST");
  assert.strictEqual(post.res.status,405,"owner path is GET/HEAD only");
}
// Manifest identity: name, display, icons with sizes (147)
assert.strictEqual(manifest.start_url,"/owner");
assert.strictEqual(manifest.id,"/owner");
assert.strictEqual(manifest.scope,"/");
assert.strictEqual(manifest.name,"TheBetCeo ⭐ Admin");
assert.strictEqual(manifest.short_name,"TheBetCeo ⭐ Admin");
assert.strictEqual(manifest.display,"standalone");
assert.deepStrictEqual(manifest.icons.map(i=>i.sizes).sort(),
  ["192x192","512x512","512x512"],"admin icon sizes");
assert.ok(manifest.icons.every(i=>i.type==="image/png"&&i.src.startsWith("/icons/")));
// Round-2 issue 149: manifest icon sizes are FETCHED from the real
// icon handler and the served PNG IHDR dimensions asserted exactly —
// a 32px payload served as 192/512 fails here. Owner + normal
// manifests, maskable included, plus ETag/304 and unknown-size 404.
for(const [name,man] of [["owner",manifest],["normal",normal]]){
  assert.ok(man.icons.length>=2,name+" manifest has icons");
  for(const file of man.icons){
    // The plain file is the same picture as the old address, which installed phones still ask.
    const size=file.src.match(/^\/icons\/(\w+)\.png$/)[1],entry={...file,src:"/api/icon?size="+size};
    const [w,h]=entry.sizes.split("x").map(Number);
    const res=await icon({request:new Request("https://x"+entry.src)});
    assert.strictEqual(res.status,200,name+" icon "+entry.src+" served");
    assert.strictEqual(res.headers.get("content-type"),"image/png",
      name+" icon "+entry.sizes+" content-type");
    assert.strictEqual(res.headers.get("cache-control"),
      "public, max-age=604800",name+" icon cache-control exact");
    assert.strictEqual(res.headers.get("x-content-type-options"),"nosniff");
    const etag=res.headers.get("etag");
    assert.ok(etag&&etag.startsWith('"icon-'),name+" icon etag present");
    const bytes=new Uint8Array(await res.arrayBuffer());
    assert.deepStrictEqual([...bytes.slice(0,8)],
      [0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a],
      name+" icon "+entry.sizes+" is a real PNG");
    assert.ok(readFileSync(new URL("../icons/"+size+".png",import.meta.url)).equals(Buffer.from(bytes)),size+": file and old address give the same picture");
    assert.strictEqual(new TextDecoder().decode(bytes.slice(12,16)),"IHDR");
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    assert.strictEqual(view.getUint32(16),w,
      name+" icon IHDR width exact "+w+" (purpose "+(entry.purpose||"any")+")");
    assert.strictEqual(view.getUint32(20),h,
      name+" icon IHDR height exact "+h);
    const cached=await icon({request:new Request("https://x"+entry.src,
      {headers:{"if-none-match":etag}})});
    assert.strictEqual(cached.status,304,name+" icon revalidates with ETag");
  }
}
{
  const res=await icon({request:new Request("https://x/api/icon?size=999")});
  assert.strictEqual(res.status,404,"unknown icon size is a real 404");
  assert.strictEqual(res.headers.get("cache-control"),"no-store");
}
assert.strictEqual(normal.start_url,"/");
assert.notStrictEqual(normal.id,manifest.id,"owner app distinct from normal app");
assert.notStrictEqual(normal.name,manifest.name);
// Install pages: owner never redirects away, admin forwards to /owner
assert.doesNotMatch(owner,/location\.replace/,"owner install page never redirects");
assert.match(owner,/href="\/owner"/);
assert.match(admin,/location\.replace\("\/owner"/);
// README link + install steps (domain derived, never hardcoded: 167)
const readme=readPage("README.md");
assert.ok(readme.includes(siteDomain()+"/owner"),
  "README carries the owner link on the real domain");
assert.match(readme,/delete any old TheBetCeo icon/i);
console.log("owner-link.test.mjs OK");
