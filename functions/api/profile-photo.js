// /api/profile-photo — private profile picture. Phone resizes to 512px JPEG
// before upload; server re-checks type/size/magic. Stored in D1, served ONLY
// with the owner's credential. Issue 118: the FIRST upload also needs an
// ownership proof (premium proof code / task claim) so a stranger cannot
// squat a victim's number and lock the real owner out forever; Diana can
// reset with the send-secret header (new token issued). Credentials are
// accepted identically on read and upload (headers x-photo-token,
// x-proof-code, x-task-claim, or form fields photoToken/proofCode/claim).
// Never listed, never in the downloaded vCard.
import {normalizePhone,ensureTables} from "./contacts.js";
import {rateLimited,sha256} from "./security.js";
import {secretMatches} from "./send-push.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export const MAX_PHOTO_BYTES=400*1024;
function magic(bytes){
  if(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return "image/jpeg";
  if(bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47)return "image/png";
  if(String.fromCharCode(...bytes.slice(0,4))==="RIFF"&&String.fromCharCode(...bytes.slice(8,12))==="WEBP")return "image/webp";
  return null;
}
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
async function ensure(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS profile_photos (
    phone TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL,
    token_hash TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
}
// One credential check for read + first upload + change.
async function isOwner(env,phone,creds,existing){
  if(creds.photoToken&&existing&&await sha256(creds.photoToken)===existing.token_hash)return true;
  if(creds.proofCode){try{
    if(await env.DB.prepare("SELECT code FROM premium_codes WHERE used_by=? AND code=?")
      .bind(phone,creds.proofCode).first())return true;
  }catch(e){}}
  if(creds.claim){try{
    const s=await env.DB.prepare("SELECT claim_hash FROM task_submissions WHERE phone=? ORDER BY id DESC LIMIT 1")
      .bind(phone).first();
    if(s?.claim_hash&&await sha256(creds.claim)===s.claim_hash)return true;
  }catch(e){}}
  return false;
}
const credsFrom=(request,form)=>({
  photoToken:request.headers.get("x-photo-token")||form?.get("photoToken")||"",
  proofCode:request.headers.get("x-proof-code")||form?.get("proofCode")||form?.get("proof")||"",
  claim:request.headers.get("x-task-claim")||form?.get("claim")||"",
});
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  try{
    await ensureTables(env.DB);await ensure(env.DB);
    if(request.method==="GET"){
      const phone=normalizePhone(new URL(request.url).searchParams.get("phone")||"");
      if(!phone)return json({error:"private"},401);
      const row=await env.DB.prepare("SELECT mime,data,token_hash FROM profile_photos WHERE phone=?").bind(phone).first();
      if(!row)return json({error:"no picture"},404);
      if(!(await isOwner(env,phone,credsFrom(request),row)))return json({error:"private"},401);
      const bytes=storedBytes(row.data);
      if(!bytes.length||!magic(bytes))return json({error:"picture unreadable"},410);
      return new Response(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),
        {headers:{"content-type":magic(bytes),"cache-control":"private, no-store","x-content-type-options":"nosniff"}});
    }
    if(request.method!=="POST")return json({error:"method not allowed"},405);
    if(await rateLimited(env,request,"profile-photo",20,3600))
      return json({error:"Too many picture uploads. Try again later."},429);
    let form;try{form=await request.formData();}catch{return json({error:"choose a picture"},400);}
    const phone=normalizePhone(form.get("phone"));
    if(!phone)return json({error:"Enter your WhatsApp number first."},400);
    const file=form.get("photo");
    if(!file||typeof file==="string"||!file.size)return json({error:"Choose a picture."},400);
    if(file.size>MAX_PHOTO_BYTES)return json({error:"Picture too big after resizing. Try another photo."},413);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const mime=magic(bytes);
    if(!mime)return json({error:"Only a real photo (JPG, PNG or WebP)."},415);
    const data=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
    const creds=credsFrom(request,form);
    const adminReset=await secretMatches(request.headers.get("x-send-secret"),env.SEND_SECRET);
    const existing=await env.DB.prepare("SELECT token_hash FROM profile_photos WHERE phone=?").bind(phone).first();
    if(existing){
      if(!adminReset&&!(await isOwner(env,phone,creds,existing)))
        return json({error:"This number already has a picture. Change it from the phone that added it, or message TheBetCeo on WhatsApp to reset it."},403);
      if(adminReset){ // Diana reset: replace picture AND rotate the token
        const newToken=[...crypto.getRandomValues(new Uint8Array(24))].map(x=>x.toString(16).padStart(2,"0")).join("");
        await env.DB.prepare("UPDATE profile_photos SET mime=?,data=?,token_hash=?,updated_at=datetime('now') WHERE phone=?")
          .bind(mime,data,await sha256(newToken),phone).run();
        return json({ok:true,token:newToken,message:"Picture saved ✅"});
      }
      await env.DB.prepare("UPDATE profile_photos SET mime=?,data=?,updated_at=datetime('now') WHERE phone=?")
        .bind(mime,data,phone).run();
      return json({ok:true,token:null,message:"Picture saved ✅"});
    }
    // Issue 118: first upload needs ownership proof (or Diana's reset).
    if(!adminReset&&!(await isOwner(env,phone,creds,null)))
      return json({error:"proof required",
        message:"Get verified first (Premium ⭐ or earn it free by task), open your profile page on this phone, then add your picture."},403);
    const newToken=[...crypto.getRandomValues(new Uint8Array(24))].map(x=>x.toString(16).padStart(2,"0")).join("");
    // Issue 119: concurrent first uploads never 500 — the loser re-reads
    // and either updates as the proven owner or gets clear 409 guidance.
    const ins=await env.DB.prepare(
      "INSERT INTO profile_photos (phone,mime,data,token_hash) VALUES (?,?,?,?) ON CONFLICT(phone) DO NOTHING")
      .bind(phone,mime,data,await sha256(newToken)).run();
    if(ins.meta?.changes)return json({ok:true,token:newToken,message:"Picture saved ✅"},201);
    const raced=await env.DB.prepare("SELECT token_hash FROM profile_photos WHERE phone=?").bind(phone).first();
    if(adminReset||await isOwner(env,phone,creds,raced)){
      await env.DB.prepare("UPDATE profile_photos SET mime=?,data=?,updated_at=datetime('now') WHERE phone=?")
        .bind(mime,data,phone).run();
      return json({ok:true,token:null,message:"Picture saved ✅"});
    }
    return json({error:"This number already has a picture. Change it from the phone that added it, or message TheBetCeo on WhatsApp to reset it."},409);
  }catch(e){return json({error:"server error"},500);}
}
