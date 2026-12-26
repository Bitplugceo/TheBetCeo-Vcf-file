// /api/profile-photo — private profile picture. Phone resizes to 512px JPEG
// before upload; server re-checks type/size/magic. Stored in D1, served ONLY
// with the owner's photo token (issued on first upload, kept on their phone).
// Never listed, never in the downloaded vCard.
import {normalizePhone,ensureTables} from "./contacts.js";
import {rateLimited,sha256} from "./security.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export const MAX_PHOTO_BYTES=400*1024;
function magic(bytes){
  if(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return "image/jpeg";
  if(bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47)return "image/png";
  if(String.fromCharCode(...bytes.slice(0,4))==="RIFF"&&String.fromCharCode(...bytes.slice(8,12))==="WEBP")return "image/webp";
  return null;
}
async function ensure(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS profile_photos (
    phone TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL,
    token_hash TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
}
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  try{
    await ensureTables(env.DB);await ensure(env.DB);
    const token=request.headers.get("x-photo-token")||"";
    if(request.method==="GET"){
      const phone=normalizePhone(new URL(request.url).searchParams.get("phone")||"");
      if(!phone||!token)return json({error:"private"},401);
      const row=await env.DB.prepare("SELECT mime,data,token_hash FROM profile_photos WHERE phone=?").bind(phone).first();
      if(!row||await sha256(token)!==row.token_hash)return json({error:"private"},401);
      return new Response(row.data,{headers:{"content-type":row.mime,"cache-control":"private, no-store","x-content-type-options":"nosniff"}});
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
    const existing=await env.DB.prepare("SELECT token_hash FROM profile_photos WHERE phone=?").bind(phone).first();
    let newToken=null;
    if(existing){
      if(!token||await sha256(token)!==existing.token_hash)
        return json({error:"This number already has a picture. Change it from the phone that added it."},403);
      await env.DB.prepare("UPDATE profile_photos SET mime=?,data=?,updated_at=datetime('now') WHERE phone=?")
        .bind(mime,bytes,phone).run();
    }else{
      newToken=[...crypto.getRandomValues(new Uint8Array(24))].map(x=>x.toString(16).padStart(2,"0")).join("");
      await env.DB.prepare("INSERT INTO profile_photos (phone,mime,data,token_hash) VALUES (?,?,?,?)")
        .bind(phone,mime,bytes,await sha256(newToken)).run();
    }
    return json({ok:true,token:newToken,message:"Picture saved ✅"},existing?200:201);
  }catch(e){return json({error:"server error"},500);}
}
