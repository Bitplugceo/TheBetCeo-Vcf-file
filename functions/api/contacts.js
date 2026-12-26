// Cloudflare Pages Function: /api/contacts  (D1 binding: DB)
// GET  ?action=count&state=Lagos|all   -> {count}
// GET  ?action=by-state                -> {total, states:{Lagos:11,...}}
// GET  ?action=list&state=Lagos|all    -> {contacts:[{id,name,phone,city}]}
// POST {name,phone,city}               -> 201 {ok} | 409 {error:"exists"} | 400
const STATES=["Abia","Adamawa","Akwa Ibom","Anambra","Bauchi","Bayelsa","Benue","Borno","Cross River","Delta","Ebonyi","Edo","Ekiti","Enugu","Gombe","Imo","Jigawa","Kaduna","Kano","Katsina","Kebbi","Kogi","Kwara","Lagos","Nasarawa","Niger","Ogun","Ondo","Osun","Oyo","Plateau","Rivers","Sokoto","Taraba","Yobe","Zamfara","FCT"];
const OWNER="+2347069260719";
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
export function normalizePhone(raw){let d=String(raw||"").replace(/\D/g,"");if(d.startsWith("00"))d=d.slice(2);if(d.startsWith("2340"))d="234"+d.slice(4);else if(!d.startsWith("234")){if(d.length===11&&d[0]==="0")d="234"+d.slice(1);else if(d.length===10)d="234"+d;}return /^234[789]\d{9}$/.test(d)?"+"+d:"";}
export async function onRequest({request,env}){
  if(!env.DB) return json({error:"database not bound yet"},503);
  const url=new URL(request.url);
  try{
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, city TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_contacts_city ON contacts(city)").run();
    if(request.method==="GET"){
      const action=url.searchParams.get("action")||"count";
      const state=url.searchParams.get("state")||"all";
      if(state!=="all"&&!STATES.includes(state)) return json({error:"bad state"},400);
      if(action==="count"){
        const row=state==="all"
          ? await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts").first()
          : await env.DB.prepare("SELECT COUNT(*) AS n FROM contacts WHERE city=?").bind(state).first();
        return json({count:row?.n??0});
      }
      if(action==="by-state"){
        const {results}=await env.DB.prepare("SELECT city,COUNT(*) AS n FROM contacts GROUP BY city").all();
        const states={};let total=0;for(const r of results){states[r.city]=r.n;total+=r.n;}
        return json({total,states});
      }
      if(action==="list"){
        const stmt=state==="all"
          ? env.DB.prepare("SELECT id,name,phone,city FROM contacts ORDER BY id ASC")
          : env.DB.prepare("SELECT id,name,phone,city FROM contacts WHERE city=? ORDER BY id ASC").bind(state);
        const {results}=await stmt.all();
        return json({contacts:results});
      }
      return json({error:"bad action"},400);
    }
    if(request.method==="POST"){
      let body;try{body=await request.json();}catch{return json({error:"bad json"},400);}
      const phone=normalizePhone(body.phone);
      const city=String(body.city||"").trim();
      let name=String(body.name||"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,80);
      if(!phone) return json({error:"bad phone"},400);
      if(!STATES.includes(city)) return json({error:"bad state"},400);
      if(!name) return json({error:"bad name"},400);
      name=phone===OWNER?"TheBetCeo":(name.replace(/\.TBC$/i,"").trim()+".TBC");
      try{
        await env.DB.prepare("INSERT INTO contacts (name,phone,city) VALUES (?,?,?)").bind(name,phone,city).run();
      }catch(e){
        if(/UNIQUE|constraint/i.test(String(e?.message||e))) return json({error:"exists"},409);
        throw e;
      }
      return json({ok:true},201);
    }
    return json({error:"method not allowed"},405);
  }catch(e){return json({error:"server error"},500);}
}
