// /api/task — earn Premium ⭐ free by task: post TheBetCeo on WhatsApp status
// or in a group chat, upload a short screen-record proof. TheBetCeo reviews each
// one in admin; approve = Premium forever + verified ✅ badge (automatic in
// the vCard) + a proof code shown only to the uploader (claim token).
// Proof video is private: R2 bucket binding PROOFS if bound, else chunked
// D1 blobs. Never public. Deleted after TheBetCeo decides.
import {normalizePhone,ensureTables,isPremium} from "./contacts.js";
import {rateLimited} from "./security.js";
import {VERIFIED_MESSAGE} from "./verified.js";
import {getSettings} from "./settings.js";
import {notifyOwner} from "./notify.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export const MAX_BYTES=15*1024*1024; // 15MB short screen record
const TYPES={"video/mp4":"mp4","video/quicktime":"mov","video/webm":"webm","video/x-m4v":"m4v"};
const enc=new TextEncoder();
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function sha(s){return hex(await crypto.subtle.digest("SHA-256",enc.encode(s)));}
export async function ensureTaskTables(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS task_submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, kind TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', mime TEXT, size INTEGER,
    storage TEXT, r2_key TEXT, claim_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)`).run();
  await db.prepare("CREATE TABLE IF NOT EXISTS task_chunks (sub_id INTEGER NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(sub_id,idx))").run();
}
function magicOk(bytes,ext){
  if(ext==="webm")return bytes[0]===0x1a&&bytes[1]===0x45&&bytes[2]===0xdf&&bytes[3]===0xa3;
  // mp4/mov/m4v: ....ftyp at offset 4
  return bytes.length>8&&String.fromCharCode(...bytes.slice(4,8))==="ftyp";
}
export async function deleteProof(env,sub){
  try{if(sub.storage==="r2"&&env.PROOFS&&sub.r2_key)await env.PROOFS.delete(sub.r2_key);}catch(e){}
  try{await env.DB.prepare("DELETE FROM task_chunks WHERE sub_id=?").bind(sub.id).run();}catch(e){}
}
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  try{
    await ensureTables(env.DB);await ensureTaskTables(env.DB);
    if(request.method==="GET"){ // status check: phone + claim token from upload
      const q=new URL(request.url).searchParams;
      const phone=normalizePhone(q.get("phone")||"");
      if(!phone)return json({error:"bad phone"},400);
      const premium=await isPremium(env.DB,phone);
      const prof=await env.DB.prepare("SELECT c.name,c.city,c.gender,p.method,p.activated_at FROM contacts c LEFT JOIN premium p ON p.phone=c.phone WHERE c.phone=?").bind(phone).first();
      const profile={name:prof?.name||null,phone,city:prof?.city||null,gender:prof?.gender||null,
        premium,verified:premium,method:prof?.method||null,since:prof?.activated_at||null,registered:!!prof};
      const sub=await env.DB.prepare("SELECT * FROM task_submissions WHERE phone=? ORDER BY id DESC LIMIT 1").bind(phone).first();
      if(!sub)return json({premium,verified:premium,status:premium?"approved":"none",profile,message:premium?VERIFIED_MESSAGE:null});
      const claim=q.get("claim")||"";
      const mine=claim&&sub.claim_hash&&await sha(claim)===sub.claim_hash;
      let proofCode=null;
      if(premium&&mine){
        const row=await env.DB.prepare("SELECT code FROM premium_codes WHERE used_by=? LIMIT 1").bind(phone).first().catch(()=>null);
        proofCode=row?.code||null;
      }
      return json({premium,status:sub.status,kind:sub.kind,submittedAt:sub.created_at,profile,
        verified:premium,message:premium?VERIFIED_MESSAGE:null,
        badge:premium?"✅ Verified — ✅ shows after your name in every downloaded file":null,proofCode});
    }
    if(request.method!=="POST")return json({error:"method not allowed"},405);
    const ss=await getSettings(env.DB);if(ss.maintenance||!ss.taskOpen)return json({error:"Earn-by-task is paused right now ⏸️"},403);
    if(await rateLimited(env,request,"task-upload",5,3600))
      return json({error:"Too many uploads from this connection. Try again later."},429);
    let form;try{form=await request.formData();}catch{return json({error:"upload the screen record file"},400);}
    const phone=normalizePhone(form.get("phone"));
    if(!phone)return json({error:"Enter your WhatsApp number first."},400);
    const kind=String(form.get("kind")||"");
    if(!["status","group"].includes(kind))return json({error:"Choose: posted on my status, or posted in a group chat."},400);
    if(await isPremium(env.DB,phone))return json({ok:true,premium:true,message:"Premium ⭐ already active on your number — verified ✅ badge is on."});
    const pending=await env.DB.prepare("SELECT id FROM task_submissions WHERE phone=? AND status='pending'").bind(phone).first();
    if(pending)return json({error:"Your proof is already waiting for review ⏳ TheBetCeo will check it — no need to upload again."},409);
    const file=form.get("proof");
    if(!file||typeof file==="string"||!file.size)return json({error:"Choose your screen-record proof video."},400);
    if(file.size>MAX_BYTES)return json({error:"Video too big (max 15MB). Record a shorter one — 10 to 20 seconds is enough."},413);
    const ext=TYPES[String(file.type||"").toLowerCase()];
    if(!ext)return json({error:"Only screen-record videos: MP4, MOV or WebM."},415);
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(bytes.length!==file.size||!magicOk(bytes,ext))return json({error:"That file is not a real video. Upload your screen recording."},415);
    const claim=hex(crypto.getRandomValues(new Uint8Array(24)));
    const claimHash=await sha(claim);
    const storage=env.PROOFS?"r2":"d1";
    const ins=await env.DB.prepare(
      "INSERT INTO task_submissions (phone,kind,mime,size,storage,claim_hash) VALUES (?,?,?,?,?,?)")
      .bind(phone,kind,file.type,file.size,storage,claimHash).run();
    const id=ins.meta?.last_row_id;
    try{
      if(storage==="r2"){
        const key=`task-proof/${id}-${claimHash.slice(0,16)}.${ext}`;
        await env.PROOFS.put(key,bytes,{httpMetadata:{contentType:file.type}});
        await env.DB.prepare("UPDATE task_submissions SET r2_key=? WHERE id=?").bind(key,id).run();
      }else{
        const CH=500000,stmts=[];
        for(let i=0,idx=0;i<bytes.length;i+=CH,idx++)
          stmts.push(env.DB.prepare("INSERT INTO task_chunks (sub_id,idx,data) VALUES (?,?,?)").bind(id,idx,bytes.slice(i,i+CH)));
        await env.DB.batch(stmts);
      }
    }catch(e){
      await env.DB.prepare("DELETE FROM task_submissions WHERE id=?").bind(id).run().catch(()=>{});
      await env.DB.prepare("DELETE FROM task_chunks WHERE sub_id=?").bind(id).run().catch(()=>{});
      return json({error:"Upload failed, try again."},500);
    }
    await notifyOwner(env,{key:`task-new:${id}`,
      body:"New earn-by-task proof 🎬\nWatch it in Admin and approve or reject.",url:"/owner"});
    return json({ok:true,status:"pending",claim,
      message:"Proof received ⏳ TheBetCeo will review it. If approved, Premium ⭐ + verified ✅ badge start automatically — come back here and tap Check my task."},201);
  }catch(e){return json({error:"server error"},500);}
}
