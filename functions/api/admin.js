// /api/admin — owner-only Premium admin for Diana.
// Login with owner code: env.ADMIN_CODE (Cloudflare secret, optional override)
// or a salted SHA-256 hash stored in D1 (set via bootstrap below, changeable in admin page).
// Bootstrap/reset: POST {action:"setup",newCode} + header x-send-secret=SEND_SECRET.
// After login returns a 12h session token; send it as header x-admin-token.
import {normalizePhone,ensureTables,contactName,isPremium} from "./contacts.js";
import {securityStatus,recordFail,clearFails,useUnlockToken,securityOverview,liftBan} from "./security.js";
import {ensureTaskTables,deleteProof} from "./task.js";
import {activatePremiumAndNotify,notifyUserEvent} from "./verified.js";
import {ensureSponsoredTables,sponsoredSettings,sweepExpired} from "./sponsored.js";
import {getSettings,saveSettings} from "./settings.js";
import {notifyBroadcast,notifyNewAdLive,notifySlotFree} from "./notify.js";
import {ensureRevenueTables,recordRevenue,paymentFrom} from "./revenue.js";
import {ensureReviewTables} from "./reviews.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const enc=new TextEncoder();
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function sha(s){return hex(await crypto.subtle.digest("SHA-256",enc.encode(s)));}
function timingSafe(a,b){if(a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
async function ensureAdmin(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_auth (id INTEGER PRIMARY KEY CHECK(id=1), salt TEXT NOT NULL, hash TEXT NOT NULL)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_attempts (ip_hash TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, locked_until TEXT)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS premium_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await db.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  // Additive: activation code bound to its buyer at generation time.
  try{await db.prepare("ALTER TABLE premium_codes ADD COLUMN bound_phone TEXT").run();}catch(e){}
}
// Revoke every proof/activation code for a phone (deactivate/remove,
// Issue 80): old proof must never reactivate Premium for free.
async function revokeCodes(db,phone){
  try{await db.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  try{await db.prepare("ALTER TABLE premium_codes ADD COLUMN bound_phone TEXT").run();}catch(e){}
  // Used proof codes AND still-unused codes bound to this buyer die too.
  await db.prepare("UPDATE premium_codes SET revoked=1 WHERE used_by=? OR bound_phone=?")
    .bind(phone,phone).run().catch(()=>{});
}
async function setCode(db,code){code=String(code).trim().toUpperCase();
  const salt=hex(crypto.getRandomValues(new Uint8Array(16)));
  const hash=await sha(salt+":"+code);
  await db.prepare("INSERT INTO admin_auth (id,salt,hash) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET salt=excluded.salt,hash=excluded.hash").bind(salt,hash).run();
}
async function checkCode(env,code){code=String(code).trim().toUpperCase();
  const secret=env.ADMIN_KEY||env.ADMIN_CODE; // Cloudflare Pages secret, server-only, like engine PIN
  if(secret)return timingSafe(code,String(secret).trim().toUpperCase());
  const row=await env.DB.prepare("SELECT salt,hash FROM admin_auth WHERE id=1").first();
  if(!row)return false;
  return timingSafe(await sha(row.salt+":"+code),row.hash);
}
export async function ensureProofCode(db,phone){
  try{await db.prepare("ALTER TABLE premium_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
  const ex=await db.prepare("SELECT code FROM premium_codes WHERE used_by=? AND COALESCE(revoked,0)=0").bind(phone).first();
  if(ex)return ex.code;
  const code="TBC-"+[...crypto.getRandomValues(new Uint8Array(10))].map(b=>"ABCDEFGHJKMNPQRSTUVWXYZ23456789"[b%31]).join("");
  await db.prepare("INSERT INTO premium_codes (code,used_by) VALUES (?,?)").bind(code,phone).run();
  return code;
}
async function authed(env,request){
  const token=request.headers.get("x-admin-token")||"";
  if(!token)return false;
  const row=await env.DB.prepare("SELECT expires_at FROM admin_sessions WHERE token_hash=?").bind(await sha(token)).first();
  return !!row&&new Date(row.expires_at.replace(" ","T")+"Z")>new Date();
}
// ---------- Analytics (Diana's money + growth, from real D1 records) ----------
// Revenue = revenue_events ledger ONLY: money Diana ticked as collected,
// plus Paystack-confirmed payments. Approving (manual/code/task/ad) without
// the tick counts ₦0; all pre-ledger approvals reset to ₦0.
async function analytics(env){
  const db=env.DB;const settings=await getSettings(db);
  const price=settings.premiumPriceNgn;
  const one=async(sql,...b)=>(await db.prepare(sql).bind(...b).first())||{};
  const all=async(sql,...b)=>(await db.prepare(sql).bind(...b).all()).results;
  await db.prepare("CREATE TABLE IF NOT EXISTS download_events (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT, premium INTEGER NOT NULL DEFAULT 0, state TEXT, gender TEXT, n INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS paystack_payments (reference TEXT PRIMARY KEY, phone TEXT NOT NULL, amount INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  // Period starts in Lagos time (UTC+1): today / this week (Mon) / month / year.
  const lagos=new Date(Date.now()+3600000);
  const startOf=(d)=>new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())-3600000);
  const today=startOf(lagos);
  const dow=(lagos.getUTCDay()+6)%7; // Mon=0
  const week=new Date(today.getTime()-dow*864e5);
  const month=new Date(Date.UTC(lagos.getUTCFullYear(),lagos.getUTCMonth(),1)-3600000);
  const year=new Date(Date.UTC(lagos.getUTCFullYear(),0,1)-3600000);
  const sqlT=d=>d.toISOString().slice(0,19).replace("T"," ");
  const periods={today:sqlT(today),week:sqlT(week),month:sqlT(month),year:sqlT(year),lifetime:"1970-01-01 00:00:00"};
  await ensureRevenueTables(db);
  const revenue={};
  for(const [k,from] of Object.entries(periods)){
    const prem=await one("SELECT COUNT(*) AS n,COALESCE(SUM(amount_ngn),0) AS total FROM revenue_events WHERE kind='premium' AND COALESCE(method,'')<>'code' AND created_at>=?",from);
    const code=await one("SELECT COUNT(*) AS n,COALESCE(SUM(amount_ngn),0) AS total FROM revenue_events WHERE kind='premium' AND method='code' AND created_at>=?",from);
    const task=await one("SELECT COUNT(*) AS n FROM premium WHERE method='task-earned' AND activated_at>=?",from);
    const ads=await one("SELECT COUNT(*) AS n,COALESCE(SUM(amount_ngn),0) AS total FROM revenue_events WHERE kind='sponsored' AND created_at>=?",from);
    revenue[k]={premiumSales:prem.n||0,premiumNgn:prem.total||0,codeSales:code.n||0,codeNgn:code.total||0,
      taskFree:task.n||0,sponsoredSales:ads.n||0,sponsoredNgn:ads.total||0,
      totalNgn:(prem.total||0)+(code.total||0)+(ads.total||0)};
  }
  const byMethod=await all("SELECT COALESCE(method,'unknown') AS method,COUNT(*) AS n FROM premium GROUP BY method ORDER BY n DESC");
  const adByMethod=await all("SELECT COALESCE(method,'collected') AS method,COUNT(*) AS n,COALESCE(SUM(amount_ngn),0) AS total FROM revenue_events WHERE kind='sponsored' GROUP BY method");
  const paystack=await one("SELECT COUNT(*) AS n,COALESCE(SUM(amount_ngn),0) AS total FROM revenue_events WHERE method='paystack'");
  const counts={
    contacts:(await one("SELECT COUNT(*) AS n FROM contacts")).n||0,
    contactsToday:(await one("SELECT COUNT(*) AS n FROM contacts WHERE created_at>=?",periods.today)).n||0,
    contactsWeek:(await one("SELECT COUNT(*) AS n FROM contacts WHERE created_at>=?",periods.week)).n||0,
    contactsMonth:(await one("SELECT COUNT(*) AS n FROM contacts WHERE created_at>=?",periods.month)).n||0,
    premium:(await one("SELECT COUNT(*) AS n FROM premium")).n||0,
    premiumWeek:(await one("SELECT COUNT(*) AS n FROM premium WHERE activated_at>=?",periods.week)).n||0,
    premiumMonth:(await one("SELECT COUNT(*) AS n FROM premium WHERE activated_at>=?",periods.month)).n||0,
    hidden:(await one("SELECT COUNT(*) AS n FROM premium WHERE hidden=1")).n||0,
    male:(await one("SELECT COUNT(*) AS n FROM contacts WHERE gender='male'")).n||0,
    female:(await one("SELECT COUNT(*) AS n FROM contacts WHERE gender='female'")).n||0,
    genderUnknown:(await one("SELECT COUNT(*) AS n FROM contacts WHERE gender IS NULL")).n||0,
    pushSubs:(await one("SELECT COUNT(*) AS n FROM push_subscriptions")).n||0,
    downloads:(await one("SELECT COUNT(*) AS n FROM download_events")).n||0,
    downloadsToday:(await one("SELECT COUNT(*) AS n FROM download_events WHERE created_at>=?",periods.today)).n||0,
    downloadsWeek:(await one("SELECT COUNT(*) AS n FROM download_events WHERE created_at>=?",periods.week)).n||0,
    unusedCodes:(await one("SELECT COUNT(*) AS n FROM premium_codes WHERE used_by IS NULL")).n||0,
    usedCodes:(await one("SELECT COUNT(*) AS n FROM premium_codes WHERE used_by IS NOT NULL")).n||0,
  };
  // Join-based populations (Issue 101): premium may include numbers
  // with no contact row; they must not inflate conversion past 100%.
  counts.premiumContacts=(await one("SELECT COUNT(*) AS n FROM premium p JOIN contacts c ON c.phone=p.phone")).n||0;
  counts.premiumUnregistered=Math.max(0,counts.premium-counts.premiumContacts);
  counts.free=Math.max(0,counts.contacts-counts.premiumContacts);
  counts.conversionPct=counts.contacts?Math.round(counts.premiumContacts/counts.contacts*1000)/10:0;
  const states=await all("SELECT city,COUNT(*) AS n FROM contacts GROUP BY city ORDER BY n DESC LIMIT 10");
  const tasks=await all("SELECT status,COUNT(*) AS n FROM task_submissions GROUP BY status");
  const ads=await all("SELECT status,COUNT(*) AS n FROM sponsored_ads GROUP BY status");
  const requests=await all("SELECT status,COUNT(*) AS n FROM premium_requests GROUP BY status");
  // Charts: last 14 days (Lagos) revenue + new contacts; last 12 months revenue.
  const daily=[];
  for(let i=13;i>=0;i--){
    const d=new Date(today.getTime()-i*864e5),next=new Date(d.getTime()+864e5);
    const rev=await one("SELECT COALESCE(SUM(amount_ngn),0) AS total FROM revenue_events WHERE created_at>=? AND created_at<?",sqlT(d),sqlT(next));
    const reg=await one("SELECT COUNT(*) AS n FROM contacts WHERE created_at>=? AND created_at<?",sqlT(d),sqlT(next));
    const dl=await one("SELECT COUNT(*) AS n FROM download_events WHERE created_at>=? AND created_at<?",sqlT(d),sqlT(next));
    daily.push({date:new Date(d.getTime()+3600000).toISOString().slice(0,10),
      revenueNgn:rev.total||0,newContacts:reg.n||0,downloads:dl.n||0});
  }
  const monthly=[];
  for(let i=11;i>=0;i--){
    const m=new Date(Date.UTC(lagos.getUTCFullYear(),lagos.getUTCMonth()-i,1)-3600000);
    const next=new Date(Date.UTC(lagos.getUTCFullYear(),lagos.getUTCMonth()-i+1,1)-3600000);
    const rev=await one("SELECT COALESCE(SUM(amount_ngn),0) AS total FROM revenue_events WHERE created_at>=? AND created_at<?",sqlT(m),sqlT(next));
    monthly.push({month:new Date(m.getTime()+3600000).toISOString().slice(0,7),
      revenueNgn:rev.total||0});
  }
  const recentPremium=await all(`SELECT p.phone,p.method,p.activated_at,c.name,c.city FROM premium p LEFT JOIN contacts c ON c.phone=p.phone ORDER BY p.activated_at DESC LIMIT 10`);
  const recentContacts=await all("SELECT name,phone,city,gender,created_at FROM contacts ORDER BY id DESC LIMIT 10");
  return {settings,premiumPriceNgn:price,revenue,byMethod,adByMethod,
    paystack:{payments:paystack.n||0,totalNgn:paystack.total||0},
    counts,states,tasks,ads,requests,daily,monthly,recentPremium,recentContacts,
    generatedAt:new Date().toISOString()};
}
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
  try{
    await ensureTables(env.DB);await ensureAdmin(env.DB);await ensureTaskTables(env.DB);await ensureSponsoredTables(env.DB);await ensureReviewTables(env.DB);
    if(body.action==="setup"){
      if(!env.SEND_SECRET||request.headers.get("x-send-secret")!==env.SEND_SECRET)return json({error:"unauthorized"},401);
      const code=String(body.newCode||"").trim();
      if(code.length<6||!/^[A-Za-z0-9]{6,64}$/.test(code))return json({error:"code must be at least 6 letters/numbers"},400);
      await setCode(env.DB,code);
      await env.DB.prepare("DELETE FROM admin_sessions").run();
      return json({ok:true});
    }
    if(body.action==="unlock-link"){ // Diana only: secure link from email/push alert
      const r=await useUnlockToken(env,body.token);
      return r.ok?json({ok:true,message:"Ban lifted ✅ You can log in now."}):json({error:"link expired or already used"},403);
    }
    if(body.action==="login"){
      const st=await securityStatus(env,request,"admin",body.deviceId);
      if(st.locked)return json({error:"Admin locked for 24 hours after 2 wrong trials. Diana: use the secure link sent to your email/push, or lift it in admin Security from another device.",lockedUntil:st.until},429);
      const code=String(body.code||"").trim();
      if(!code)return json({error:"Enter your PIN first"},400); // empty = no trial used
      if(!(await checkCode(env,code))){
        const f=await recordFail(env,request,"admin",body.deviceId);
        return json({error:f.locked?"Wrong PIN. Admin is now locked for 24 hours. Diana has been alerted by email/push with a secure lift link."
          :"Wrong PIN. 1 trial left — one more wrong trial locks admin for 24 hours.",triesLeft:f.triesLeft,locked:f.locked},401);
      }
      await clearFails(env,request,"admin",body.deviceId);
      await env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at<datetime('now')").run();
      const token=hex(crypto.getRandomValues(new Uint8Array(32)));
      const exp=new Date(Date.now()+12*3600000).toISOString().slice(0,19).replace("T"," ");
      await env.DB.prepare("INSERT INTO admin_sessions (token_hash,expires_at) VALUES (?,?)").bind(await sha(token),exp).run();
      return json({ok:true,token});
    }
    if(body.action==="import-contacts"){ // owner bulk import (Diana's VCF): send-secret or admin session only
      const okSecret=env.SEND_SECRET&&request.headers.get("x-send-secret")===env.SEND_SECRET;
      if(!okSecret&&!(await authed(env,request)))return json({error:"unauthorized"},401);
      const list=Array.isArray(body.contacts)?body.contacts.slice(0,500):[];
      if(!list.length)return json({error:"no contacts"},400);
      // State/gender unknown for imported file: city 'Unknown', gender NULL.
      // All-download includes them; Premium state/gender filters honestly exclude unknown.
      // created_at backdated to a past drop so free download includes them immediately.
      const stmts=[];let invalid=0;
      for(const c of list){
        const phone=normalizePhone(c&&c.phone);
        let name=String((c&&c.name)||"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,80);
        if(!phone||!name){invalid++;continue;}
        name=contactName(name,phone,false);
        stmts.push(env.DB.prepare("INSERT OR IGNORE INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,NULL,'2026-12-25 19:00:00')").bind(name,phone,"Unknown"));
      }
      let inserted=0;
      if(stmts.length){const res=await env.DB.batch(stmts);for(const r of res)inserted+=(r.meta&&r.meta.changes)||0;}
      return json({ok:true,received:list.length,inserted,duplicates:stmts.length-inserted,invalid});
    }
    const ownerSecret=env.SEND_SECRET&&request.headers.get("x-send-secret")===env.SEND_SECRET;
    if(!(await authed(env,request))&&!(ownerSecret&&["remove-contacts","search-contacts"].includes(body.action)))
      return json({error:"login first"},401);

    if(body.action==="analytics"){return json({ok:true,analytics:await analytics(env)});}
    if(body.action==="settings-get"){return json({ok:true,settings:await getSettings(env.DB),sponsoredCfg:await sponsoredSettings(env.DB)});}
    if(body.action==="settings-save"){
      try{const settings=await saveSettings(env.DB,body.settings||{});
        return json({ok:true,settings});}catch(e){return json({error:e.message},400);}
    }
    if(body.action==="members"){
      const q="%"+String(body.query||"").trim().slice(0,60)+"%";
      const filter=["all","premium","free","hidden"].includes(body.filter)?body.filter:"all";
      const where=filter==="premium"?"AND p.phone IS NOT NULL":filter==="free"?"AND p.phone IS NULL":filter==="hidden"?"AND p.hidden=1":"";
      const {results}=await env.DB.prepare(
        `SELECT c.name,c.phone,c.city,c.gender,c.created_at,p.method,p.hidden,p.activated_at
         FROM contacts c LEFT JOIN premium p ON p.phone=c.phone
         WHERE (c.name LIKE ? OR c.phone LIKE ? OR c.city LIKE ?) ${where}
         ORDER BY c.id DESC LIMIT 200`).bind(q,q,q).all();
      return json({ok:true,members:results});
    }
    if(body.action==="push-diagnostics"){
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
      try{await env.DB.prepare("ALTER TABLE push_subscriptions ADD COLUMN phone TEXT").run();}catch(e){}
      try{await env.DB.prepare("ALTER TABLE push_subscriptions ADD COLUMN last_seen TEXT").run();}catch(e){}
      const {results}=await env.DB.prepare("SELECT endpoint,phone,created_at,last_seen FROM push_subscriptions ORDER BY created_at").all();
      return json({ok:true,configured:!!(env.VAPID_PUBLIC_KEY&&env.VAPID_PRIVATE_KEY),
        subscriptions:results.map(r=>({host:(()=>{try{return new URL(r.endpoint).host}catch{return "bad"}})(),
          tagged:!!r.phone,owner:r.phone==="+2347069260719",createdAt:r.created_at,lastSeen:r.last_seen||null}))});
    }
    if(body.action==="broadcast-push"){
      const text=String(body.text||"").trim().slice(0,180);
      if(!text)return json({error:"Write the notification first"},400);
      const j=await notifyBroadcast(env,{key:`admin-broadcast:${Date.now()}:${Math.random().toString(36).slice(2,8)}`,
        audience:body.premiumOnly?"premium":"all",body:text,url:"/"});
      if(j.error)return json({error:j.error},502);
      return json({ok:true,sent:j.sent||0,failed:j.failed||0,removed:j.removed||0,subscriptions:j.subscriptions||0,statuses:j.statuses||[]});
    }
    if(body.action==="list"){
      const {results}=await env.DB.prepare(
        `SELECT p.phone,p.method,p.hidden,p.activated_at,c.name,c.city,c.gender,(SELECT code FROM premium_codes WHERE used_by=p.phone AND COALESCE(revoked,0)=0 LIMIT 1) AS proof_code
         FROM premium p LEFT JOIN contacts c ON c.phone=p.phone ORDER BY p.activated_at DESC`).all();
      const codes=await env.DB.prepare("SELECT COUNT(*) AS n FROM premium_codes WHERE used_by IS NULL").first();
      const contacts=await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts").first();
      const pending=(await env.DB.prepare(
        `SELECT r.id,r.phone,r.created_at,c.name,c.city,c.gender FROM premium_requests r
         LEFT JOIN contacts c ON c.phone=r.phone WHERE r.status='pending' ORDER BY r.created_at ASC`).all()).results;
      const taskQueue=(await env.DB.prepare(
        `SELECT t.id,t.phone,t.kind,t.mime,t.size,t.created_at,c.name,c.city,c.gender FROM task_submissions t
         LEFT JOIN contacts c ON c.phone=t.phone WHERE t.status='pending' ORDER BY t.created_at ASC`).all()).results;
      await sweepExpired(env);
      const sponsoredQueue=(await env.DB.prepare(
        `SELECT a.id,a.phone,a.business,a.ad_text,a.paid,a.payment_method,a.price_ngn,a.days,a.created_at,c.name,c.city,
           (a.image_data IS NOT NULL) AS has_image
         FROM sponsored_ads a LEFT JOIN contacts c ON c.phone=a.phone
         WHERE a.status='pending' ORDER BY a.created_at ASC`).all()).results;
      const sponsoredLive=(await env.DB.prepare(
        `SELECT a.id,a.phone,a.business,a.ad_text,a.paid,a.price_ngn,a.days,a.starts_at,a.ends_at,c.name,c.city,
           (a.image_data IS NOT NULL) AS has_image
         FROM sponsored_ads a LEFT JOIN contacts c ON c.phone=a.phone
         WHERE a.status='live' ORDER BY a.ends_at ASC`).all()).results;
      const sponsoredCfg=await sponsoredSettings(env.DB);
      const reviews=(await env.DB.prepare(
        `SELECT r.id,r.rating,r.category,r.message,r.name,r.phone,r.status,r.created_at,c.city,
           EXISTS(SELECT 1 FROM premium p WHERE p.phone=r.phone) AS is_premium
         FROM reviews r LEFT JOIN contacts c ON c.phone=r.phone
         ORDER BY (r.status='new') DESC, r.id DESC LIMIT 200`).all()).results;
      const newReviews=reviews.filter(r=>r.status==="new").length;
      const security=await securityOverview(env.DB);
      // Decided proofs whose private video could not be deleted yet
      // (Issue 90): visible here with a retry action, never silent.
      const proofDeleteFailed=(await env.DB.prepare(
        "SELECT id,phone,status,proof_delete_error,decided_at FROM task_submissions WHERE status<>'pending' AND COALESCE(proof_deleted,0)=0 AND proof_delete_error IS NOT NULL ORDER BY id DESC LIMIT 50").all()).results;
      return json({premium:results,pending,taskQueue,sponsoredQueue,sponsoredLive,sponsoredCfg,reviews,newReviews,
        pendingCount:pending.length+taskQueue.length+sponsoredQueue.length+newReviews,unusedCodes:codes?.n??0,totalContacts:contacts?.n??0,security,proofDeleteFailed});
    }
    if(body.action==="activate"||body.action==="deactivate"){
      const phone=normalizePhone(body.phone);
      if(!phone)return json({error:"bad phone"},400);
      if(body.action==="activate"){
        const note=await activatePremiumAndNotify(env,phone,"owner-admin");
        const pay=paymentFrom(body,(await getSettings(env.DB)).premiumPriceNgn);
        // Revenue only on a genuinely new activation (Issue 87).
        if(pay.collected&&note.newlyVerified)await recordRevenue(env.DB,{ref:`premium-manual:${phone}:${Date.now()}`,kind:"premium",method:"owner-admin",phone,amountNgn:pay.amountNgn});
        await ensureProofCode(env.DB,phone);
        await env.DB.prepare("UPDATE premium_requests SET status='approved',decided_at=datetime('now') WHERE phone=? AND status='pending'").bind(phone).run();
        return json({ok:true,phone,premium:true,alreadyRecorded:pay.collected&&!note.newlyVerified,...note});
      }
      await env.DB.prepare("DELETE FROM premium WHERE phone=?").bind(phone).run();
      await revokeCodes(env.DB,phone); // old proof cannot reactivate (Issue 80)
      await env.DB.prepare("UPDATE premium_requests SET status='rejected',decided_at=datetime('now') WHERE phone=? AND status='pending'").bind(phone).run().catch(()=>{});
      return json({ok:true,phone,premium:false});
    }
    if(body.action==="approve"||body.action==="reject"){
      const phone=normalizePhone(body.phone);
      if(!phone)return json({error:"bad phone"},400);
      let note=null;
      const alreadyPremium=await isPremium(env.DB,phone);
      if(body.action==="reject"&&alreadyPremium){
        // Stale queue entry for a paying member (Issue 94): close it
        // quietly, never tell them they are not Premium.
        await env.DB.prepare("UPDATE premium_requests SET status='approved',decided_at=datetime('now') WHERE phone=? AND status='pending'").bind(phone).run();
        const left0=await env.DB.prepare("SELECT COUNT(*) AS n FROM premium_requests WHERE status='pending'").first();
        return json({ok:true,phone,premium:true,alreadyPremium:true,pendingCount:left0?.n??0});
      }
      if(body.action==="approve"){
        const reqRow=await env.DB.prepare("SELECT id FROM premium_requests WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(phone).first();
        note=await activatePremiumAndNotify(env,phone,"owner-approved");
        const pay=paymentFrom(body,(await getSettings(env.DB)).premiumPriceNgn);
        // Unique per request, and no revenue for a repeat approve with
        // no pending request and no new activation (Issue 87).
        if(pay.collected&&(reqRow||note.newlyVerified))await recordRevenue(env.DB,{ref:reqRow?`premium-request:${reqRow.id}`:`premium-approved:${phone}:${Date.now()}`,kind:"premium",method:"owner-approved",phone,amountNgn:pay.amountNgn});
        await ensureProofCode(env.DB,phone);}
      await env.DB.prepare("UPDATE premium_requests SET status=?,decided_at=datetime('now') WHERE phone=? AND status='pending'")
        .bind(body.action==="approve"?"approved":"rejected",phone).run();
      if(body.action==="reject")await notifyUserEvent(env,phone,
        "Payment not approved yet ❌\nSend clear proof on WhatsApp, or earn Premium free by task.","/#premium");
      const left=await env.DB.prepare("SELECT COUNT(*) AS n FROM premium_requests WHERE status='pending'").first();
      return json({ok:true,phone,premium:body.action==="approve",pendingCount:left?.n??0,...(note||{})});
    }
    if(body.action==="task-proof"){ // Diana watches the private screen record
      const sub=await env.DB.prepare("SELECT * FROM task_submissions WHERE id=?").bind(+body.id||0).first();
      if(!sub)return json({error:"not found"},404);
      let bytes=null;
      if(sub.storage==="r2"&&env.PROOFS&&sub.r2_key){const o=await env.PROOFS.get(sub.r2_key);if(o)bytes=new Uint8Array(await o.arrayBuffer());}
      else{const {results}=await env.DB.prepare("SELECT data FROM task_chunks WHERE sub_id=? ORDER BY idx ASC").bind(sub.id).all();
        if(results.length){const parts=results.map(r=>new Uint8Array(r.data));bytes=new Uint8Array(parts.reduce((a,b)=>a+b.length,0));
          let off=0;for(const part of parts){bytes.set(part,off);off+=part.length;}}}
      if(!bytes)return json({error:"proof file gone (already decided)"},410);
      // Whitelisted type only + nosniff (Issue 103): crafted bytes can
      // never be sniffed/rendered as markup on this origin.
      const SAFE={"video/mp4":"mp4","video/quicktime":"mov","video/webm":"webm","video/x-m4v":"m4v"};
      const mime=String(sub.mime||"").toLowerCase();
      const ext=SAFE[mime];
      return new Response(bytes,{headers:{
        "content-type":ext?mime:"application/octet-stream",
        "cache-control":"no-store","x-content-type-options":"nosniff",
        "content-disposition":ext?`inline; filename="task-proof.${ext}"`:'attachment; filename="task-proof.bin"',
        "content-security-policy":"sandbox"}});
    }
    if(body.action==="task-proof-delete-retry"){ // Issue 90 retry
      const sub=await env.DB.prepare("SELECT * FROM task_submissions WHERE id=?").bind(+body.id||0).first();
      if(!sub)return json({error:"not found"},404);
      if(sub.status==="pending")return json({error:"not decided yet"},409);
      const del=await deleteProof(env,sub);
      return json({ok:del.ok,id:sub.id,proofDeleted:del.ok,proofDeleteError:del.error},del.ok?200:502);
    }
    if(body.action==="task-approve"||body.action==="task-reject"){
      const peek=await env.DB.prepare("SELECT * FROM task_submissions WHERE id=? AND status='pending'").bind(+body.id||0).first();
      if(!peek)return json({error:"not waiting"},404);
      // Already Premium + reject = stale entry: close as approved,
      // no rejection notice to a paying member (Issue 94).
      const alreadyPremium=await isPremium(env.DB,peek.phone);
      const approve=body.action==="task-approve"||alreadyPremium;
      // Atomic claim (Issue 96): only one concurrent decision wins.
      const sub=await env.DB.prepare(
        "UPDATE task_submissions SET status=?,decided_at=datetime('now') WHERE id=? AND status='pending' RETURNING *")
        .bind(approve?"approved":"rejected",peek.id).first();
      if(!sub)return json({error:"not waiting"},409);
      let note=null;
      if(body.action==="task-approve"){
        note=await activatePremiumAndNotify(env,sub.phone,"task-earned");
        const pay=paymentFrom(body,(await getSettings(env.DB)).premiumPriceNgn);
        if(pay.collected)await recordRevenue(env.DB,{ref:`task:${sub.id}`,kind:"premium",method:"task-earned",phone:sub.phone,amountNgn:pay.amountNgn});
        await ensureProofCode(env.DB,sub.phone);
      }
      // Private video deleted once TheBetCeo has decided; failure is
      // recorded + returned, with admin retry (Issue 90).
      const del=await deleteProof(env,sub);
      if(!approve)await notifyUserEvent(env,sub.phone,
        "Task not approved yet ❌\nPost again, record clearly (10–20 seconds), and upload again.","/#premium");
      const left=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM premium_requests WHERE status='pending')+(SELECT COUNT(*) FROM task_submissions WHERE status='pending') AS n").first();
      return json({ok:true,phone:sub.phone,premium:approve||alreadyPremium,alreadyPremium,
        proofDeleted:del.ok,proofDeleteError:del.error,pendingCount:left?.n??0,...(note||{})});
    }
    if(body.action==="search-contacts"){
      const q="%"+String(body.query||"").trim().slice(0,60)+"%";
      const {results}=await env.DB.prepare(
        "SELECT name,phone,city,gender,created_at FROM contacts WHERE name LIKE ? OR phone LIKE ? ORDER BY id DESC LIMIT 50")
        .bind(q,q).all();
      return json({contacts:results});
    }
    if(body.action==="remove-contacts"){
      // Diana's removal list: phones array or pasted text, one per line.
      const raw=Array.isArray(body.phones)?body.phones:String(body.text||"").split(/[\s,;]+/);
      let phones=[...new Set(raw.map(x=>normalizePhone(x)).filter(Boolean))];
      let nameMatched=0;
      if(Array.isArray(body.names)&&body.names.length){
        const wanted=new Set(body.names.map(n=>String(n).trim().toLowerCase()));
        const {results}=await env.DB.prepare("SELECT name,phone FROM contacts").all();
        const base=n=>{let b=String(n||"").trim(),prev;
          do{prev=b;b=b.replace(/^(?:✅\s*)+/,"").replace(/(?:\s*✅)+$/,"").replace(/(?:\s*\.TBC)+$/i,"").trim();}while(b!==prev);
          return b.toLowerCase();};
        const matched=results.filter(c=>wanted.has(base(c.name))).map(c=>c.phone);
        nameMatched=matched.length;
        phones=[...new Set([...phones,...matched])];
      }
      if(!phones.length)return json({error:"no valid numbers"},400);
      // Mass deletion guard (Issue 99): a common name can match
      // thousands. Above 500 total, require explicit confirmation
      // with the matched count first — never delete silently.
      if(phones.length>500&&body.confirm!==true)
        return json({error:`This matches ${phones.length} numbers. Confirm to remove them all.`,
          needConfirm:true,matched:phones.length,nameMatched,
          preview:phones.slice(0,20)},409);
      if(phones.length>5000)return json({error:"too many numbers at once (max 5000)",matched:phones.length},400);
      let removed=0;const notFound=[];
      for(const phone of phones){
        if(phone==="+2347069260719"){notFound.push(phone+" (owner, kept)");continue;}
        const r=await env.DB.prepare("DELETE FROM contacts WHERE phone=?").bind(phone).run();
        if(r.meta&&r.meta.changes>0)removed++;else notFound.push(phone);
        // Clean phone records REGARDLESS of whether a contact row
        // existed (Issue 99): no premium/proof orphans left behind.
        await env.DB.prepare("DELETE FROM premium WHERE phone=?").bind(phone).run().catch(()=>{});
        await revokeCodes(env.DB,phone);
        await env.DB.prepare("DELETE FROM profile_photos WHERE phone=?").bind(phone).run().catch(()=>{});
        await env.DB.prepare("DELETE FROM premium_requests WHERE phone=?").bind(phone).run().catch(()=>{});
        await env.DB.prepare("UPDATE push_subscriptions SET phone=NULL WHERE phone=?").bind(phone).run().catch(()=>{});
      }
      const total=await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts").first();
      return json({ok:true,removed,notFound,matched:phones.length,totalContacts:total?.n??0});
    }
    if(body.action==="sponsored-image"){ // Diana previews the ad picture
      const row=await env.DB.prepare("SELECT image_mime,image_data FROM sponsored_ads WHERE id=?").bind(+body.id||0).first();
      if(!row||!row.image_data)return json({error:"no picture"},404);
      return new Response(row.image_data,{headers:{"content-type":row.image_mime||"image/jpeg","cache-control":"no-store","x-content-type-options":"nosniff"}});
    }
    if(body.action==="sponsored-settings"){
      const price=Math.round(+body.priceNgn),days=Math.round(+body.days),slots=Math.round(+body.maxSlots);
      if(!(price>=100&&price<=1000000)||!(days>=1&&days<=365)||!(slots>=1&&slots<=50))
        return json({error:"Price ₦100+, days 1-365, slots 1-50."},400);
      await env.DB.prepare("UPDATE sponsored_settings SET price_ngn=?,days=?,max_slots=? WHERE id=1").bind(price,days,slots).run();
      return json({ok:true,sponsoredCfg:{priceNgn:price,days,maxSlots:slots}});
    }
    if(body.action==="sponsored-preview"){ // Preview (examples = 5/5 full) / Live toggle
      await ensureSponsoredTables(env.DB);
      const on=body.preview?1:0;
      const cfg=await sponsoredSettings(env.DB);
      const ends=on?new Date(Date.now()+(cfg.days||7)*864e5).toISOString().slice(0,19).replace("T"," "):null;
      await env.DB.prepare("UPDATE sponsored_settings SET preview_full=?,preview_ends_at=? WHERE id=1").bind(on,ends).run();
      if(!on&&cfg.showExample){const live=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first();
        await notifySlotFree(env,{key:`slot-free:preview-live:${Date.now()}`,
          slotsLeft:cfg.maxSlots-(live?.n||0),maxSlots:cfg.maxSlots});}
      return json({ok:true,previewFull:!!on,previewEndsAt:ends});
    }
    if(body.action==="sponsored-example"||body.action==="sponsored-section"){
      const show=body.show?1:0;
      // Hide Sponsored section = whole section/nav/apply hidden. Shown =
      // real ads, or 3 EXAMPLE awareness cards + apply when top is empty.
      await ensureSponsoredTables(env.DB);
      await env.DB.prepare("UPDATE sponsored_settings SET section_hidden=?,show_example=1,preview_full=0,preview_ends_at=NULL WHERE id=1").bind(show?0:1).run();
      return json({ok:true,showExample:!!show,sectionVisible:!!show,previewFull:false});
    }
    if(["sponsored-approve","sponsored-reject","sponsored-extend","sponsored-remove"].includes(body.action)){
      await sweepExpired(env);
      const ad=await env.DB.prepare("SELECT * FROM sponsored_ads WHERE id=?").bind(+body.id||0).first();
      if(!ad)return json({error:"ad not found"},404);
      const cfg=await sponsoredSettings(env.DB);
      if(body.action==="sponsored-approve"){
        if(ad.status!=="pending")return json({error:"not waiting"},409);
        if(!(await isPremium(env.DB,ad.phone)))return json({error:"Only verified members can post Sponsored ads ⭐ This advertiser is not verified yet."},403);
        const days=ad.days||cfg.days;
        const ends=new Date(Date.now()+days*86400000).toISOString().slice(0,19).replace("T"," ");
        // Atomic slot claim (Issue 96): the live-count check and the
        // status flip are one statement, so two concurrent approvals
        // cannot both take the last slot.
        const claimed=await env.DB.prepare(
          `UPDATE sponsored_ads SET status='live',starts_at=datetime('now'),ends_at=?,decided_at=datetime('now'),expired_notified=0
           WHERE id=? AND status='pending'
             AND (SELECT COUNT(*) FROM sponsored_ads WHERE status='live')<?
           RETURNING id`).bind(ends,ad.id,cfg.maxSlots).first();
        if(!claimed)
          return json({error:`Top section is full (${cfg.maxSlots} slots). Wait for one to expire, remove one, or raise max slots.`},409);
        const pay=paymentFrom(body,ad.price_ngn||cfg.priceNgn);
        if(pay.collected)await recordRevenue(env.DB,{ref:`sponsored:${ad.id}`,kind:"sponsored",method:ad.payment_method||"collected",phone:ad.phone,adId:ad.id,amountNgn:pay.amountNgn});
        const pushSent=await notifyUserEvent(env,ad.phone,
          `Sponsored ⭐ is LIVE\nYour ad \u201c${ad.business}\u201d is now at the very top of TheBetCeo 📲 for ${days===7?"a week":days+" days"}.`,"/#sponsored");
        const nowLive=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first();
        const broadcast=await notifyNewAdLive(env,{...ad,ends_at:ends},{liveCount:nowLive?.n||0,maxSlots:cfg.maxSlots});
        return json({ok:true,id:ad.id,status:"live",endsAt:ends,pushSent,broadcast});
      }
      if(body.action==="sponsored-reject"){
        if(ad.status!=="pending")return json({error:"not waiting"},409);
        await env.DB.prepare("UPDATE sponsored_ads SET status='rejected',decided_at=datetime('now') WHERE id=?").bind(ad.id).run();
        const pushSent=await notifyUserEvent(env,ad.phone,
          "Sponsored ⭐ not approved yet ❌\nCheck your payment proof / ad picture and message TheBetCeo on WhatsApp.","/#sponsored");
        return json({ok:true,id:ad.id,status:"rejected",pushSent});
      }
      if(body.action==="sponsored-extend"){
        if(!(await isPremium(env.DB,ad.phone)))return json({error:"Only verified members can post Sponsored ads ⭐ This advertiser is not verified yet."},403);
        const extra=Math.min(365,Math.max(1,Math.round(+body.days)||cfg.days));
        const base=ad.status==="live"&&ad.ends_at&&new Date(ad.ends_at.replace(" ","T")+"Z")>new Date()
          ?new Date(ad.ends_at.replace(" ","T")+"Z"):new Date();
        const live=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live' AND id<>?").bind(ad.id).first();
        if(ad.status!=="live"&&(live?.n??0)>=cfg.maxSlots)
          return json({error:`Top section is full (${cfg.maxSlots} slots).`},409);
        const ends=new Date(base.getTime()+extra*86400000).toISOString().slice(0,19).replace("T"," ");
        await env.DB.prepare("UPDATE sponsored_ads SET status='live',starts_at=COALESCE(starts_at,datetime('now')),ends_at=?,expired_notified=0 WHERE id=?")
          .bind(ends,ad.id).run();
        const pay=paymentFrom(body,ad.price_ngn||cfg.priceNgn);
        if(pay.collected)await recordRevenue(env.DB,{ref:`sponsored-extend:${ad.id}:${ends}`,kind:"sponsored",method:"extend-collected",phone:ad.phone,adId:ad.id,amountNgn:pay.amountNgn});
        const pushSent=await notifyUserEvent(env,ad.phone,
          `Sponsored ⭐ extended\nYour ad \u201c${ad.business}\u201d stays at the top until ${ends.slice(0,10)}.`,"/#sponsored");
        if(ad.status!=="live"){const nowLive=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first();
          await notifyNewAdLive(env,{...ad,ends_at:ends},{liveCount:nowLive?.n||0,maxSlots:cfg.maxSlots});}
        return json({ok:true,id:ad.id,status:"live",endsAt:ends,pushSent});
      }
      // remove
      const wasLive=ad.status==="live";
      await env.DB.prepare("UPDATE sponsored_ads SET status='removed',decided_at=datetime('now') WHERE id=?").bind(ad.id).run();
      if(wasLive){const left=await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored_ads WHERE status='live'").first();
        await notifySlotFree(env,{key:`slot-free:removed:${ad.id}:${Date.now()}`,
          slotsLeft:cfg.maxSlots-(left?.n||0),maxSlots:cfg.maxSlots});}
      const pushSent=await notifyUserEvent(env,ad.phone,
        `Sponsored ⭐ removed\nYour ad \u201c${ad.business}\u201d has left the top of the page. Message TheBetCeo on WhatsApp if this is a mistake.`,"/#sponsored");
      return json({ok:true,id:ad.id,status:"removed",pushSent});
    }
    if(body.action==="review-status"){
      const status=["new","read","replied","done"].includes(body.status)?body.status:null;
      if(!status)return json({error:"bad status"},400);
      await env.DB.prepare("UPDATE reviews SET status=? WHERE id=?").bind(status,+body.id||0).run();
      return json({ok:true,id:+body.id,status});
    }
    if(body.action==="review-delete"){
      await env.DB.prepare("DELETE FROM reviews WHERE id=?").bind(+body.id||0).run();
      return json({ok:true,id:+body.id});
    }
    if(body.action==="lift-ban"){
      await liftBan(env.DB,String(body.kind||""),String(body.keyHash||""));
      return json({ok:true});
    }
    if(body.action==="tag-owner-push"){ // tag Diana's push sub so security alerts reach only her
      const endpoint=String(body.endpoint||"");
      if(/^https:\/\//.test(endpoint)){
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
        try{await env.DB.prepare("ALTER TABLE push_subscriptions ADD COLUMN phone TEXT").run();}catch(e){}
        await env.DB.prepare("UPDATE push_subscriptions SET phone='+2347069260719' WHERE endpoint=?").bind(endpoint).run();
      }
      return json({ok:true});
    }
    if(body.action==="untag-owner-push"){
      // Remove owner alerts from THIS device only: clear the owner tag on
      // the given endpoint (never a member's tag). Authenticated admin
      // only (general gate above); panel also deletes/unsubscribes locally.
      const endpoint=String(body.endpoint||"");
      if(!/^https:\/\//.test(endpoint)||endpoint.length>1000)
        return json({error:"bad endpoint"},400);
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
      try{await env.DB.prepare("ALTER TABLE push_subscriptions ADD COLUMN phone TEXT").run();}catch(e){}
      const r=await env.DB.prepare(
        "UPDATE push_subscriptions SET phone=NULL WHERE endpoint=? AND phone='+2347069260719'")
        .bind(endpoint).run();
      return json({ok:true,untagged:!!r.meta?.changes});
    }
    if(body.action==="make-code"){
      // Buyer binding: admin panel sends phone/buyerPhone — the code then
      // redeems ONLY on that number (premium.js checks bound_phone). No
      // buyer supplied = legacy unbound code; a supplied-but-invalid
      // buyer is a 400 and creates nothing (no code, no revenue).
      const buyerRaw=body.buyerPhone??body.phone;
      const boundPhone=buyerRaw===undefined||buyerRaw===null||buyerRaw===""
        ?null:normalizePhone(buyerRaw);
      if(buyerRaw&&!boundPhone)
        return json({error:"Enter the buyer's correct WhatsApp number — the code is made for that number."},400);
      const code="TBC-"+[...crypto.getRandomValues(new Uint8Array(10))].map(b=>"ABCDEFGHJKMNPQRSTUVWXYZ23456789"[b%31]).join("");
      await env.DB.prepare("INSERT INTO premium_codes (code,bound_phone) VALUES (?,?)").bind(code,boundPhone).run();
      const pay=paymentFrom(body,(await getSettings(env.DB)).premiumPriceNgn);
      if(pay.collected)await recordRevenue(env.DB,{ref:`code:${code}`,kind:"premium",method:"code",amountNgn:pay.amountNgn});
      return json({code,boundPhone,paymentCollected:pay.collected,amountNgn:pay.amountNgn},201);
    }
    if(body.action==="change-code"){
      if(env.ADMIN_KEY||env.ADMIN_CODE)return json({error:"Admin PIN is set in Cloudflare secret ADMIN_KEY. Change it there (Pages > Settings > Variables and secrets), then redeploy."},400);
      const code=String(body.newCode||"").trim();
      if(code.length<6||!/^[A-Za-z0-9]{6,64}$/.test(code))return json({error:"code must be at least 6 letters/numbers"},400);
      await setCode(env.DB,code);
      // Revoke every session (Issue 91): rotating the code must kick
      // out a stolen token immediately, not at its 12h expiry.
      await env.DB.prepare("DELETE FROM admin_sessions").run();
      return json({ok:true,message:"Owner code changed. All sessions signed out — log in with the new code."});
    }
    return json({error:"bad action"},400);
  }catch(e){return json({error:"server error"},500);}
}
