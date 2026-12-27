// /api/profile-photo — private profile picture. Phone resizes to 512px JPEG
// before upload; server re-checks type/size/magic. Stored in D1.
// LOCKED: upload/change is automatic for a logged-in person, no proof
// prompt. Only the phone logged in with the number (/api/account; the
// owner: Admin login) can see or change its picture. One exception (owner
// 2026-12-27): the Premium of the day is shown to everybody who is logged in,
// that one day. Never in the downloaded vCard.
import {normalizePhone,ensureTables} from "./contacts.js";
import {rateLimited} from "./security.js";
import {secretMatches} from "./send-push.js";
import {loggedIn,NEED_LOGIN,phoneOfToken,presentedTokens} from "./device-token.js";
import {isToday} from "./member.js";
import {ensureOnce} from "./ensure-cache.js";
const OWNER="+2347069260719";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export const MAX_PHOTO_BYTES=400*1024;
// Round-2 issue 109: magic bytes alone accepted a 3-byte "photo". Validate
// real structure + dimensions + terminator for JPEG/PNG/WebP (shared with
// sponsored ad pictures) so truncated/polyglot files are 415, while real
// phone JPEG/PNG/WebP (resized client-side) still pass.
const u16be=(b,i)=>(b[i]<<8)|b[i+1];
const u32be=(b,i)=>((b[i]<<24)|(b[i+1]<<16)|(b[i+2]<<8)|b[i+3])>>>0;
const u32le=(b,i)=>(b[i]|(b[i+1]<<8)|(b[i+2]<<16)|(b[i+3]<<24))>>>0;
const CRC_TABLE=(()=>{const t=[];for(let n=0;n<256;n++){let c=n;
  for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
function crc32(b,start,end){let c=0xffffffff;
  for(let i=start;i<end;i++)c=CRC_TABLE[(c^b[i])&255]^(c>>>8);return (c^0xffffffff)>>>0;}
function validJpeg(b){
  if(b.length<20||b[0]!==0xff||b[1]!==0xd8)return false;
  if(b[b.length-2]!==0xff||b[b.length-1]!==0xd9)return false; // EOI terminator
  let i=2,sawSof=false,sawSos=false;
  while(i<b.length-1){
    if(b[i]!==0xff)return false;
    let marker=b[i+1];
    while(marker===0xff){i++;if(i>=b.length-1)return false;marker=b[i+1];} // fill bytes
    if(marker===0xd9)return sawSof&&sawSos&&i===b.length-2;
    if(marker===0x01||(marker>=0xd0&&marker<=0xd7)){i+=2;continue;} // standalone
    if(i+4>b.length)return false;
    const len=u16be(b,i+2);
    if(len<2||i+2+len>b.length)return false;
    if([0xc0,0xc1,0xc2].includes(marker)){ // SOF0/1/2: precision,h,w
      if(len<7)return false;
      const h=u16be(b,i+5),w=u16be(b,i+7);
      if(!w||!h)return false;sawSof=true;
    }
    if(marker===0xda){ // SOS: entropy data runs to EOI (FF00 escaped, RSTn inline)
      sawSos=true;
      let j=i+2+len;
      while(j<b.length-1){
        if(b[j]!==0xff){j++;continue;}
        const m=b[j+1];
        if(m===0x00||(m>=0xd0&&m<=0xd7)){j+=2;continue;}
        break;
      }
      i=j;continue;
    }
    i+=2+len;
  }
  return false;
}
function validPng(b){
  const sig=[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a];
  if(b.length<45||sig.some((v,i)=>b[i]!==v))return false;
  let i=8,sawIhdr=false,sawIdat=false;
  while(i+12<=b.length){
    const len=u32be(b,i),type=String.fromCharCode(b[i+4],b[i+5],b[i+6],b[i+7]);
    if(i+12+len>b.length)return false;
    if(crc32(b,i+4,i+8+len)!==u32be(b,i+8+len))return false;
    if(!sawIhdr&&type!=="IHDR")return false;
    if(type==="IHDR"){
      if(sawIhdr||len!==13)return false;
      if(!u32be(b,i+8)||!u32be(b,i+12))return false; // width/height > 0
      sawIhdr=true;
    }
    if(type==="IDAT")sawIdat=true;
    if(type==="IEND")return sawIhdr&&sawIdat&&len===0&&i+12===b.length;
    i+=12+len;
  }
  return false;
}
function validWebp(b){
  if(b.length<21)return false;
  const tag=(i,n)=>String.fromCharCode(...b.slice(i,i+n));
  if(tag(0,4)!=="RIFF"||tag(8,4)!=="WEBP")return false;
  if(u32le(b,4)!==b.length-8)return false; // RIFF size must match exactly
  const kind=tag(12,4),chunkSize=u32le(b,16);
  if(20+chunkSize>b.length)return false;
  if(kind==="VP8L"){
    if(chunkSize<5||b[20]!==0x2f)return false;
    const bits=u32le(b,21);
    return ((bits&0x3fff)+1)>0&&(((bits>>14)&0x3fff)+1)>0;
  }
  if(kind==="VP8 "){
    if(chunkSize<10||b[23]!==0x9d||b[24]!==0x01||b[25]!==0x2a)return false;
    const w=(b[26]|(b[27]<<8))&0x3fff,h=(b[28]|(b[29]<<8))&0x3fff;
    return w>0&&h>0;
  }
  if(kind==="VP8X"){
    if(chunkSize<10)return false;
    const w=(b[24]|(b[25]<<8)|(b[26]<<16))+1,h=(b[27]|(b[28]<<8)|(b[29]<<16))+1;
    return w>0&&h>0;
  }
  return false;
}
export function validateImageBytes(bytes){
  const b=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes||[]);
  if(validJpeg(b))return "image/jpeg";
  if(validPng(b))return "image/png";
  if(validWebp(b))return "image/webp";
  return null;
}
const magic=validateImageBytes;
// D1 BLOBs can come back as ArrayBuffer; older rows bound as Uint8Array may
// return as array/JSON text. Normalise every shape back to real image bytes
// so a stored picture is restored, never served broken/empty.
export function storedBytes(data){
  if(!data)return new Uint8Array();
  if(data instanceof ArrayBuffer)return new Uint8Array(data);
  if(ArrayBuffer.isView(data))return new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
  if(Array.isArray(data))return Uint8Array.from(data);
  if(typeof data==="string"){
    try{const j=JSON.parse(data);if(Array.isArray(j))return Uint8Array.from(j);
      if(j&&Array.isArray(j.data))return Uint8Array.from(j.data);}catch(e){}
    try{const bin=atob(data);return Uint8Array.from(bin,c=>c.charCodeAt(0));}catch(e){}
    return Uint8Array.from(data,c=>c.charCodeAt(0)&255);
  }
  if(Array.isArray(data.data))return Uint8Array.from(data.data);
  return new Uint8Array();
}
const photoEnsured=new WeakMap();
function ensure(db){
  return ensureOnce(photoEnsured,db,async()=>{
      await db.prepare(`CREATE TABLE IF NOT EXISTS profile_photos (
        phone TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL,
        token_hash TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
      await db.prepare(`CREATE TABLE IF NOT EXISTS profile_photos_backup (
        phone TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL,
        token_hash TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
  });
}
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  try{
    await ensureTables(env.DB);await ensure(env.DB);
    if(request.method==="GET"){
      const phone=normalizePhone(new URL(request.url).searchParams.get("phone")||"");
      const mine=await loggedIn(env.DB,request,phone);
      const today=!mine&&!!phone&&!!(await phoneOfToken(env.DB,presentedTokens(request)))&&await isToday(env,phone);
      if(!mine&&!today)return json(NEED_LOGIN,401);
      const row=await env.DB.prepare("SELECT mime,data FROM profile_photos WHERE phone=?").bind(phone).first();
      if(!row)return json({error:"no picture"},404);
      const bytes=storedBytes(row.data);
      if(!bytes.length||!magic(bytes))return json({error:"picture unreadable"},410);
      return new Response(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),
        {headers:{"content-type":magic(bytes),"cache-control":today?"private, max-age=3600":"private, no-store","x-content-type-options":"nosniff"}});
    }
    if(request.method!=="POST")return json({error:"method not allowed"},405);
    if(await rateLimited(env,request,"profile-photo",20,3600))
      return json({error:"Too many picture uploads. Try again later."},429);
    let form;try{form=await request.formData();}catch{return json({error:"choose a picture"},400);}
    const phone=normalizePhone(form.get("phone"));
    if(!phone)return json({error:"Enter your WhatsApp number first."},400);
    const adminReset=await secretMatches(request.headers.get("x-send-secret"),env.SEND_SECRET);
    if(!adminReset&&!(await loggedIn(env.DB,request,phone,{deviceToken:form.get("deviceToken")})))return json(NEED_LOGIN,401);
    const file=form.get("photo");
    if(!file||typeof file==="string"||!file.size)return json({error:"Choose a picture."},400);
    if(file.size>MAX_PHOTO_BYTES)return json({error:"Picture too big after resizing. Try another photo."},413);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const mime=magic(bytes);
    if(!mime)return json({error:"Only a real photo (JPG, PNG or WebP)."},415);
    const data=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
    // One command, so two uploads at the same moment both end well.
    // (token_hash belongs to the time before the login; the column stays.)
    const saved=await env.DB.prepare(
      "INSERT INTO profile_photos (phone,mime,data,token_hash) VALUES (?,?,?,'') ON CONFLICT(phone) DO UPDATE SET mime=excluded.mime,data=excluded.data,token_hash='',updated_at=datetime('now') RETURNING phone")
      .bind(phone,mime,data).first();
    if(!saved)return json({error:"The picture was not saved. Try again."},500);
    return json({ok:true,message:"Picture saved ✅"});
  }catch(e){return json({error:"server error"},500);}
}
