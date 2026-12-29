// The Android app file (owner 2026-12-29). It is kept in the private storage
// (R2), never in the public repository. The owner puts it in from the Admin.
//  GET  /api/android-app              -> what is stored, for the Admin
//  POST /api/android-app              -> the file itself: a new version
//  POST /api/android-app?public=1|0   -> open to everybody, or closed again
// /app/thebetceo.apk and /app-version.json (functions/_middleware.js) answer
// 404 to everybody but the Admin until the owner opens it. Both open together,
// because the app asks the second one whether there is a newer version.
import {sha256,isSignedAdminSessionToken,adminSession} from "./security.js";
import {ensureOnce} from "./ensure-cache.js";
export const APP_PACKAGE="com.thebetceo.vcf";
// The same as in /.well-known/assetlinks.json: only an app signed with this key
// opens the site as an app, and only it can go over an app that is on a phone.
export const APP_KEY="9989f916f58be74ebcbb6befcd5e7381a686bd3126f2a94aff10b44ad3165216";
const FILE="android-app/thebetceo.apk",MAX=30*1024*1024;
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const ready=new WeakMap();
const ensure=db=>ensureOnce(ready,db,d=>d.prepare("CREATE TABLE IF NOT EXISTS android_app (id INTEGER PRIMARY KEY CHECK(id=1), version_code INTEGER NOT NULL, version_name TEXT NOT NULL, size INTEGER NOT NULL, uploaded_at TEXT NOT NULL DEFAULT (datetime('now')), public INTEGER NOT NULL DEFAULT 0)").run());
const stored=async env=>{await ensure(env.DB);return env.DB.prepare("SELECT version_code,version_name,size,uploaded_at,public FROM android_app WHERE id=1").first();};
const view=r=>r?{stored:true,versionCode:r.version_code,versionName:r.version_name,size:r.size,uploadedAt:r.uploaded_at,public:!!r.public}:{stored:false,public:false};

async function adminToken(env,request){
  const token=request.headers.get("x-admin-token")||"";
  if(!/^[0-9a-f]{64}$/.test(token))return false;
  if(await isSignedAdminSessionToken(env,token))return true;
  try{
    const row=await env.DB.prepare("SELECT expires_at FROM admin_sessions WHERE token_hash=?").bind(await sha256(token)).first();
    return !!row&&new Date(String(row.expires_at).replace(" ","T")+"Z")>new Date();
  }catch(e){return false;}
}

// ---- What is in the file: package, version and the key it was signed with ----
const hex=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b))].map(x=>x.toString(16).padStart(2,"0")).join("");
export async function readApk(bytes){
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),u16=o=>v.getUint16(o,true),u32=o=>v.getUint32(o,true),text=new TextDecoder();
  let end=bytes.length-22;const stop=Math.max(0,end-65535);
  while(end>=stop&&u32(end)!==0x06054b50)end--;
  if(end<stop)throw new Error("no zip");
  const dir=u32(end+16);let manifest=null;
  for(let p=dir,i=0,n=u16(end+10);i<n;i++){
    if(u32(p)!==0x02014b50)throw new Error("broken zip");
    const name=text.decode(bytes.subarray(p+46,p+46+u16(p+28)));
    if(name==="AndroidManifest.xml"){
      const at=u32(p+42),from=at+30+u16(at+26)+u16(at+28),part=bytes.subarray(from,from+u32(p+20));
      if(u32(p+24)>2000000)throw new Error("manifest too big");
      manifest=u16(p+10)===0?part:new Uint8Array(await new Response(new Blob([part]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
      break;
    }
    p+=46+u16(p+28)+u16(p+30)+u16(p+32);
  }
  if(!manifest)throw new Error("no manifest");
  return {...readManifest(manifest),keys:await signers(bytes,v,dir)};
}
function readManifest(b){
  const v=new DataView(b.buffer,b.byteOffset,b.byteLength),u16=o=>v.getUint16(o,true),u32=o=>v.getUint32(o,true);
  const words=[];let ids=[];const out={package:"",versionCode:0,versionName:""};
  for(let p=u16(2);p+8<=b.length;p+=u32(p+4)){
    const type=u16(p),head=u16(p+2);if(u32(p+4)<8)throw new Error("broken manifest");
    if(type===1){ // the words
      const n=u32(p+8),utf8=!!(u32(p+16)&256),base=p+u32(p+20);
      for(let i=0;i<n;i++){let o=base+u32(p+head+4*i);
        if(utf8){o+=b[o]&128?2:1;let len=b[o++];if(len&128)len=(len&127)<<8|b[o++];words.push(new TextDecoder().decode(b.subarray(o,o+len)));}
        else{let len=u16(o);o+=2;if(len&32768){len=(len&32767)<<16|u16(o);o+=2;}words.push(new TextDecoder("utf-16le").decode(b.subarray(o,o+2*len)));}
      }
    }else if(type===0x180){ids=[];for(let o=p+head;o<p+u32(p+4);o+=4)ids.push(u32(o));}
    else if(type===0x102){ // the first element is <manifest>
      const e=p+head,first=e+u16(e+8),size=u16(e+10);
      for(let i=0,n=u16(e+12);i<n;i++){const a=first+i*size,key=u32(a+4),raw=u32(a+8),val=u32(a+16);
        if(ids[key]===0x0101021b)out.versionCode=val;
        else if(ids[key]===0x0101021c)out.versionName=words[raw!==0xffffffff?raw:val]||"";
        else if(words[key]==="package")out.package=words[raw!==0xffffffff?raw:val]||"";}
      return out;
    }
  }
  throw new Error("no manifest element");
}
// The certificates in the signing block (scheme 2 and 3). The phone checks the
// signature itself; here only: is it the owner's key?
async function signers(b,v,dir){
  const u32=o=>v.getUint32(o,true),keys=new Set();
  if(dir<32||new TextDecoder().decode(b.subarray(dir-16,dir))!=="APK Sig Block 42")return [];
  const from=dir-8-Number(v.getBigUint64(dir-24,true));if(from<0)return [];
  for(let p=from+8;p<dir-24;){
    const len=Number(v.getBigUint64(p,true)),id=u32(p+8);
    if(id===0x7109871a||id===0xf05368c0)
      for(let s=p+16,all=s+u32(p+12);s<all;s+=4+u32(s)){
        const data=s+8,certs=data+4+u32(data),one=certs+8; // digests, then certificates
        keys.add(await hex(b.subarray(one,one+u32(certs+4))));}
    p+=8+len;
  }
  return [...keys];
}

// ---- /app/thebetceo.apk and /app-version.json ----
const none=()=>new Response("Not found",{status:404,headers:{"content-type":"text/plain; charset=utf-8","cache-control":"no-store","x-robots-tag":"noindex, nofollow"}});
export async function serveApp({request,env},version){
  if(!env.DB||!["GET","HEAD"].includes(request.method))return none();
  try{
    const row=await stored(env);
    if(!row||(!row.public&&!(await adminToken(env,request))&&!(await adminSession(env,request))))return none();
    if(version)return json({versionCode:row.version_code,versionName:row.version_name,apk:"/app/thebetceo.apk"});
    const file=await env.CONTACTS_R2?.get(FILE);if(!file)return none();
    return new Response(request.method==="HEAD"?null:file.body,{headers:{"content-type":"application/vnd.android.package-archive","content-length":String(row.size),
      "content-disposition":'attachment; filename="TheBetCeo.apk"',"cache-control":"no-store","x-content-type-options":"nosniff","x-robots-tag":"noindex, nofollow"}});
  }catch(e){console.error("android app",e&&e.message);return none();}
}

export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  try{
    if(!(await adminToken(env,request)))return json({error:"Unlock the Admin with your PIN first."},401);
    if(request.method==="GET")return json(view(await stored(env)));
    if(request.method!=="POST")return json({error:"method not allowed"},405);
    const open=new URL(request.url).searchParams.get("public"),now=await stored(env);
    if(open!==null){
      if(!["0","1"].includes(open))return json({error:"bad choice"},400);
      if(!now)return json({error:"Put the app file in first."},409);
      await env.DB.prepare("UPDATE android_app SET public=? WHERE id=1").bind(+open).run();
      return json(view(await stored(env)));
    }
    if(!env.CONTACTS_R2)return json({error:"The private storage is not connected."},503);
    if(Number(request.headers.get("content-length")||0)>MAX)return json({error:"This file is too big (30 MB at most)."},413);
    const bytes=new Uint8Array(await request.arrayBuffer());
    if(bytes.length>MAX)return json({error:"This file is too big (30 MB at most)."},413);
    let app;try{app=await readApk(bytes);}catch(e){return json({error:"This is not an Android app file (.apk)."},415);}
    if(app.package!==APP_PACKAGE)return json({error:"This is another app, not TheBetCeo."},415);
    if(app.keys.length!==1||app.keys[0]!==APP_KEY)return json({error:"This app is signed with another key. It can not go over the app people have, and the site would not open inside it as an app. Sign it again with the key of the owner."},409);
    if(!(app.versionCode>0))return json({error:"This app has no version number."},415);
    if(now&&app.versionCode<now.version_code)return json({error:"This is an older version ("+app.versionName+") than the one here ("+now.version_name+")."},409);
    await env.CONTACTS_R2.put(FILE,bytes,{httpMetadata:{contentType:"application/vnd.android.package-archive"}});
    await env.DB.prepare("INSERT INTO android_app (id,version_code,version_name,size) VALUES (1,?,?,?) ON CONFLICT(id) DO UPDATE SET version_code=excluded.version_code,version_name=excluded.version_name,size=excluded.size,uploaded_at=datetime('now')")
      .bind(app.versionCode,app.versionName.slice(0,30),bytes.length).run();
    return json(view(await stored(env)));
  }catch(e){console.error("android app",e);return json({error:"server error"},500);}
}
