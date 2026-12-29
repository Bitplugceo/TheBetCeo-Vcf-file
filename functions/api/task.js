// /api/task — earn Premium ⭐ free by task: share the link to at
// least 2 WhatsApp group chats, upload screenshot proof (Diana
// 2026-12-26: screenshots ONLY, no screen recording; screenshots must
// clearly show the link in at least 2 groups or it is rejected).
// TheBetCeo reviews each
// one in admin; approve = Premium, forever after the 24-hour check (task-check.js) + verified ✅ badge (automatic in
// the vCard).
// Proof screenshots are private: R2 bucket binding PROOFS if bound, else chunked
// D1 blobs. Never public. Deleted after TheBetCeo decides.
// Round-2 fixes: 92 proof is 'uploading' (invisible/undecidable) until its
// bytes are fully stored, then flips to 'pending' — admin can never decide
// a proof that is not there yet, and a decided proof never reappears;
// 94 task status only for the logged-in person; 101 content-length precheck before form parsing.
import {formCapped} from "./paystack-init.js";
import {contactName,normalizePhone,ensureTables,isPremium} from "./contacts.js";
import {rateLimited,writeGuard} from "./security.js";
import {VERIFIED_MESSAGE,AGAIN_MESSAGE} from "./verified.js";
import {notifyOwner} from "./notify.js";
import {loggedIn,NEED_LOGIN} from "./device-token.js";
import {ensureOnce} from "./ensure-cache.js";
import {openCheck,checkView} from "./task-check.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export const MAX_BYTES=15*1024*1024; // 15MB total screenshots
const MIN_BYTES=128; // a real screenshot is never a header stub
const enc=new TextEncoder();
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function sha(s){return hex(await crypto.subtle.digest("SHA-256",enc.encode(s)));}
const ensureTaskTablesCache=new WeakMap();
export function ensureTaskTables(db){
  return ensureOnce(ensureTaskTablesCache,db,ensureTaskTablesOnce);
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
  try{await db.prepare("ALTER TABLE task_submissions ADD COLUMN proof_count INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  // One pending proof per phone, enforced by the DB itself so two
  // concurrent uploads cannot both flip to pending (the flip that loses
  // this race deletes its bytes and returns 409). 'uploading' rows are
  // deliberately outside this index and outside every admin queue.
  try{await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_task_one_pending ON task_submissions(phone) WHERE status='pending'").run();}catch(e){}
  try{await db.prepare("CREATE INDEX IF NOT EXISTS idx_task_status_created ON task_submissions(status,created_at)").run();}catch(e){}
  // When the person said "I have posted it": the upload opens 10 minutes later.
  await db.prepare("CREATE TABLE IF NOT EXISTS task_starts (phone TEXT PRIMARY KEY, started_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await db.prepare("ALTER TABLE task_submissions ADD COLUMN started_at TEXT").run();}catch(e){}
  try{await db.prepare("ALTER TABLE task_submissions ADD COLUMN reason TEXT").run();}catch(e){} // why TheBetCeo rejected it, in the owner's words
  // The 24-hour check (task-check.js).
  await db.prepare("CREATE TABLE IF NOT EXISTS task_checks (phone TEXT PRIMARY KEY, first_id INTEGER NOT NULL, again_id INTEGER, state TEXT NOT NULL DEFAULT 'wait', approved_at TEXT NOT NULL DEFAULT (datetime('now')), opened_at TEXT, warned INTEGER NOT NULL DEFAULT 0, ended_at TEXT)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_task_checks_state ON task_checks(state,approved_at)").run();
  // D1 rows_read emergency: status poll every 15s by phone.
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_task_phone_id ON task_submissions(phone,id)").run();
}
// ---- Screenshot sniffing (Diana 2026-12-26: screenshots only) ----
// Real image magic only: PNG, JPEG, WebP, GIF, HEIC/HEIF, AVIF.
// A video (screen recording) is rejected even if renamed.
export const PROOF_MIME="application/x-tbc-screenshots";
export const MAX_SCREENSHOTS=4;
const IMG_MIME={png:"image/png",jpg:"image/jpeg",webp:"image/webp",
  gif:"image/gif",heic:"image/heic",avif:"image/avif"};
export function detectScreenshot(bytes,declaredType){
  if(!bytes||bytes.length<MIN_BYTES)return null;
  const essence=String(declaredType||"").split(";")[0].trim().toLowerCase();
  if(essence.startsWith("video/"))return null; // no screen recordings
  const ascii=(a,b)=>String.fromCharCode(...bytes.slice(a,b));
  if(bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47&&
     ascii(12,16)==="IHDR")return "png";
  if(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff&&
     bytes[bytes.length-2]===0xff&&bytes[bytes.length-1]===0xd9)return "jpg";
  if(ascii(0,4)==="RIFF"&&ascii(8,12)==="WEBP")return "webp";
  if(ascii(0,6)==="GIF87a"||ascii(0,6)==="GIF89a")return "gif";
  if(ascii(4,8)==="ftyp"){
    const brands=ascii(8,Math.min(bytes.length,64));
    if(/heic|heix|hevc|mif1|mif2|msf1|heim|heis/.test(brands))return "heic";
    if(/avif|avis/.test(brands))return "avif";
  }
  return null;
}
// Bundle 1-4 screenshots into the single private proof blob the
// existing storage (R2 / D1 chunks) and delete-after-decision already
// handle: magic + manifest length + JSON manifest + image bytes.
const BUNDLE_MAGIC="TBCSCR1\n";
export function packScreenshots(items){ // [{mime,bytes}]
  const manifest=enc.encode(JSON.stringify(
    items.map(i=>({mime:i.mime,size:i.bytes.length}))));
  const total=8+4+manifest.length+items.reduce((a,i)=>a+i.bytes.length,0);
  const out=new Uint8Array(total);
  out.set(enc.encode(BUNDLE_MAGIC),0);
  new DataView(out.buffer).setUint32(8,manifest.length);
  out.set(manifest,12);
  let off=12+manifest.length;
  for(const i of items){out.set(i.bytes,off);off+=i.bytes.length;}
  return out;
}
export function unpackScreenshots(bytes){
  try{
    if(!bytes||bytes.length<13)return null;
    if(new TextDecoder().decode(bytes.slice(0,8))!==BUNDLE_MAGIC)return null;
    const mLen=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(8);
    if(mLen<=0||mLen>4096||12+mLen>bytes.length)return null;
    const manifest=JSON.parse(new TextDecoder().decode(bytes.slice(12,12+mLen)));
    if(!Array.isArray(manifest)||!manifest.length||manifest.length>MAX_SCREENSHOTS)return null;
    let off=12+mLen;const items=[];
    for(const m of manifest){
      const size=Number(m&&m.size),mime=String(m&&m.mime||"");
      if(!Object.values(IMG_MIME).includes(mime)||!(size>0)||off+size>bytes.length)return null;
      items.push({mime,bytes:bytes.slice(off,off+size)});off+=size;
    }
    return off===bytes.length?items:null;
  }catch(e){return null;}
}
export async function readProof(env,sub){ // the stored bytes, or null
  if(sub.storage==="r2"){const o=env.PROOFS&&sub.r2_key?await env.PROOFS.get(sub.r2_key):null;return o?new Uint8Array(await o.arrayBuffer()):null;}
  const {results}=await env.DB.prepare("SELECT data FROM task_chunks WHERE sub_id=? ORDER BY idx ASC").bind(sub.id).all();
  if(!results.length)return null;
  const parts=results.map(r=>new Uint8Array(r.data)),out=new Uint8Array(parts.reduce((a,b)=>a+b.length,0));
  let off=0;for(const part of parts){out.set(part,off);off+=part.length;}
  return out;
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
// so private screenshots are never retained without a reviewable submission.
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
// LOCKED (owner 2026-12-27): a proof comes 10 minutes after posting, so
// nobody posts, takes the picture and deletes the post at once. The clock
// is here on the server, not on the phone.
export const WAIT_SECONDS=600;
const WAITING_TEXT="Your proof is already waiting for review ⏳ TheBetCeo will check it — no need to upload again.";
async function startOf(db,phone){ // {at,left}: left = seconds until the upload opens; null = not posted yet
  const r=await db.prepare("SELECT started_at AS at,CAST(strftime('%s','now') AS INTEGER)-CAST(strftime('%s',started_at) AS INTEGER) AS age FROM task_starts WHERE phone=?").bind(phone).first();
  return r?{at:r.at,left:Math.min(WAIT_SECONDS,Math.max(0,WAIT_SECONDS-r.age)),open:Math.max(0,r.age-WAIT_SECONDS)}:{at:null,left:null,open:0};
}
async function startTask(env,request){
  if(+request.headers.get("content-length")>5000)return json({error:"request too large"},413);
  const body=await request.json().catch(()=>null);
  if(!body||body.action!=="start")return json({error:"bad request"},400);
  if(await rateLimited(env,request,"task-start",1200,3600))
    return json({error:"Too many tries from this connection. Wait a little, then try again."},429);
  const phone=normalizePhone(body.phone);
  if(!phone)return json({error:"Enter your WhatsApp number first."},400);
  if(!(await loggedIn(env.DB,request,phone,body)))return json(NEED_LOGIN,401);
  if(await isPremium(env.DB,phone))return json({ok:true,premium:true,uploadWait:null,message:"Premium ⭐ already active on your number."});
  if(await env.DB.prepare("SELECT 1 AS x FROM task_submissions WHERE phone=? AND status IN ('pending','uploading')").bind(phone).first())
    return json({error:WAITING_TEXT},409);
  // A second tap does not start the 10 minutes again; an old one (a day) does.
  await env.DB.prepare(`INSERT INTO task_starts (phone,started_at) VALUES (?,datetime('now'))
    ON CONFLICT(phone) DO UPDATE SET started_at=excluded.started_at WHERE task_starts.started_at<datetime('now','-1 day')`).bind(phone).run();
  const now=await startOf(env.DB,phone);
  return json({ok:true,uploadWait:now.left,uploadOpenFor:now.open});
}
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  try{
    await ensureTables(env.DB);await ensureTaskTables(env.DB);
    if(request.method==="GET"){ // the logged-in person's own profile + task
      const q=new URL(request.url).searchParams;
      const phone=normalizePhone(q.get("phone")||"");
      if(!phone)return json({error:"bad phone"},400);
      // LOCKED (owner 2026-12-27): the profile is for the person who is
      // logged in with this number. A typed number shows nothing.
      // The limit counts strangers only: a member's own page writes nothing.
      if(!(await loggedIn(env.DB,request,phone))){
        if(await rateLimited(env,request,"task-read",1200,3600))
          return json({error:"too many requests, try again later"},429);
        return json(NEED_LOGIN,401);
      }
      const [prof,sub,start,pay]=await Promise.all([
        env.DB.prepare("SELECT c.name,c.city,c.gender,p.phone AS prem,p.method,p.activated_at FROM contacts c LEFT JOIN premium p ON p.phone=c.phone WHERE c.phone=?").bind(phone).first(),
        env.DB.prepare("SELECT id,kind,status,created_at,reason FROM task_submissions WHERE phone=? ORDER BY id DESC LIMIT 1").bind(phone).first(),
        startOf(env.DB,phone),
        env.DB.prepare("SELECT status,reason FROM premium_requests WHERE phone=? ORDER BY id DESC LIMIT 1").bind(phone).first().catch(()=>null)]);
      const premium=prof?!!prof.prem:await isPremium(env.DB,phone);
      const profile={name:prof?.name||null,phone,city:prof?.city||null,gender:prof?.gender||null,
        premium,verified:premium,method:prof?.method||null,since:prof?.activated_at||null,registered:!!prof};
      const check=await checkView(env.DB,phone,premium,sub?.id??null);
      if(premium)profile.name=contactName(profile.name,phone,true).replace(/\s*⭐️?$/u,""); // the blue badge says it; the star is only for the saved file (owner 2026-12-27)
      return json({premium,status:sub?.status||"none",kind:sub?.kind||null,submittedAt:sub?.created_at||null,
        reason:!premium&&sub?.status==="rejected"&&sub.reason||null,payRejected:!premium&&pay?.status==="rejected"?{reason:pay.reason||null}:null,
        uploadWait:start.left,uploadOpenFor:start.open,profile,check,
        verified:premium,message:premium?(check?AGAIN_MESSAGE:VERIFIED_MESSAGE):null,
        badge:premium?"✅ Verified — people save your name with ⭐️":null});
    }
    if(request.method!=="POST")return json({error:"method not allowed"},405);
    // "Earn-by-task closed" stops new tasks. Who has Premium already can still
    // send the 24-hour screenshot; only maintenance stops that too.
    const paused=await writeGuard(env,"task"),shut=await writeGuard(env,"");if(shut)return json({error:shut},403);
    if(paused&&/^application\/json/i.test(request.headers.get("content-type")||""))return json({error:paused},403);
    if(/^application\/json/i.test(request.headers.get("content-type")||""))return await startTask(env,request);
    // Many phones share one MTN or Airtel address. It is still one waiting proof
    // for each account, and the owner looks at every one.
    if(await rateLimited(env,request,"task-upload",60,3600))
      return json({error:"Too many uploads from this connection. Try again later."},429);
    // Issue 101: reject oversized uploads from Content-Length BEFORE
    // formData buffers the whole multipart body (15MB file + overhead).
    const declared=Number(request.headers.get("content-length")||0);
    if(declared>MAX_BYTES+512*1024)
      return json({error:"Screenshots too big (max 15MB total). Upload clear screenshots only."},413);
    const got=await formCapped(request,MAX_BYTES+512*1024);
    if(got.tooLarge)return json({error:"Screenshots too big (max 15MB total). Upload clear screenshots only."},413);
    const form=got.form;if(!form)return json({error:"upload your screenshot proof"},400);
    const phone=normalizePhone(form.get("phone"));
    if(!phone)return json({error:"Enter your WhatsApp number first."},400);
    const kind=String(form.get("kind")||"");
    const again=kind==="again";
    if(paused&&!again)return json({error:paused},403);
    if(kind!=="group"&&!again)return json({error:"Share the link to at least 2 WhatsApp group chats, then upload screenshots clearly showing it in both groups."},400);
    if(!(await loggedIn(env.DB,request,phone,{deviceToken:form.get("deviceToken")})))return json(NEED_LOGIN,401);
    const premium=await isPremium(env.DB,phone);
    if(premium&&!again)return json({ok:true,premium:true,message:"Premium ⭐ already active on your number."});
    await sweepStaleUploads(env);
    const pending=await env.DB.prepare(
      "SELECT id,status FROM task_submissions WHERE phone=? AND status IN ('pending','uploading') ORDER BY id DESC LIMIT 1")
      .bind(phone).first();
    if(pending)return json({error:WAITING_TEXT},409);
    const check=again&&premium?await openCheck(env.DB,phone):null;
    if(again&&!check)return json({error:"no check",message:"Nothing is waiting for a second screenshot on your number."},409);
    if(check?.left)return json({error:"too early",message:"Leave your post in the 2 groups. The upload opens 24 hours after your approval."},409);
    const start=again?{at:check.approved_at,left:0}:await startOf(env.DB,phone);
    if(start.left===null)return json({error:"not posted yet",needStart:true,uploadWait:null,
      message:"First post the link in 2 groups and tap “I have posted it”. The upload opens 10 minutes later."},409);
    if(start.left>0){const m=Math.ceil(start.left/60);return json({error:"too early",uploadWait:start.left,
      message:"Leave your post in the groups. The upload opens in "+m+(m===1?" minute":" minutes")+", then take your screenshots."},409);}
    const files=form.getAll("proof").filter(x=>x&&typeof x!=="string"&&x.size);
    if(!files.length)return json({error:"Choose your screenshot proof first — screenshots clearly showing the link in at least 2 group chats."},400);
    if(files.length>MAX_SCREENSHOTS)
      return json({error:`Too many screenshots (max ${MAX_SCREENSHOTS}). One clear screenshot per group is enough.`},400);
    const totalSize=files.reduce((a,x)=>a+x.size,0);
    if(totalSize>MAX_BYTES)return json({error:"Screenshots too big (max 15MB total). Upload clear screenshots only."},413);
    const items=[];
    for(const file of files){
      if(file.size>8*1024*1024)
        return json({error:"One screenshot is too big (max 8MB each). Screenshot it again and retry."},413);
      const fb=new Uint8Array(await file.arrayBuffer());
      const ext=fb.length===file.size?detectScreenshot(fb,file.type):null;
      if(!ext)return json({error:"Screenshots only — no screen recording. Upload screenshot pictures clearly showing the link shared in at least 2 group chats, or it will be rejected."},415);
      items.push({mime:IMG_MIME[ext],bytes:fb});
    }
    if(again){ // the first screenshots again prove nothing
      const first=await env.DB.prepare("SELECT * FROM task_submissions WHERE id=?").bind(check.first_id).first();
      const old=new Set();for(const i of unpackScreenshots(first&&await readProof(env,first).catch(()=>null))||[])old.add(hex(await crypto.subtle.digest("SHA-256",i.bytes)));
      for(const i of items)if(old.has(hex(await crypto.subtle.digest("SHA-256",i.bytes))))
        return json({error:"old screenshot",message:"This is the same screenshot you sent before. Open the 2 groups now and take new ones."},400);
    }
    const bytes=packScreenshots(items);
    const mime=PROOF_MIME;
    const claim=hex(crypto.getRandomValues(new Uint8Array(24)));
    const claimHash=await sha(claim);
    const storage=env.PROOFS?"r2":"d1";
    const key=storage==="r2"?`task-proof/${claimHash.slice(0,32)}.bin`:null;
    // Issue 92: the row is born 'uploading' — admin queues, pending
    // counts and decisions all key on 'pending', so nobody can see or
    // decide this proof until its bytes are fully stored and it flips.
    let id=null;
    try{
      const ins=await env.DB.prepare(
        "INSERT INTO task_submissions (phone,kind,status,mime,size,storage,r2_key,claim_hash,proof_count,started_at) VALUES (?,?,'uploading',?,?,?,?,?,?,?)")
        .bind(phone,kind,mime,bytes.length,storage,key,claimHash,items.length,start.at).run();
      id=ins.meta?.last_row_id;
    }catch(e){
      if(/UNIQUE|constraint/i.test(String(e?.message||e)))
        return json({error:WAITING_TEXT},409);
      throw e;
    }
    const cleanup=async()=>{
      // Also when the member was removed while the upload was running: the
      // private pictures go away, and if that fails Admin shows it.
      const del=await deleteProof(env,{id,storage,r2_key:key,status:"removed"});
      if(del.ok)await env.DB.prepare("DELETE FROM task_submissions WHERE id=?").bind(id).run().catch(()=>{});
      else await env.DB.prepare(
        "INSERT INTO task_submissions (id,phone,kind,status,mime,size,storage,r2_key,decided_at,proof_delete_error) VALUES (?,?,?,'removed',?,?,?,?,datetime('now'),?) ON CONFLICT(id) DO UPDATE SET status='removed',proof_delete_error=excluded.proof_delete_error")
        .bind(id,"",kind,mime,bytes.length,storage,key,del.error).run().catch(()=>{});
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
        return json({error:WAITING_TEXT},409);
      return json({error:"Upload failed, try again."},500);
    }
    if(!(flip.meta&&flip.meta.changes>0)){
      // Row was swept/decided underneath us: remove the bytes we just
      // stored rather than orphaning private screenshots.
      await cleanup();
      return json({error:"Upload failed, try again."},500);
    }
    if(again){
      const mine=await env.DB.prepare("UPDATE task_checks SET state='sent',again_id=? WHERE phone=? AND state='wait' RETURNING phone").bind(id,phone).first();
      if(!mine){await cleanup();return json({error:"too late",message:"The time for this screenshot is over. Do the task again."},409);}
      try{await notifyOwner(env,{key:`task-new:${id}`,body:"24-hour check 📸\nA member sent the second screenshot. Open Admin and see if the post is still there.",url:"/owner"});}catch(e){}
      return json({ok:true,status:"pending",check:{state:"sent"},message:"Screenshot received ✅ TheBetCeo will check it. Your Premium ⭐ stays on."},201);
    }
    // Used: after a "not approved" the person posts again and waits again.
    await env.DB.prepare("DELETE FROM task_starts WHERE phone=?").bind(phone).run().catch(()=>{});
    // Best-effort: the proof is saved even if the owner notification fails.
    try{await notifyOwner(env,{key:`task-new:${id}`,
      body:"New earn-by-task proof 📸\nView the screenshots in Admin and approve or reject.",url:"/owner"});}catch(e){}
    return json({ok:true,status:"pending",
      message:"Proof received ⏳ TheBetCeo will review it. If approved, Premium ⭐ starts automatically — come back here and tap Check my task."},201);
  }catch(e){return json({error:"server error"},500);}
}
