// /api/task — earn Premium ⭐ free by task: post TheBetCeo on WhatsApp status
// or in a group chat, upload a short screen-record proof. TheBetCeo reviews each
// one in admin; approve = Premium forever + verified ✅ badge (automatic in
// the vCard) + a proof code shown only to the uploader (claim token).
// Proof video is private: R2 bucket binding PROOFS if bound, else chunked
// D1 blobs. Never public. Deleted after TheBetCeo decides.
import {normalizePhone,ensureTables,isPremium} from "./contacts.js";
import {rateLimited,writeGuard} from "./security.js";
import {VERIFIED_MESSAGE} from "./verified.js";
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
  // Additive: proof-deletion state so a failed delete is visible and
  // retryable instead of silently retaining the private video (Issue 90).
  try{await db.prepare("ALTER TABLE task_submissions ADD COLUMN proof_deleted INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  try{await db.prepare("ALTER TABLE task_submissions ADD COLUMN proof_delete_error TEXT").run();}catch(e){}
  // One pending proof per phone, enforced by the DB itself so two
  // concurrent uploads cannot both pass the check (Issue 96). If legacy
  // duplicates ever block index creation, the pre-check still applies.
  try{await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_task_one_pending ON task_submissions(phone) WHERE status='pending'").run();}catch(e){}
}
function magicOk(bytes,ext){
  if(ext==="webm")return bytes.length>4&&bytes[0]===0x1a&&bytes[1]===0x45&&bytes[2]===0xdf&&bytes[3]===0xa3;
  // mp4/mov/m4v: sane box size + ftyp at offset 4 + known brand family,
  // not just the 4 magic letters in crafted bytes (Issue 103).
  if(bytes.length<16)return false;
  const boxSize=(bytes[0]<<24|bytes[1]<<16|bytes[2]<<8|bytes[3])>>>0;
  if(boxSize<8||boxSize>bytes.length)return false;
  if(String.fromCharCode(...bytes.slice(4,8))!=="ftyp")return false;
  const brand=String.fromCharCode(...bytes.slice(8,12));
  return /^(isom|iso2|iso5|iso6|avc1|mp41|mp42|M4V |M4VP|dash|qt  |3gp|3g2|heic|heix|mmp4|MSNV)/.test(brand);
}
// Delete the private proof and REPORT the outcome (Issue 90): callers
// record proof_deleted/proof_delete_error and surface failures in admin
// with a retry, instead of swallowing R2/D1 errors.
export async function deleteProof(env,sub){
  const errors=[];
  if(sub.storage==="r2"&&sub.r2_key){
    if(!env.PROOFS)errors.push("r2 not bound");
    else{try{await env.PROOFS.delete(sub.r2_key);}catch(e){errors.push("r2 delete failed");}}
  }
  try{await env.DB.prepare("DELETE FROM task_chunks WHERE sub_id=?").bind(sub.id).run();}
  catch(e){errors.push("chunk delete failed");}
  const ok=errors.length===0;
  try{await env.DB.prepare("UPDATE task_submissions SET proof_deleted=?,proof_delete_error=? WHERE id=?")
    .bind(ok?1:0,ok?null:errors.join("; "),sub.id).run();}catch(e){}
  return {ok,error:ok?null:errors.join("; ")};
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
        try{await env.DB.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
        const row=await env.DB.prepare("SELECT code FROM premium_codes WHERE used_by=? AND COALESCE(revoked,0)=0 LIMIT 1").bind(phone).first().catch(()=>null);
        proofCode=row?.code||null;
      }
      // Task details only for the claim holder (Issue 95): knowing a
      // number must not reveal their task status/kind/timing. Profile
      // basics stay because the member's own profile page reads them
      // here (name/state are already in the downloadable contact list;
      // method renders as "Activated by TheBetCeo").
      return json({premium,status:mine||premium?sub.status:"none",
        kind:mine?sub.kind:null,submittedAt:mine?sub.created_at:null,profile,
        verified:premium,message:premium?VERIFIED_MESSAGE:null,
        badge:premium?"✅ Verified — ✅ shows after your name in every downloaded file":null,proofCode});
    }
    if(request.method!=="POST")return json({error:"method not allowed"},405);
    const paused=await writeGuard(env,"task");if(paused)return json({error:paused},403);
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
    // Key generated BEFORE the row exists and stored in the row itself,
    // so a later failure can always clean the exact object up — no
    // orphaned private video with no row pointing at it (Issue 90).
    const key=storage==="r2"?`task-proof/${claimHash.slice(0,32)}.${ext}`:null;
    let id=null;
    try{
      const ins=await env.DB.prepare(
        "INSERT INTO task_submissions (phone,kind,mime,size,storage,r2_key,claim_hash) VALUES (?,?,?,?,?,?,?)")
        .bind(phone,kind,String(file.type).toLowerCase(),file.size,storage,key,claimHash).run();
      id=ins.meta?.last_row_id;
    }catch(e){
      // Unique one-pending index lost the race (Issue 96).
      if(/UNIQUE|constraint/i.test(String(e?.message||e)))
        return json({error:"Your proof is already waiting for review ⏳ TheBetCeo will check it — no need to upload again."},409);
      throw e;
    }
    try{
      if(storage==="r2"){
        await env.PROOFS.put(key,bytes,{httpMetadata:{contentType:String(file.type).toLowerCase()}});
      }else{
        const CH=500000,stmts=[];
        for(let i=0,idx=0;i<bytes.length;i+=CH,idx++)
          stmts.push(env.DB.prepare("INSERT INTO task_chunks (sub_id,idx,data) VALUES (?,?,?)").bind(id,idx,bytes.slice(i,i+CH)));
        await env.DB.batch(stmts);
      }
    }catch(e){
      if(key&&env.PROOFS)await env.PROOFS.delete(key).catch(()=>{});
      await env.DB.prepare("DELETE FROM task_submissions WHERE id=?").bind(id).run().catch(()=>{});
      await env.DB.prepare("DELETE FROM task_chunks WHERE sub_id=?").bind(id).run().catch(()=>{});
      return json({error:"Upload failed, try again."},500);
    }
    // Best-effort (Issue 86): the claim token must reach the uploader
    // even if the owner notification fails.
    try{await notifyOwner(env,{key:`task-new:${id}`,
      body:"New earn-by-task proof 🎬\nWatch it in Admin and approve or reject.",url:"/owner"});}catch(e){}
    return json({ok:true,status:"pending",claim,
      message:"Proof received ⏳ TheBetCeo will review it. If approved, Premium ⭐ + verified ✅ badge start automatically — come back here and tap Check my task."},201);
  }catch(e){return json({error:"server error"},500);}
}
