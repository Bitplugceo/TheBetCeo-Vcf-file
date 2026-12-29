// The owner's review of 2026-12-27: owner first, names, numbers, profile
// before download, PIN of 6 digits, ads, refunds, share text.
import assert from "node:assert/strict";
import {mockDB,readPage,ownerPhone,siteDomain,logIn,openHours} from "./helpers.test.mjs";
import {onRequest as contacts,looksReal,contactName} from "../functions/api/contacts.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as sendPush} from "../functions/api/send-push.js";
import {onRequest as middleware} from "../functions/_middleware.js";
import {issueDeviceToken} from "../functions/api/device-token.js";
import {saveSettings} from "../functions/api/settings.js";

const OWNER_NAME="TheBetCeo . OWNER ⭐️";
const H={"content-type":"application/json","cf-connecting-ip":"1.1.1.1"};
const post=(fn,env,body,headers={})=>fn({request:new Request("https://x/api",{method:"POST",headers:{...H,...headers},body:JSON.stringify(body)}),env});
const get=(env,q,headers={})=>contacts({request:new Request("https://x/api?"+q,{headers:{...H,...headers}}),env});

// ---- numbers: one place decides, page and server refuse the same length ----
for(const p of ["+2348031234567","+2347035551234","+2348139994321","+2349070000123"])assert.strictEqual(looksReal(p),true,p);
for(const p of ["+2348000000000","+2348011111111","+2348012345678","+2347098765432"])assert.strictEqual(looksReal(p),false,p);
{
  const env={DB:mockDB()};
  for(const phone of ["0803123456","080312345678","12345","","06031234567","08000000000","08011111111"]){
    const r=await post(contacts,env,{name:"Test",phone,city:"Lagos",gender:"male"});
    assert.strictEqual(r.status,400,"refused: "+phone);
    assert.match((await r.json()).message,/not complete or not a real Nigerian number/);
  }
  assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM contacts").get().n,0);
}

// ---- owner first, whatever is asked; inside the amount; never twice ----
{
  const env={DB:mockDB()};
  const add=async(name,phone,city,gender)=>{const r=await post(contacts,env,{name,phone,city,gender});assert.strictEqual(r.status,201);};
  const key=await logIn(env,"+2348031234567",{name:"Ade",gender:"male"});
  for(let i=0;i<12;i++)await add("Kano"+i,"0703555"+String(1200+i*7),"Kano","female");
  env.DB._db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348031234567','test')").run();
  const list=async q=>(await (await get(env,"action=list&phone=08031234567&"+q,{"x-device-token":key})).json()).contacts;
  for(const q of ["state=all","state=Kano","state=Yobe","gender=male","gender=female","premiumOnly=1","states=Kano,Oyo","mode=new&amount=1","mode=new&amount=10"]){
    const c=await list(q);
    assert.strictEqual(c[0].phone,ownerPhone(),"owner is number 1: "+q);
    assert.strictEqual(c[0].name,OWNER_NAME);
    assert.strictEqual(c.filter(x=>x.phone===ownerPhone()).length,1,"once only: "+q);
  }
  assert.strictEqual((await list("mode=new&amount=10")).length,10,"the owner counts inside the amount");
  assert.strictEqual((await list("state=Yobe")).length,1,"empty state: only the owner");
  let r=await post(contacts,env,{action:"mark-seen",phone:"08031234567",phones:[ownerPhone()]},{"x-device-token":key});
  assert.strictEqual(r.status,200);
  const again=await list("mode=new&amount=10");
  assert.ok(!again.some(x=>x.phone===ownerPhone()),"already saved: not given again");
  assert.strictEqual(again.length,10);
  // Many at once: one command, whatever the count.
  const many=Array.from({length:450},(_,i)=>"+23480"+String(31000000+i*13));
  r=await post(contacts,env,{action:"mark-seen",phone:"08031234567",phones:many},{"x-device-token":key});
  assert.strictEqual((await r.json()).marked,450);
  assert.strictEqual(env.DB._db.prepare("SELECT COUNT(*) n FROM download_seen WHERE phone='+2348031234567'").get().n,451);
  // A new name is not a new contact.
  await post(contacts,env,{action:"mark-seen",phone:"08031234567",phones:["+2347035551200"]},{"x-device-token":key});
  env.DB._db.prepare("INSERT INTO premium (phone,method) VALUES ('+2347035551200','test')").run();
  assert.ok(!(await list("mode=new")).some(x=>x.phone==="+2347035551200"),"new star, same number: not sent again");
  assert.strictEqual((await list("mode=whole")).find(x=>x.phone==="+2347035551200").name,"Kano0 ⭐️","new downloaders get the new name at once");
}
for(const n of ["Ade","Ade.TBC","Ade ✅.TBC","Ade ⭐✅.TBC","⭐️ Ade ⭐️"]){
  assert.strictEqual(contactName(n,"+2348031234567",true),"Ade ⭐️");
  assert.strictEqual(contactName(n,"+2348031234567",false),"Ade.TBC");
}

// ---- gender and state before a download ----
{
  const env={DB:mockDB()},ph="+2348035550005";openHours(env.DB._db);
  await get(env,"action=count");await saveSettings(env.DB,{launchAt:"2026-12-01T00:00:00.000Z"});
  const set=(g,c)=>env.DB._db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES ('Imp',?,?,?) ON CONFLICT(phone) DO UPDATE SET city=excluded.city,gender=excluded.gender").run(ph,c,g);
  const key=await logIn(env,ph,{name:"Imp"}),K={"x-device-token":key};
  for(const [g,c] of [[null,"Lagos"],["female","Unknown"],[null,"Unknown"],["x","Lagos"]]){
    set(g,c);
    const r=await get(env,"action=list&state=all&phone="+encodeURIComponent(ph),K),j=await r.json();
    assert.strictEqual(r.status,403,g+"/"+c);assert.strictEqual(j.needProfile,true);assert.strictEqual(j.contacts,undefined);
    assert.strictEqual((await get(env,"action=count&phone="+encodeURIComponent(ph))).status,200,"counts still show");
  }
  set(null,"Unknown");
  let r=await post(contacts,env,{action:"set-gender",phone:ph,gender:"female",city:"Atlantis"},K);assert.strictEqual(r.status,400);
  r=await post(contacts,env,{action:"set-gender",phone:ph,gender:"female",city:"Oyo"});assert.strictEqual(r.status,401,"a stranger answers for nobody");
  r=await post(contacts,env,{action:"set-gender",phone:ph,gender:"female",city:"Oyo"},K);assert.strictEqual(r.status,200);
  assert.deepStrictEqual({...env.DB._db.prepare("SELECT gender,city FROM contacts WHERE phone=?").get(ph)},{gender:"female",city:"Oyo"},"saved in the database");
  await post(contacts,env,{action:"set-gender",phone:ph,gender:"female",city:"Kano"},K);
  assert.strictEqual(env.DB._db.prepare("SELECT city FROM contacts WHERE phone=?").get(ph).city,"Oyo","a saved state stays");
  assert.strictEqual((await get(env,"action=list&state=all&phone="+encodeURIComponent(ph),K)).status,200,"now the file opens");
}

// ---- Admin PIN: 6 digits, chosen in Admin, Cloudflare change wins ----
{
  const env={DB:mockDB(),ADMIN_KEY:"73519248",SEND_SECRET:"made-up"};
  const login=(code,deviceId="d",e=env)=>post(admin,e,{action:"login",code,deviceId});
  const len=async(e=env)=>(await (await post(admin,e,{action:"pin-length"})).json()).length;
  assert.strictEqual(await len(),8);
  const token=(await (await login("73519248")).json()).token;assert.ok(token);
  for(const bad of ["48291","4829137","48291370","abcdef","111111","123456","654321"])
    assert.strictEqual((await post(admin,env,{action:"change-code",newCode:bad},{"x-admin-token":token})).status,400,"not a PIN: "+bad);
  assert.strictEqual((await post(admin,env,{action:"change-code",newCode:"482913"})).status,401,"needs Admin");
  assert.strictEqual((await post(admin,env,{action:"change-code",newCode:"482913"},{"x-admin-token":token})).status,200);
  assert.strictEqual(await len(),6);
  assert.strictEqual((await login("73519248","d2")).status,401,"old PIN is closed");
  assert.strictEqual((await login("482913","d3")).status,200);
  const row=env.DB._db.prepare("SELECT * FROM admin_pin").get();
  assert.ok(!JSON.stringify(row).includes("482913"),"never stored as text");
  for(const change of [{ADMIN_KEY:"91827364"},{SEND_SECRET:"other"}]){
    const e={...env,...change};
    assert.strictEqual((await login(e.ADMIN_KEY,"d4",e)).status,200,"changed in Cloudflare: that PIN counts again");
    assert.strictEqual(await len(e),8);
  }
}

// ---- share text: one text, copied and shared in the same tap ----
{
  const text="Get more WhatsApp status views 🔥 Save contacts free here 👉 https://"+siteDomain()+" — download, save everybody, watch your views grow 📈";
  const html=readPage("index.html"),profile=readPage("profile.html");
  assert.ok(html.includes('window.__tbcShareText="'+text+'"'));assert.ok(profile.includes('SHARE_TEXT="'+text+'"'));
  assert.doesNotMatch(html.replace(/window\.__tbcShare=async function[\s\S]*?\n  \};/,""),/navigator\.share\(\{\s*(title|text|url)/,"no share button has its own words");
  const src=html.slice(html.indexOf("window.__tbcShareText="),html.indexOf("window.__tbcShareButton="));
  for(const [share,copy,want] of [["ok",true,"shared"],["cancel",true,"cancelled"],["cancel",false,"closed"],["none",true,"copied"],["none",false,"failed"],["broken",true,"copied"]]){
    const seen=[];const window={__tbcCopyText:async t=>{seen.push(["copy",t]);return copy;}};
    const navigator=share==="none"?{}:{share:async d=>{seen.push(["share",d.text]);if(share==="cancel")throw Object.assign(new Error("x"),{name:"AbortError"});if(share==="broken")throw new Error("x");}};
    new Function("window","navigator",src)(window,navigator);
    const p=window.__tbcShare();
    assert.deepStrictEqual(seen,share==="none"?[["copy",text]]:[["copy",text],["share",text]],"both start inside the tap: "+share);
    assert.strictEqual(await p,want);
  }
  assert.ok(html.includes('data-no-ad="1"')&&html.includes('"No ads yet"'));
  for(const page of [html,profile])assert.doesNotMatch(page,/Hide my number|Show my number/);
}

// ---- nothing for visitors that is not the site; no push by accident ----
{
  const run=p=>middleware({request:new Request("https://x"+p),env:{},next:async()=>new Response("site")});
  for(const p of ["/LOCKED-NOTES.md","/README.md","/tests/admin.test.mjs","/.github/workflows/tests.yml","/data/boxscores.json"])
    assert.strictEqual((await run(p)).status,404,p);
  for(const p of ["/","/profile","/api/contacts","/manifest.json"])assert.strictEqual(await (await run(p)).text(),"site",p);
  const env={DB:mockDB(),VAPID_PUBLIC_KEY:"a",VAPID_PRIVATE_KEY:"b",SEND_SECRET:"s"};
  for(const body of [{},{body:"  "}])assert.strictEqual((await post(sendPush,env,body,{"x-send-secret":"s"})).status,400);
}
console.log("owner-review tests pass");
