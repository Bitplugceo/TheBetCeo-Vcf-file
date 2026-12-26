// /api/contacts D1 DB. Free: only contacts released at last Mon/Wed/Fri 20:00 Lagos drop.
// Premium (verified phone in premium table): anytime, all-states/whole, priority+verified in list.
const STATES=["Abia","Adamawa","Akwa Ibom","Anambra","Bauchi","Bayelsa","Benue","Borno","Cross River","Delta","Ebonyi","Edo","Ekiti","Enugu","Gombe","Imo","Jigawa","Kaduna","Kano","Katsina","Kebbi","Kogi","Kwara","Lagos","Nasarawa","Niger","Ogun","Ondo","Osun","Oyo","Plateau","Rivers","Sokoto","Taraba","Yobe","Zamfara","FCT"];
const OWNER="+2347069260719";
import {rateLimited,hasPhoneProof,writeGuard,sha256} from "./security.js";
import {getSettings,dropTimesFrom} from "./settings.js";
import {notifyBroadcast} from "./notify.js";
import {maybeNotifyTick} from "./notify-cron.js";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
// Every saved/downloaded name: exactly one .TBC suffix, verified badge
// AFTER the name (Name ✅.TBC). Strips repeated ✅ / .TBC, never doubles.
export function contactName(name,phone,premium){
  let base=String(name||"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim();
  // Normalize to a fixed point (Issue 106): strip ✅ badges and .TBC
  // suffixes in ANY repeated combination ("A ✅.TBC ✅.TBC" -> "A"),
  // then add back exactly one of each as appropriate.
  let prev;
  do{prev=base;
    base=base.replace(/^(?:✅\s*)+/,"")
             .replace(/(?:\s*✅)+$/,"")
             .replace(/(?:\s*\.TBC)+$/i,"")
             .trim();
  }while(base!==prev);
  if(phone===OWNER)base="TheBetCeo";
  else base=(base||"Contact")+".TBC";
  if(!premium)return base;
  return base.endsWith(".TBC")?base.slice(0,-4)+" ✅.TBC":base+" ✅";
}
export function normalizePhone(raw){let d=String(raw||"").replace(/\D/g,"");if(d.startsWith("00"))d=d.slice(2);if(d.startsWith("2340"))d="234"+d.slice(4);else if(!d.startsWith("234")){if(d.length===11&&d[0]==="0")d="234"+d.slice(1);else if(d.length===10)d="234"+d;}return /^234[789]\d{9}$/.test(d)?"+"+d:"";}
// Drops Mon(1)/Wed(3)/Fri(5) 20:00 Africa/Lagos = 19:00 UTC. Returns {last,next} Dates.
export function dropTimes(now=new Date()){
  const drops=[];
  for(let off=-8;off<=8;off++){const d=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+off,19,0,0));if([1,3,5].includes(d.getUTCDay()))drops.push(d);}
  drops.sort((a,b)=>a-b);
  const last=[...drops].reverse().find(d=>d<=now)||drops[0];
  const next=drops.find(d=>d>now);
  return {last,next};
}
const sqlTime=d=>d.toISOString().slice(0,19).replace("T"," ");
export async function ensureTables(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, city TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_contacts_city ON contacts(city)").run();
  try{await db.prepare("ALTER TABLE contacts ADD COLUMN gender TEXT").run();}catch(e){}
  await db.prepare("CREATE TABLE IF NOT EXISTS premium (phone TEXT PRIMARY KEY, hidden INTEGER NOT NULL DEFAULT 0, method TEXT, activated_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
}
export async function isPremium(db,phone){ if(!phone) return false; const r=await db.prepare("SELECT phone FROM premium WHERE phone=?").bind(phone).first(); return !!r; }
export async function onRequest(ctx){
  const {request,env}=ctx;
  if(!env.DB) return json({error:"database not bound yet"},503);
  const url=new URL(request.url);
  try{
    await ensureTables(env.DB);
    if(request.method==="GET"){ maybeNotifyTick(env,ctx);
      const action=url.searchParams.get("action")||"count";
      const state=url.searchParams.get("state")||"all";
      if(state!=="all"&&!STATES.includes(state)) return json({error:"bad state"},400);
      const phone=normalizePhone(url.searchParams.get("phone")||"");
      const premium=await isPremium(env.DB,phone);
      const siteSettings=await getSettings(env.DB);const {last,next}=dropTimesFrom(siteSettings);
      const LAUNCH=new Date("2026-12-26T08:15:00Z"); const cutoff=premium?null:sqlTime(last>LAUNCH?last:LAUNCH);
      const meta={premium,nextDrop:next.toISOString(),lastDrop:last.toISOString(),waiting:!premium,settings:{premiumPriceNgn:siteSettings.premiumPriceNgn,announcement:siteSettings.announcement,maintenance:siteSettings.maintenance}};
      const gender=(url.searchParams.get("gender")||"all").toLowerCase();
      if(!["all","male","female"].includes(gender)) return json({error:"bad gender"},400);
      // Free: everyone (all states, all gender) but only contacts released at Mon/Wed/Fri 8pm drop.
      // Premium: anytime + specific state + gender filter.
      // Same rule for list, count AND by-state (Issue 89): filtered
      // counts are part of the Premium value, not a free leak.
      if(!premium&&(state!=="all"||gender!=="all"))
        return json({error:"premium batch",message:"Free is everybody together at Mon/Wed/Fri 8pm drop. Premium ₦1,000 one-time: specific state, Male/Female filter, anytime.",...meta},403);
      // visible = not hidden by premium owner; free also only released (created_at<=cutoff)
      const gfilter=gender==="all"?"":" AND contacts.gender='"+gender+"'";
      const vis="NOT EXISTS (SELECT 1 FROM premium p WHERE p.phone=contacts.phone AND p.hidden=1)"+(cutoff?" AND contacts.created_at<=?":"");
      if(action==="count"){
        const q="SELECT COUNT(*) AS n FROM contacts WHERE "+vis+gfilter+(state==="all"?"":" AND city=?");
        const binds=[...(cutoff?[cutoff]:[]),...(state==="all"?[]:[state])];
        const row=await env.DB.prepare(q).bind(...binds).first();
        // how many new contacts are waiting for next drop (teaser count only, no numbers)
        const w=premium?{n:0}:await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts WHERE created_at>? AND NOT EXISTS (SELECT 1 FROM premium p WHERE p.phone=contacts.phone AND p.hidden=1)").bind(cutoff).first();
        return json({count:row?.n??0,waitingCount:w?.n??0,filters:{state,gender},...meta});
      }
      if(action==="by-state"){
        // Honour the same state/gender filters as list/count (Issue 89).
        const binds=[...(cutoff?[cutoff]:[]),...(state==="all"?[]:[state])];
        const {results}=await env.DB.prepare("SELECT city,COUNT(*) AS n FROM contacts WHERE "+vis+gfilter+(state==="all"?"":" AND city=?")+" GROUP BY city").bind(...binds).all();
        const states={};let total=0;for(const r of results){states[r.city]=r.n;total+=r.n;}
        return json({total,states,filters:{state,gender},...meta});
      }
      if(action==="list"){
        // Scraping / download-spam guard (Issue 93): generous for real
        // downloads and retries, hard stop for bulk harvesting.
        if(await rateLimited(env,request,"contacts-list",60,3600))
          return json({error:"too many downloads from this connection, try again later",...meta},429);
        // Explicit pagination (Issue 100): never silently truncate.
        // Default page keeps the old whole-file behaviour (50,000);
        // total/truncated/nextOffset say plainly when more remain.
        const limit=Math.min(50000,Math.max(1,Math.round(+url.searchParams.get("limit"))||50000));
        const offset=Math.max(0,Math.round(+url.searchParams.get("offset"))||0);
        const where=`${vis}${gfilter}${state==="all"?"":" AND city=?"}`;
        const binds=[...(cutoff?[cutoff]:[]),...(state==="all"?[]:[state])];
        const totalRow=await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts WHERE "+where).bind(...binds).first();
        const total=totalRow?.n??0;
        const q=`SELECT contacts.id,contacts.name,contacts.phone,contacts.city,contacts.gender,
          EXISTS(SELECT 1 FROM premium p WHERE p.phone=contacts.phone) AS is_premium
          FROM contacts WHERE ${where}
          ORDER BY is_premium DESC, contacts.id ASC LIMIT ? OFFSET ?`;
        const {results}=await env.DB.prepare(q).bind(...binds,limit,offset).all();
        const truncated=offset+results.length<total;
        // One download event per phone/IP+filter per 10 minutes, so
        // retries and scrapers cannot inflate analytics (Issue 93).
        try{await env.DB.prepare("CREATE TABLE IF NOT EXISTS download_events (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT, premium INTEGER NOT NULL DEFAULT 0, state TEXT, gender TEXT, n INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
        try{await env.DB.prepare("ALTER TABLE download_events ADD COLUMN ip_hash TEXT").run();}catch(e){}
        const ipHash=await sha256("ip:"+(request.headers.get("cf-connecting-ip")||request.headers.get("x-forwarded-for")||"unknown"));
        const recent=await env.DB.prepare(
          "SELECT id FROM download_events WHERE ip_hash=? AND state=? AND gender=? AND created_at>datetime('now','-10 minutes') LIMIT 1")
          .bind(ipHash,state,gender).first();
        if(!recent)
          await env.DB.prepare("INSERT INTO download_events (phone,premium,state,gender,n,ip_hash) VALUES (?,?,?,?,?,?)").bind(phone||null,premium?1:0,state,gender,results.length,ipHash).run();}catch(e){}
        const contacts=results.map(c=>({...c,premium:!!c.is_premium,
          name:contactName(c.name,c.phone,!!c.is_premium)}));
        return json({contacts,total,truncated,nextOffset:truncated?offset+results.length:null,
          filters:{state,gender},...meta});
      }
      return json({error:"bad action"},400);
    }
    if(request.method==="POST"){
      if(await rateLimited(env,request,"register",15,3600)) return json({error:"too many registrations from this connection, try again later"},429);
      let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
      const phone=normalizePhone(body.phone);
      if(body.action==="set-gender"){ // Settings: store gender in D1 for Male/Female filtering
        const gender=String(body.gender||"").toLowerCase();
        if(!phone) return json({error:"bad phone"},400);
        if(!["male","female"].includes(gender)) return json({error:"bad gender"},400);
        // Maintenance pauses this write too (Issues 88/107).
        const paused=await writeGuard(env,"registration");
        if(paused)return json({error:paused},403);
        const cur=await env.DB.prepare("SELECT gender FROM contacts WHERE phone=?").bind(phone).first();
        if(!cur) return json({error:"number not registered yet — save your contact first"},404);
        if(cur.gender===gender)return json({ok:true,gender}); // idempotent
        // First set (imported contacts with no gender yet) stays open —
        // that is the profile-page flow. CHANGING a saved gender needs
        // owner proof, so nobody can move another person between the
        // Male/Female Premium filters (Issue 88).
        if(cur.gender){
          const adminProof=env.SEND_SECRET&&request.headers.get("x-send-secret")===env.SEND_SECRET;
          if(!adminProof&&!(await hasPhoneProof(env,phone,body)))
            return json({error:"proof required",message:"Your gender is already saved. Message TheBetCeo on WhatsApp to change it."},403);
        }
        await env.DB.prepare("UPDATE contacts SET gender=? WHERE phone=?").bind(gender,phone).run();
        return json({ok:true,gender});
      }
      const paused=await writeGuard(env,"registration");
      if(paused)return json({error:paused},403);
      const city=String(body.city||"").trim();
      let name=String(body.name||"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,80);
      if(!phone) return json({error:"bad phone"},400);
      if(!STATES.includes(city)) return json({error:"bad state"},400);
      if(!name) return json({error:"bad name"},400);
      const gender=String(body.gender||"").toLowerCase();
      if(!["male","female"].includes(gender)) return json({error:"bad gender"},400);
      name=contactName(name,phone,false);
      try{ await env.DB.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES (?,?,?,?)").bind(name,phone,city,gender).run(); }
      catch(e){ if(/UNIQUE|constraint/i.test(String(e?.message||e))) return json({error:"exists"},409); throw e; }
      // Premium instant notification: new contact just joined
      // (deduped to one push per 10 minutes so a rush never spams).
      const p=notifyBroadcast(env,{key:`new-contact-premium:${Math.floor(Date.now()/600e3)}`,
        audience:"premium",body:"New contact just joined 🔥\nPremium: download anytime, no waiting",url:"/#download"}).catch(()=>{});
      if(ctx.waitUntil)ctx.waitUntil(p);else await p;
      return json({ok:true},201);
    }
    return json({error:"method not allowed"},405);
  }catch(e){return json({error:"server error"},500);}
}
