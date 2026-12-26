// /api/reviews — review / feedback from end of main page.
// Rating + category (issue/idea/opinion) + message; name/phone auto-filled
// from saved contact when known. Diana push-notified; spam rate-limited.
import {normalizePhone,ensureTables} from "./contacts.js";
import {rateLimited} from "./security.js";
import {notifyOwner} from "./notify.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export async function ensureReviewTables(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT, rating INTEGER, category TEXT NOT NULL DEFAULT 'opinion',
    message TEXT NOT NULL, name TEXT, phone TEXT,
    status TEXT NOT NULL DEFAULT 'new', created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
}
const clean=(s,max)=>String(s||"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,max);
export async function onRequest({request,env}){
  if(!env.DB)return json({error:"database not bound yet"},503);
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
  try{
    await ensureTables(env.DB);await ensureReviewTables(env.DB);
    const category=["issue","idea","opinion"].includes(body.category)?body.category:"opinion";
    const rating=Math.min(5,Math.max(0,Math.round(+body.rating)||0))||null;
    const message=clean(body.message,1000);
    if(message.length<3)return json({error:"Write a short message first."},400);
    if(await rateLimited(env,request,"review",3,3600))
      return json({error:"You have sent a few already — thank you 🙏 Try again later."},429);
    let phone=normalizePhone(body.phone||"")||null;
    let name=clean(body.name,80)||null;
    if(phone){ // auto person from saved contact
      const c=await env.DB.prepare("SELECT name FROM contacts WHERE phone=?").bind(phone).first();
      if(c&&!name)name=String(c.name).replace(/(?:\.TBC)+$/i,"").trim();
    }
    const ins=await env.DB.prepare(
      "INSERT INTO reviews (rating,category,message,name,phone) VALUES (?,?,?,?,?)")
      .bind(rating,category,message,name,phone).run();
    const id=ins.meta?.last_row_id;
    await notifyOwner(env,{key:`review:${id}`,
      body:`New ${category} ${rating?"⭐".repeat(rating):""} review 💬\n“${message.slice(0,120)}”${name?" — "+name:""} Open Admin → Reviews.`,
      url:"/owner"});
    return json({ok:true,id,message:"Thank you 🙏 TheBetCeo has received it."},201);
  }catch(e){return json({error:"server error"},500);}
}
