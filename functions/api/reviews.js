// /api/reviews — review / feedback from end of main page.
// Rating + category (issue/idea/opinion) + message. Issue 131: a claimed
// phone/name is only presented as that person when an ownership proof
// (x-proof-code / x-task-claim / x-photo-token header, or proofCode /
// claim / photoToken field) verifies it; otherwise the review is stored
// and pushed clearly labelled UNVERIFIED and the saved contact's name is
// never auto-filled. Diana push-notified; spam rate-limited.
import {normalizePhone,ensureTables} from "./contacts.js";
import {rateLimited} from "./security.js";
import {notifyOwner} from "./notify.js";
import {hasOwnershipProof} from "./sponsored.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export async function ensureReviewTables(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT, rating INTEGER, category TEXT NOT NULL DEFAULT 'opinion',
    message TEXT NOT NULL, name TEXT, phone TEXT,
    status TEXT NOT NULL DEFAULT 'new', created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
  // Additive: 1 only when the phone was proof-verified at submission.
  try{await db.prepare("ALTER TABLE reviews ADD COLUMN verified INTEGER NOT NULL DEFAULT 0").run();}catch(e){}
}
const clean=(s,max)=>String(s||"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,max);
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
  if(!body||typeof body!=="object"||Array.isArray(body))return json({error:"bad json"},400);
  try{
    await ensureTables(env.DB);await ensureReviewTables(env.DB);
    // Invalid rating/category are rejected (400, nothing stored), never
    // clamped/defaulted into a different review. Rating stays optional:
    // missing/null/0 = no stars; anything present must be a whole 1-5.
    if(body.category!==undefined&&body.category!==null&&body.category!==""&&
       !["issue","idea","opinion"].includes(body.category))
      return json({error:"Choose a category: issue, idea or opinion."},400);
    const category=body.category||"opinion";
    let rating=null;
    if(body.rating!==undefined&&body.rating!==null&&body.rating!==""&&body.rating!==0){
      const n=typeof body.rating==="number"||typeof body.rating==="string"
        ?Number(body.rating):NaN;
      if(!Number.isInteger(n)||n<1||n>5)
        return json({error:"Tap 1 to 5 stars to rate."},400);
      rating=n;
    }
    const message=clean(body.message,1000);
    if(message.length<3)return json({error:"Write a short message first."},400);
    if(await rateLimited(env,request,"review",3,3600))
      return json({error:"You have sent a few already — thank you 🙏 Try again later."},429);
    const phone=normalizePhone(body.phone||"")||null;
    let name=clean(body.name,80)||null;
    const verified=!!phone&&await hasOwnershipProof(env.DB,phone,{
      proofCode:request.headers.get("x-proof-code")||body.proofCode||body.proof||"",
      claim:request.headers.get("x-task-claim")||body.claim||"",
      photoToken:request.headers.get("x-photo-token")||body.photoToken||""});
    if(verified&&!name){ // auto person from saved contact — proven only
      const c=await env.DB.prepare("SELECT name FROM contacts WHERE phone=?").bind(phone).first();
      if(c)name=String(c.name).replace(/(?:\.TBC)+$/i,"").trim();
    }
    if(!verified)name=name?`${name} (unverified)`:"Unverified reviewer";
    // Double-tap dedupe: identical review from same phone/name in 10 min.
    const dupe=await env.DB.prepare(
      `SELECT id FROM reviews WHERE message=? AND IFNULL(phone,'')=IFNULL(?,'')
         AND created_at>datetime('now','-10 minutes') ORDER BY id DESC LIMIT 1`)
      .bind(message,phone).first();
    if(dupe)return json({ok:true,id:dupe.id,deduped:true,verified,
      message:"Thank you 🙏 TheBetCeo has received it."});
    const ins=await env.DB.prepare(
      "INSERT INTO reviews (rating,category,message,name,phone,verified) VALUES (?,?,?,?,?,?)")
      .bind(rating,category,message,name,phone,verified?1:0).run();
    const id=ins.meta?.last_row_id;
    await notifyOwner(env,{key:`review:${id}`,
      body:`New ${category} ${rating?"⭐".repeat(rating):""} review 💬${verified?"":" (UNVERIFIED sender)"}\n“${message.slice(0,120)}” — ${name}. Open Admin → Reviews.`,
      url:"/owner"});
    return json({ok:true,id,verified,message:"Thank you 🙏 TheBetCeo has received it."},201);
  }catch(e){return json({error:"server error"},500);}
}
