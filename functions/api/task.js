// /api/task — earn Premium ⭐ free by task: share the link to at
// least 2 WhatsApp group chats, upload a short screen-record proof. TheBetCeo reviews each
// one in admin; approve = Premium forever + verified ✅ badge (automatic in
// the vCard) + a proof code shown only to the uploader (claim token).
// Proof video is private: R2 bucket binding PROOFS if bound, else chunked
// D1 blobs. Never public. Deleted after TheBetCeo decides.
// Round-2 fixes: 92 proof is 'uploading' (invisible/undecidable) until its
// bytes are fully stored, then flips to 'pending' — admin can never decide
// a proof that is not there yet, and a decided proof never reappears;
// 93 real screen recordings accepted (MIME parameters/empty type, wider
// MP4 brands, largesize/zero boxes) and EBML stubs rejected (DocType +
// Segment required); 94 task status only for the claim holder, claim via
// x-task-claim header; 101 content-length precheck before form parsing.
import {normalizePhone,ensureTables,isPremium} from "./contacts.js";
import {rateLimited,writeGuard} from "./security.js";
import {VERIFIED_MESSAGE} from "./verified.js";
import {notifyOwner} from "./notify.js";
import {issueDeviceToken,deviceCookie,hasDeviceToken,deviceTokenFromCookie} from "./device-token.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export const MAX_BYTES=15*1024*1024; // 15MB short screen record
const MIN_BYTES=128; // a real screen record is never a header stub
const TYPES={"video/mp4":"mp4","video/quicktime":"mov","video/webm":"webm","video/x-m4v":"m4v"};
const EXT_MIME={mp4:"video/mp4",mov:"video/quicktime",webm:"video/webm",m4v:"video/x-m4v"};
const enc=new TextEncoder();
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function sha(s){return hex(await crypto.subtle.digest("SHA-256",enc.encode(s)));}
const ensureTaskTablesCache=new WeakMap();
export function ensureTaskTables(db){
  if(!ensureTaskTablesCache.has(db))
    ensureTaskTablesCache.set(db,ensureTaskTablesOnce(db).catch(e=>{ensureTaskTablesCache.delete(db);throw e;}));
  return ensureTaskTablesCache.get(db);
}
async function ensureTaskTablesOnce(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS task_submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, kind TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', mime TEXT, size INTEGER,
    storage TEXT, r2_key TEXT, claim_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)`).run();
  await db.prepare("CREATE TABLE IF NOT EXISTS task_chunks (sub_id INTEGER NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(sub_id,idx))").run();
  // Additive: proof-deletion state so a failed delete is visible and
  // retryable instead of silently retaining the private video.
  try{await db.prepare("ALTER TABLE task_submissions ADD COLUMN proof_deleted INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  try{await db.prepare("ALTER TABLE task_submissions ADD COLUMN proof_delete_error TEXT").run();}catch(e){}
  // One pending proof per phone, enforced by the DB itself so two
  // concurrent uploads cannot both flip to pending (the flip that loses
  // this race deletes its bytes and returns 409). 'uploading' rows are
  // deliberately outside this index and outside every admin queue.
  try{await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_task_one_pending ON task_submissions(phone) WHERE status='pending'").run();}catch(e){}
  try{await db.prepare("CREATE INDEX IF NOT EXISTS idx_task_status_created ON task_submissions(status,created_at)").run();}catch(e){}
  // D1 rows_read emergency: status poll every 15s by phone.
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_task_phone_id ON task_submissions(phone,id)").run();
}
// ---- Video sniffing (93) ----
// MP4/MOV/M4V: ISO-BMFF ftyp box. Box size may be normal, 1 (64-bit
// largesize follows) or 0 (box runs to EOF). Major brand OR any
// compatible brand may vouch for the file — phones emit many brands
// (mp4v, avc3, iso4, hevc, 3gp…) and a whitelist of a few rejected
// real recordings.
const BRAND_OK=/^(isom|iso[0-9]|mp4[0-9v]|avc[0-9]|hev[0-9]|hvc[0-9]|3gp[0-9a-z]|3g2[0-9a-z]|M4V |M4VP|M4VH|M4A |qt  |dash|msdh|msix|F4V |mmp4|MSNV|heic|heix|hevc|av01|vp09|mj2s|piff|iso4|mp41|mp42)/;
function isMp4Family(bytes){
  if(bytes.length<MIN_BYTES)return false;
  if(String.fromCharCode(...bytes.slice(4,8))!=="ftyp")return false;
  const size32=(bytes[0]<<24|bytes[1]<<16|bytes[2]<<8|bytes[3])>>>0;
  let headerLen=8,boxEnd;
  if(size32===1){ // 64-bit largesize
    if(bytes.length<24)return false;
    let large=0n;
    for(let i=8;i<16;i++)large=(large<<8n)|BigInt(bytes[i]);
    if(large<24n||large>BigInt(bytes.length)||large>65536n)return false;
    headerLen=16;boxEnd=Number(large);
  }else if(size32===0){ // box extends to end of file
    boxEnd=bytes.length;
  }else{
    if(size32<16||size32>bytes.length)return false;
    boxEnd=size32;
  }
  const brandAt=off=>off+4<=boxEnd
    ?String.fromCharCode(...bytes.slice(off,off+4)):null;
  const major=brandAt(headerLen);
  if(!major||!/^[\x20-\x7e]{4}$/.test(major))return false;
  if(BRAND_OK.test(major))return true;
  // Compatible brands follow major(4)+minor(4); any known one vouches.
  for(let off=headerLen+8;off+4<=boxEnd;off+=4){
    const b=brandAt(off);
    if(b&&BRAND_OK.test(b))return true;
  }
  return false;
}
// WebM: EBML header must actually parse — DocType element = "webm"
// inside a sane-sized header, followed by a Segment element. Four magic
// bytes on an 8-byte stub no longer pass.
function readVint(bytes,off,keepMarker){
  if(off>=bytes.length)return null;
  const first=bytes[off];
  if(first===0)return null;
  let len=1;while(len<=8&&!(first&(0x80>>(len-1))))len++;
  if(len>8||off+len>bytes.length)return null;
  let value=keepMarker?first:(first&(0xff>>len));
  for(let i=1;i<len;i++)value=value*256+bytes[off+i];
  return {value,len};
}
function isWebm(bytes){
  if(bytes.length<MIN_BYTES)return false;
  if(!(bytes[0]===0x1a&&bytes[1]===0x45&&bytes[2]===0xdf&&bytes[3]===0xa3))return false;
  const size=readVint(bytes,4,false);
  if(!size||size.value<=0)return false;
  const headerEnd=4+size.len+size.value;
  if(headerEnd>bytes.length||headerEnd<12)return false;
  let off=4+size.len,docType=null;
  while(off<headerEnd){
    const id=readVint(bytes,off,true);if(!id)return false;
    const sz=readVint(bytes,off+id.len,false);if(!sz)return false;
    const dataOff=off+id.len+sz.len;
    if(dataOff+sz.value>headerEnd)return false;
    if(id.value===0x4282) // DocType
      docType=String.fromCharCode(...bytes.slice(dataOff,dataOff+sz.value));
    off=dataOff+sz.value;
  }
  if(docType!=="webm")return false;
  // Segment element (0x18538067) must follow the EBML header.
  const seg=readVint(bytes,headerEnd,true);
  return !!seg&&seg.value===0x18538067;
}
// Detect the real container from bytes; returns ext or null. Declared
// MIME is only a hint: parameters ("video/mp4; codecs=avc1") are stripped
// to the essence, and an empty/octet-stream type is accepted when the
// magic matches — some phones send no type for a real recording.
export function detectVideo(bytes,declaredType){
  const essence=String(declaredType||"").split(";")[0].trim().toLowerCase();
  const declaredExt=TYPES[essence]||null;
  if(declaredExt==="webm")return isWebm(bytes)?"webm":null;
  if(declaredExt)return isMp4Family(bytes)?declaredExt:null;
  if(essence===""||essence==="application/octet-stream"){
    if(isMp4Family(bytes))return "mp4";
    if(isWebm(bytes))return "webm";
    return null;
  }
  return null; // a declared non-video type is never a screen record
}
// Delete the private proof and REPORT the outcome: callers record
// proof_deleted/proof_delete_error and surface failures in admin with a
// retry, instead of swallowing R2/D1 errors. An 'uploading' proof is
// never deleted here (92) — its bytes may still be landing; the upload
// itself owns cleanup until it flips to pending.
export async function deleteProof(env,sub){
  if(sub.status==="uploading")
    return {ok:false,error:"upload still in progress"};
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
// A worker that died mid-upload leaves an 'uploading' row + partial
// private bytes. Sweep stale ones (30 min is far beyond a 15MB upload)
// so private video is never retained without a reviewable submission.
async function sweepStaleUploads(env){
  try{
    const {results}=await env.DB.prepare(
      "SELECT id,storage,r2_key FROM task_submissions WHERE status='uploading' AND created_at<datetime('now','-30 minutes') LIMIT 20").all();
    for(const sub of results||[]){
      if(sub.storage==="r2"&&sub.r2_key&&env.PROOFS)
        await env.PROOFS.delete(sub.r2_key).catch(()=>{});
      await env.DB.prepare("DELETE FROM task_chunks WHERE sub_id=?").bind(sub.id).run().catch(()=>{});
      await env.DB.prepare("DELETE FROM task_submissions WHERE id=? AND status='uploading'")
        .bind(sub.id).run().catch(()=>{});
    }
  }catch(e){}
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
      const prof=await env.DB.prepare("SELECT c.name,c.city,c.gender,p.method,p.activated_at,p.hidden FROM contacts c LEFT JOIN premium p ON p.phone=c.phone WHERE c.phone=?").bind(phone).first();
      const profile={name:prof?.name||null,phone,city:prof?.city||null,gender:prof?.gender||null,
        premium,verified:premium,hidden:!!prof?.hidden,method:prof?.method||null,since:prof?.activated_at||null,registered:!!prof};
      const sub=await env.DB.prepare("SELECT * FROM task_submissions WHERE phone=? ORDER BY id DESC LIMIT 1").bind(phone).first();
      // Claim via header (94: tokens in URLs leak via history/logs);
      // query claim still accepted for the current page until it moves
      // to the header — see fix notes interface list.
      const claim=request.headers.get("x-task-claim")||q.get("claim")||"";
      const mine=!!(sub&&claim&&sub.claim_hash&&await sha(claim)===sub.claim_hash);
      let proofCode=null;
      // Valid proof holder (manual/code/Paystack member who entered their
      // code once) gets it echoed back so the device keeps it; a stranger
      // who only knows the number still gets null.
      const presented=String(request.headers.get("x-proof-code")||"").trim().toUpperCase();
      let proofOk=false;
      if(premium&&presented){try{
        try{await env.DB.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
        proofOk=!!await env.DB.prepare("SELECT code FROM premium_codes WHERE used_by=? AND code=? AND COALESCE(revoked,0)=0").bind(phone,presented).first();
      }catch(e){}}
      if(premium&&(mine||proofOk)){
        try{await env.DB.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
        const row=await env.DB.prepare("SELECT code FROM premium_codes WHERE used_by=? AND COALESCE(revoked,0)=0 LIMIT 1").bind(phone).first().catch(()=>null);
        proofCode=row?.code||null;
      }
      // Issue 94: task status/kind/timing ONLY for the claim holder.
      // Being Premium no longer leaks it — a stranger who knows the
      // number learns premium:true and status:"none", nothing about
      // a pending/rejected earn-by-task attempt.
      // Automatic device token exchange: a device already holding the
      // task claim / proof code / photo token / device token gets a
      // fresh secure device token stored silently — picture upload
      // then works with no prompt ever (Diana 2026-12-26).
      let deviceToken=null;
      const presentedPhoto=String(request.headers.get("x-photo-token")||"");
      const presentedDevice=String(request.headers.get("x-device-token")||"")||deviceTokenFromCookie(request);
      let photoOk=false;
      if(presentedPhoto){try{
        const prow=await env.DB.prepare("SELECT token_hash FROM profile_photos WHERE phone=?").bind(phone).first();
        photoOk=!!(prow&&await sha(presentedPhoto)===prow.token_hash);
      }catch(e){}}
      const deviceOk=await hasDeviceToken(env.DB,phone,presentedDevice);
      if(deviceOk)deviceToken=presentedDevice; // already proven: no new row per poll
      else if(mine||proofOk||photoOk)
        deviceToken=await issueDeviceToken(env.DB,phone).catch(()=>null);
      const resp=json({premium,deviceToken,status:mine?sub.status:"none",
        kind:mine?sub.kind:null,submittedAt:mine?sub.created_at:null,profile,
        verified:premium,message:premium?VERIFIED_MESSAGE:null,
        badge:premium?"✅ Verified — ✅ shows after your name in every downloaded file":null,proofCode});
      if(deviceToken)resp.headers.set("set-cookie",deviceCookie(deviceToken));
      return resp;
    }
    if(request.method!=="POST")return json({error:"method not allowed"},405);
    const paused=await writeGuard(env,"task");if(paused)return json({error:paused},403);
    if(await rateLimited(env,request,"task-upload",5,3600))
      return json({error:"Too many uploads from this connection. Try again later."},429);
    // Issue 101: reject oversized uploads from Content-Length BEFORE
    // formData buffers the whole multipart body (15MB file + overhead).
    const declared=Number(request.headers.get("content-length")||0);
    if(declared>MAX_BYTES+512*1024)
      return json({error:"Video too big (max 15MB). Record a shorter one — 10 to 20 seconds is enough."},413);
    let form;try{form=await request.formData();}catch{return json({error:"upload the screen record file"},400);}
    const phone=normalizePhone(form.get("phone"));
    if(!phone)return json({error:"Enter your WhatsApp number first."},400);
    const kind=String(form.get("kind")||"");
    if(kind!=="group")return json({error:"Share the link to at least 2 WhatsApp group chats, then upload your screen-record proof."},400);
    if(await isPremium(env.DB,phone))return json({ok:true,premium:true,message:"Premium ⭐ already active on your number — verified ✅ badge is on."});
    await sweepStaleUploads(env);
    const pending=await env.DB.prepare(
      "SELECT id,status FROM task_submissions WHERE phone=? AND status IN ('pending','uploading') ORDER BY id DESC LIMIT 1")
      .bind(phone).first();
    if(pending)return json({error:"Your proof is already waiting for review ⏳ TheBetCeo will check it — no need to upload again."},409);
    const file=form.get("proof");
    if(!file||typeof file==="string"||!file.size)return json({error:"Choose your screen-record proof video."},400);
    if(file.size>MAX_BYTES)return json({error:"Video too big (max 15MB). Record a shorter one — 10 to 20 seconds is enough."},413);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const ext=bytes.length===file.size?detectVideo(bytes,file.type):null;
    if(!ext)return json({error:"That file is not a real video. Upload your screen recording (MP4, MOV or WebM)."},415);
    const mime=EXT_MIME[ext];
    const claim=hex(crypto.getRandomValues(new Uint8Array(24)));
    const claimHash=await sha(claim);
    const storage=env.PROOFS?"r2":"d1";
    const key=storage==="r2"?`task-proof/${claimHash.slice(0,32)}.${ext}`:null;
    // Issue 92: the row is born 'uploading' — admin queues, pending
    // counts and decisions all key on 'pending', so nobody can see or
    // decide this proof until its bytes are fully stored and it flips.
    let id=null;
    try{
      const ins=await env.DB.prepare(
        "INSERT INTO task_submissions (phone,kind,status,mime,size,storage,r2_key,claim_hash) VALUES (?,?,'uploading',?,?,?,?,?)")
        .bind(phone,kind,mime,file.size,storage,key,claimHash).run();
      id=ins.meta?.last_row_id;
    }catch(e){
      if(/UNIQUE|constraint/i.test(String(e?.message||e)))
        return json({error:"Your proof is already waiting for review ⏳ TheBetCeo will check it — no need to upload again."},409);
      throw e;
    }
    const cleanup=async()=>{
      if(key&&env.PROOFS)await env.PROOFS.delete(key).catch(()=>{});
      await env.DB.prepare("DELETE FROM task_chunks WHERE sub_id=?").bind(id).run().catch(()=>{});
      await env.DB.prepare("DELETE FROM task_submissions WHERE id=?").bind(id).run().catch(()=>{});
    };
    try{
      if(storage==="r2"){
        await env.PROOFS.put(key,bytes,{httpMetadata:{contentType:mime}});
      }else{
        const CH=500000,stmts=[];
        for(let i=0,idx=0;i<bytes.length;i+=CH,idx++)
          stmts.push(env.DB.prepare("INSERT INTO task_chunks (sub_id,idx,data) VALUES (?,?,?)").bind(id,idx,bytes.slice(i,i+CH)));
        await env.DB.batch(stmts);
      }
    }catch(e){
      await cleanup();
      return json({error:"Upload failed, try again."},500);
    }
    // Bytes stored. Flip to pending — only from 'uploading', and the
    // one-pending unique index makes a concurrent winner/loser exact:
    // the loser deletes its bytes and row, so a decided/duplicate proof
    // can never reappear in R2/D1 after the response.
    let flip;
    try{
      flip=await env.DB.prepare(
        "UPDATE task_submissions SET status='pending' WHERE id=? AND status='uploading'")
        .bind(id).run();
    }catch(e){
      await cleanup();
      if(/UNIQUE|constraint/i.test(String(e?.message||e)))
        return json({error:"Your proof is already waiting for review ⏳ TheBetCeo will check it — no need to upload again."},409);
      return json({error:"Upload failed, try again."},500);
    }
    if(!(flip.meta&&flip.meta.changes>0)){
      // Row was swept/decided underneath us: remove the bytes we just
      // stored rather than orphaning a private video.
      await cleanup();
      return json({error:"Upload failed, try again."},500);
    }
    // Best-effort: the claim token must reach the uploader even if the
    // owner notification fails.
    try{await notifyOwner(env,{key:`task-new:${id}`,
      body:"New earn-by-task proof 🎬\nWatch it in Admin and approve or reject.",url:"/owner"});}catch(e){}
    // No device token here: a pending claim for a typed number must
    // never mint a credential that can read that number's private
    // picture. Approval exchange (GET, approved claim) issues it.
    return json({ok:true,status:"pending",claim,deviceToken:null,
      message:"Proof received ⏳ TheBetCeo will review it. If approved, Premium ⭐ + verified ✅ badge start automatically — come back here and tap Check my task."},201);
  }catch(e){return json({error:"server error"},500);}
}
