import assert from "node:assert/strict";
import {mockDB,makeDocument,makeStorage,flush,readPage,ownerPhone,siteDomain,ownerLocal,validJpegBytes,validPngBytes,validWebpBytes} from "./helpers.test.mjs";
import {onRequest as photo,MAX_PHOTO_BYTES} from "../functions/api/profile-photo.js";
import {onRequest as contacts,contactName} from "../functions/api/contacts.js";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as premiumApi} from "../functions/api/premium.js";
import {onRequest as taskApi} from "../functions/api/task.js";

const env={DB:mockDB()};
const jpegA=validJpegBytes(0x11);
const jpegB=validJpegBytes(0x44);
const png=validPngBytes();
const webp=validWebpBytes();
const PROOF="TBC-PROOF1234";
const up=(phone,bytes,type="image/jpeg",headers={})=>{const fd=new FormData();
 fd.append("phone",phone);fd.append("photo",new File([bytes],"p.jpg",{type}));
 return photo({request:new Request("https://x/api/profile-photo",{method:"POST",
  headers:{"cf-connecting-ip":"3.3.3.3",...headers},body:fd}),env});};
const readPhoto=(phone,headers={})=>photo({request:new Request(
  "https://x/api/profile-photo?phone="+phone,{headers}),env});
const bytesOf=async r=>[...new Uint8Array(await r.arrayBuffer())];

// Register Ada + premium proof code (first upload needs ownership proof)
const req=(body,ip="4.4.4.4")=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":ip},body:JSON.stringify(body)});
let r=await contacts({request:req({name:"Ada",phone:"08031234567",city:"Lagos",gender:"female"}),env});
assert.strictEqual(r.status,201);
const regDevice=(await r.clone().json()).deviceToken;
assert.match(regDevice,/^[0-9a-f]{64}$/,"registration auto-issues secure device token");
assert.match(r.headers.get("set-cookie")||"",/tbc-device-token=[0-9a-f]{64}.*HttpOnly/,
  "device token cookie mirror is HttpOnly");
await env.DB.prepare("INSERT INTO premium (phone,method) VALUES ('+2348031234567','paystack')").run();
await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, used_by TEXT)").run();
await env.DB.prepare("INSERT INTO premium_codes (code,used_by) VALUES (?,?)")
  .bind(PROOF,"+2348031234567").run();

// fake image rejected; unproven first upload rejected (no squatting)
r=await up("08031234567",new TextEncoder().encode("not a photo"),"image/jpeg",
  {"x-proof-code":PROOF});
assert.strictEqual(r.status,415);
// AUTOMATIC (Diana LOCKED): registered number uploads with NO proof,
// NO Admin unlock — but unproven gets device token ONLY, never the
// photo ownership token.
r=await up("08031234567",jpegA);
assert.strictEqual(r.status,201,"automatic first upload, no proof prompt");
const unprovenJ=await r.json();
assert.strictEqual(unprovenJ.token,null,"unproven upload never receives photo token");
assert.strictEqual(unprovenJ.deviceToken,null,"a number that already has a phone key gives no key to another phone");
// Unregistered number still registers first.
r=await up("08039999999",jpegA);
assert.strictEqual(r.status,403,"unregistered number cannot upload");
// Registration device token uploads proven — fresh photo token too.
r=await up("08031234567",jpegA,"image/jpeg",{"x-device-token":regDevice});
assert.strictEqual(r.status,200,"device token change automatic");
const autoJ=await r.json();
assert.match(autoJ.deviceToken,/^[0-9a-f]{64}$/,"fresh device token returned silently");
assert.match(autoJ.token,/^[0-9a-f]{48}$/,"proven upload returns photo token");
// Wrong device token = unproven automatic change: previous picture
// backed up, still no photo token handed out.
r=await up("08031234567",jpegB,"image/jpeg",{"x-device-token":"f".repeat(64)});
assert.strictEqual(r.status,200,"automatic change even without credential");
assert.strictEqual((await r.json()).token,null,"wrong-token change gets no photo token");
assert.ok(env.DB._db.prepare(
  "SELECT phone FROM profile_photos_backup WHERE phone='+2348031234567'").get(),
  "previous picture backed up before unproven change");
// first upload with proof issues a strong private token (150)
r=await up("08031234567",jpegA,"image/jpeg",{"x-proof-code":PROOF});
assert.strictEqual(r.status,200);
const {token}=await r.json();
assert.match(token,/^[0-9a-f]{48}$/,"token is 24 random bytes hex, not guessable");
const stored=env.DB._db.prepare(
  "SELECT token_hash,mime FROM profile_photos WHERE phone='+2348031234567'").get();
assert.notStrictEqual(stored.token_hash,token,"token never stored in plaintext");
const digest=[...new Uint8Array(await crypto.subtle.digest(
  "SHA-256",new TextEncoder().encode(token)))]
  .map(b=>b.toString(16).padStart(2,"0")).join("");
assert.strictEqual(stored.token_hash,digest,"stored hash is sha256(token)");
// private: no token / wrong token cannot read or change; bytes unchanged
r=await readPhoto("08031234567");assert.strictEqual(r.status,401);
r=await readPhoto("08031234567",{"x-photo-token":"wrong"});assert.strictEqual(r.status,401);
// owner token reads EXACT bytes A
r=await readPhoto("08031234567",{"x-photo-token":token});
assert.strictEqual(r.status,200);assert.strictEqual(r.headers.get("content-type"),"image/jpeg");
assert.match(r.headers.get("cache-control"),/private/);
assert.deepStrictEqual(await bytesOf(r),[...jpegA],"photo bytes roundtrip exact");
// replacement with distinct bytes B: read back B, not A
r=await up("08031234567",jpegB,"image/jpeg",{"x-photo-token":token});
assert.strictEqual(r.status,200);
const tokenB=(await r.clone().json()).token;
assert.match(tokenB,/^[0-9a-f]{48}$/);assert.notStrictEqual(tokenB,token,"photo token rotates");
r=await readPhoto("08031234567",{"x-photo-token":tokenB});
assert.deepStrictEqual(await bytesOf(r),[...jpegB],"replaced photo bytes exact");
// oversize rejected and previous photo retained
const big=new Uint8Array(MAX_PHOTO_BYTES+1);big.set([0xff,0xd8,0xff,0xe0]);
r=await up("08031234567",big,"image/jpeg",{"x-photo-token":tokenB});
assert.strictEqual(r.status,413,"oversize photo rejected");
r=await readPhoto("08031234567",{"x-photo-token":tokenB});
assert.deepStrictEqual(await bytesOf(r),[...jpegB],"oversize attempt kept old photo");
// PNG and WebP accepted with correct type + exact bytes
r=await up("08031234567",png,"image/png",{"x-photo-token":tokenB});
assert.strictEqual(r.status,200);
const tokenP=(await r.clone().json()).token;
r=await readPhoto("08031234567",{"x-photo-token":tokenP});
assert.strictEqual(r.headers.get("content-type"),"image/png");
assert.deepStrictEqual(await bytesOf(r),[...png]);
r=await up("08031234567",webp,"image/webp",{"x-photo-token":tokenP});
assert.strictEqual(r.status,200);
const tokenW=(await r.clone().json()).token;
r=await readPhoto("08031234567",{"x-photo-token":tokenW});
assert.strictEqual(r.headers.get("content-type"),"image/webp");
assert.deepStrictEqual(await bytesOf(r),[...webp]);
// another user's token cannot read Ada's photo
await env.DB.prepare("INSERT INTO premium_codes (code,used_by) VALUES ('TBC-BOBPROOF99','+2348039876543')").run();
r=await up("08039876543",jpegA,"image/jpeg",{"x-proof-code":"TBC-BOBPROOF99"});
assert.strictEqual(r.status,201);
const bobToken=(await r.json()).token;
assert.notStrictEqual(bobToken,tokenW,"tokens differ per user");
r=await readPhoto("08031234567",{"x-photo-token":bobToken});
assert.strictEqual(r.status,401,"another user's token cannot read the photo");

// Verified badge AFTER name in downloaded list
r=await contacts({request:new Request("https://x/api/contacts?action=list&phone=08031234567",{headers:{"x-device-token":regDevice}}),env});
const list=(await r.json()).contacts;
assert.strictEqual(list[0].name,"TheBetCeo . OWNER ⭐️","owner is number 1 in every file");
assert.strictEqual(list[1].name,"Ada ⭐️"); // Premium: star only, no .TBC
// .TBC exactly once, badge after name only; owner derived (167)
assert.strictEqual(contactName("Ada","+2348031234567",false),"Ada.TBC");
assert.strictEqual(contactName("Ada.TBC.TBC","+2348031234567",false),"Ada.TBC");
assert.strictEqual(contactName("⭐✅ Ada ⭐✅.TBC","+2348031234567",true),"Ada ⭐️");
assert.strictEqual(contactName("Whatever",ownerPhone(),true),"TheBetCeo . OWNER ⭐️");
assert.strictEqual(contactName("Whatever",ownerPhone(),false),"TheBetCeo . OWNER ⭐️");


// ---- Premium upgrades (Diana 2026-12-26): premium-only file, multi-state,
// verified directory, amount/history UI ----
{
  const db=env.DB._db;
  db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES ('Bola','+2348031111111','Oyo','female')").run();
  db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES ('Chidi','+2348032222222','FCT','male')").run();
  db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348032222222','task')").run();
  const get=async q=>(await contacts({request:new Request("https://x/api/contacts?"+q,{headers:{"x-device-token":regDevice}}),env})).json();
  const getR=q=>contacts({request:new Request("https://x/api/contacts?"+q,{headers:{"x-device-token":regDevice}}),env});
  let j=await get("action=list&phone=08031234567&premiumOnly=1");
  assert.deepStrictEqual(j.contacts.map(c=>c.phone).sort(),["+2348031234567","+2348032222222",ownerPhone()].sort(),"premium-only file excludes free Bola");
  assert.ok(j.contacts.every(c=>/ ⭐️$/.test(c.name)&&!/✅|\.TBC/.test(c.name)),"premium names end with the star only");
  j=await get("action=list&phone=08031234567&states=Oyo,FCT");
  assert.strictEqual(j.contacts[0].phone,ownerPhone());assert.deepStrictEqual(j.contacts.slice(1).map(c=>c.city).sort(),["FCT","Oyo"],"multiple states together in one file");
  j=await get("action=count&phone=08031234567&states=Lagos,Oyo,FCT&premiumOnly=1");
  assert.strictEqual(j.count,2,"multi-state premium-only count");
  assert.strictEqual(j.premiumEarlyDrop,undefined,"no early-6pm meta (anytime covers it)");
  j=await get("action=directory&phone=08031234567&q=Chidi");
  assert.deepStrictEqual(j.members.map(m=>m.phone),["+2348032222222"],"verified directory search finds premium member");
  j=await get("action=directory&phone=08031234567&q=Bola");
  assert.deepStrictEqual(j.members,[],"directory excludes non-premium");
  for(const q of ["action=list&phone=08031111111&premiumOnly=1",
                  "action=list&phone=08031111111&states=Oyo,FCT",
                  "action=directory&phone=08031111111&q=Ada"]){
    const rr=await getR(q);assert.strictEqual(rr.status,403,"free user blocked: "+q);}
  const rr=await getR("action=list&phone=08031234567&states=Lagos,Atlantis");
  assert.strictEqual(rr.status,400,"bad multi-state rejected");
  const page=readPage("index.html");
  for(const needle of ['id="pick-premium-only"','id="pick-amount"','type="number"','Type the exact amount','mark-seen','mode=',
    'id="multi-states"','id="directory-q"','id="download-history"','tbc-download-history',
    "Premium-only file","Multiple states together","Download anytime, anyday","no duplicates"])
    assert.ok(page.includes(needle),"premium upgrade UI: "+needle);
  db.prepare("DELETE FROM contacts WHERE phone IN ('+2348031111111','+2348032222222')").run();
  db.prepare("DELETE FROM premium WHERE phone='+2348032222222'").run();
}

// ---- Duplicate battle + typed amount (Diana 2026-12-26): server seen
// per number (device-token verified), New excludes, Whole repeats,
// typed amount exact unseen, variants dedupe to one card ----
{
  const db=env.DB._db;
  for(const [n,ph] of [["D1","+2347031112222"],["D1dup","07031112222"],
      ["D2","+2347033334444"],["D3","+2347035556666"],["D4","+2347037778888"]])
    db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES (?,?,?,?)")
      .run(n,ph,"Lagos","female");
  const hdr={"x-device-token":regDevice};
  const get=async(q,h=hdr)=>(await contacts({request:new Request(
    "https://x/api/contacts?"+q,{headers:h}),env})).json();
  const post=async(body,h=hdr)=>contacts({request:new Request("https://x/api/contacts",
    {method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":"4.4.4.4",...h},
     body:JSON.stringify(body)}),env});
  // mark D1 seen (local variant form) — server normalizes
  let rr=await post({action:"mark-seen",phone:"08031234567",phones:["07031112222","2347031112222"]});
  assert.strictEqual(rr.status,200,"mark-seen with device token");
  assert.strictEqual(db.prepare(
    "SELECT COUNT(*) n FROM download_seen WHERE phone='+2348031234567'").get().n,1,
    "variants collapse to one seen row");
  // stranger (no/wrong token) cannot mark or reset Ada's seen
  rr=await post({action:"mark-seen",phone:"08031234567",phones:["+2347033334444"]},{});
  assert.strictEqual(rr.status,403,"no token cannot mark another number seen");
  rr=await post({action:"reset-seen",phone:"08031234567"},{"x-device-token":"f".repeat(64)});
  assert.strictEqual(rr.status,403,"wrong token cannot reset seen");
  // New: D1 excluded, variant duplicate gone, typed amount exact
  let j=await get("action=list&mode=new&amount=2&phone=08031234567");
  assert.strictEqual(j.serverSeen,true);
  assert.strictEqual(j.contacts.length,2,"typed amount = exactly 2 unseen");
  assert.ok(!j.contacts.some(c=>c.phone==="+2347031112222"),"seen excluded from New");
  // mark those 2, next New gives the remaining unseen, never repeats
  const first=j.contacts.map(c=>c.phone);
  await post({action:"mark-seen",phone:"08031234567",phones:first});
  j=await get("action=list&mode=new&phone=08031234567");
  const rest=j.contacts.map(c=>c.phone);
  assert.ok(rest.includes("+2347037778888")||rest.length>=1,"rest stay New");
  assert.ok(!rest.some(ph=>first.includes(ph)||ph==="+2347031112222"),
    "New never repeats downloaded people");
  assert.strictEqual(new Set(rest).size,rest.length,"file deduped by normalized number");
  // Whole repeats intentionally, still one card per real number
  j=await get("action=list&mode=whole&phone=08031234567");
  const whole=j.contacts.map(c=>c.phone);
  assert.ok(whole.includes("+2347031112222"),"Whole repeats intentionally");
  assert.strictEqual(whole.filter(ph=>ph==="+2347031112222").length,1,
    "0706/234706 variants = one card in file");
  // bad typed amounts + free amount blocked
  for(const q of ["action=list&mode=new&amount=0&phone=08031234567",
                  "action=list&mode=new&amount=2.5&phone=08031234567",
                  "action=list&mode=new&amount=99999&phone=08031234567"]){
    rr=await contacts({request:new Request("https://x/api/contacts?"+q,{headers:hdr}),env});
    assert.strictEqual(rr.status,400,"bad amount rejected: "+q);}
  rr=await contacts({request:new Request(
    "https://x/api/contacts?action=list&mode=new&amount=2&phone=08031111111"),env});
  assert.strictEqual(rr.status,403,"typed amount is Premium");
  // filters + Premium-only: zero duplicates, seen still excluded
  j=await get("action=list&mode=new&amount=2&states=Lagos&gender=female&phone=08031234567");
  assert.strictEqual(new Set(j.contacts.map(c=>c.phone)).size,j.contacts.length,
    "state+gender filter file zero duplicates");
  assert.ok(!j.contacts.some(c=>first.includes(c.phone)),"filter New excludes seen");
  // Ada (only Premium member here) was in the first amount=2 file and
  // marked seen, so Premium-only New is empty; Whole shows her once.
  j=await get("action=list&mode=new&premiumOnly=1&amount=5&phone=08031234567");
  assert.deepStrictEqual(j.contacts,[],"Premium-only New empty once seen, zero duplicates");
  j=await get("action=list&mode=whole&premiumOnly=1&phone=08031234567");
  assert.deepStrictEqual(j.contacts.map(c=>c.phone),[ownerPhone(),"+2348031234567"],
    "Premium-only Whole repeats intentionally, one card");
  // Amount > unseen: ONLY the unseen, never padded with downloaded
  // people; zero unseen: clear no-new-contacts (Diana 2026-12-27).
  j=await get("action=list&mode=new&phone=08031234567");
  const unseenNow=j.contacts.map(c=>c.phone);
  j=await get("action=list&mode=new&amount="+(unseenNow.length+10)+"&phone=08031234567");
  assert.strictEqual(j.contacts.length,unseenNow.length,
    "amount above unseen returns only unseen, no duplicate fill");
  assert.strictEqual(j.fewerThanRequested,true,"fewerThanRequested flagged");
  assert.ok(!j.contacts.some(c=>first.includes(c.phone)||c.phone==="+2347031112222"),
    "short amount file contains no already-downloaded contact");
  await post({action:"mark-seen",phone:"08031234567",phones:unseenNow});
  j=await get("action=list&mode=new&amount=5&phone=08031234567");
  assert.deepStrictEqual(j.contacts,[],"zero unseen = empty amount file");
  assert.strictEqual(j.noNewContacts,true,"noNewContacts flagged at zero");
  assert.match(j.message,/No new contacts available at the moment/,
    "clear zero message, no duplicate fill");
  j=await get("action=list&mode=whole&amount=5&phone=08031234567");
  assert.deepStrictEqual(j.contacts,[],
    "amount is new-only even on Whole tab — never fills with seen");
  const page2=await (await import("node:fs")).promises.readFile(
    new URL("../index.html",import.meta.url),"utf8");
  assert.ok(page2.includes("No new contacts available at the moment"),
    "page shows clear zero message");
  assert.ok(page2.includes("No already-downloaded contacts were added"),
    "page states no duplicate fill");
  // reset with token clears server seen
  rr=await post({action:"reset-seen",phone:"08031234567"});
  assert.strictEqual(rr.status,200);
  j=await get("action=count&mode=new&phone=08031234567");
  assert.ok(j.count>=5,"after reset everybody is New again");
  db.prepare("DELETE FROM contacts WHERE phone LIKE '+234703%' OR phone='07031112222'").run();
  db.prepare("DELETE FROM download_seen WHERE phone='+2348031234567'").run();
}

// ---- 151: remove-contacts identity exact, owner kept, cleanup rows ----
{
  const db=env.DB._db;
  db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES ('Owner','"+ownerPhone()+"','Lagos','female')").run();
  db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES ('Bob','+2348039876543','Oyo','male')").run();
  db.prepare(`CREATE TABLE IF NOT EXISTS premium_requests
    (id INTEGER PRIMARY KEY AUTOINCREMENT,phone TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'pending')`).run();
  db.prepare("INSERT INTO premium_requests (phone) VALUES ('+2348031234567')").run();
  const aenv={DB:env.DB,ADMIN_CODE:"OwnerPin9"};
  let ar=await admin({request:req({action:"remove-contacts",phones:["08031234567"]},"5.5.5.5"),env:aenv});
  assert.strictEqual(ar.status,401,"remove requires admin auth");
  ar=await admin({request:req({action:"login",code:"OwnerPin9",deviceId:"d"},"5.5.5.5"),env:aenv});
  const atok=(await ar.json()).token;
  const areq=body=>new Request("https://x/api",{method:"POST",
    headers:{"content-type":"application/json","cf-connecting-ip":"5.5.5.5","x-admin-token":atok},
    body:JSON.stringify(body)});
  ar=await admin({request:areq({action:"search-contacts",query:"Ada"}),env:aenv});
  assert.deepStrictEqual((await ar.json()).contacts.map(c=>c.phone),["+2348031234567"]);
  ar=await admin({request:areq({action:"remove-contacts",
    text:"08031234567\n"+ownerLocal()+"\n08030000000"}),env:aenv});
  const aj=await ar.json();
  assert.strictEqual(aj.removed,1);
  assert.deepStrictEqual(aj.notFound,[ownerPhone()+" (owner, kept)","+2348030000000"],
    "notFound identifies owner-kept and unknown exactly");
  assert.strictEqual(aj.totalContacts,2,"Bob + owner remain");
  ar=await admin({request:areq({action:"search-contacts",query:"Ada"}),env:aenv});
  assert.deepStrictEqual((await ar.json()).contacts,[],"Ada gone");
  ar=await admin({request:areq({action:"search-contacts",query:"Owner"}),env:aenv});
  assert.deepStrictEqual((await ar.json()).contacts.map(c=>c.phone),[ownerPhone()],
    "owner contact kept");
  assert.strictEqual(db.prepare(
    "SELECT COUNT(*) n FROM premium WHERE phone='+2348031234567'").get().n,0,
    "removed contact's premium row cleaned");
  assert.strictEqual(db.prepare(
    "SELECT COUNT(*) n FROM profile_photos WHERE phone='+2348031234567'").get().n,0,
    "removed contact's photo cleaned");
  assert.strictEqual(db.prepare(
    "SELECT COUNT(*) n FROM premium_requests WHERE phone='+2348031234567'").get().n,0,
    "removed contact's requests cleaned");
  assert.ok(db.prepare("SELECT phone FROM contacts WHERE phone='+2348039876543'").get(),
    "unrelated contact untouched");
  const panel=readPage("admin-panel.html");
  assert.match(panel,/Remove contacts/);assert.match(panel,/remove-list/);
}

// ---- 152: execute profile page render free -> verified, share, gender ----
{
  const profile=readPage("profile.html");
  const doc=makeDocument(profile);
  const storage=makeStorage({"bitplug-my-phone":"+2348031234567"});
  const calls=[];
  let premiumNow=false;
  const fetchStub=async(url,opts={})=>{
    calls.push({url:String(url),body:opts.body?JSON.parse(opts.body):null});
    if(String(url).startsWith("/api/task"))
      return new Response(JSON.stringify({premium:premiumNow,
        status:premiumNow?"approved":"none",proofCode:premiumNow?PROOF:null,
        profile:{name:"Ada.TBC",phone:"+2348031234567",city:"Lagos",
          gender:calls.some(c=>c.body?.action==="set-gender")?"female":null,premium:premiumNow,verified:premiumNow,
          method:premiumNow?"paystack":null,since:premiumNow?"2026-12-26":null,
          registered:true}}),{status:200,headers:{"content-type":"application/json"}});
    return new Response(JSON.stringify({ok:true}),
      {status:200,headers:{"content-type":"application/json"}});
  };
  const shared=[],copied=[],SHARE="Get more WhatsApp status views 🔥 Save contacts free here 👉 https://"+siteDomain()+" — download, save everybody, watch your views grow 📈";
  const script=[...profile.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(m=>m[1]).sort((x,y)=>y.length-x.length)[0];
  const intervals=[];
  new Function("document","localStorage","location","history","window",
    "navigator","fetch","setInterval","setTimeout","requestAnimationFrame",
    "Image","FileReader",script)(
    doc,storage,{search:"",pathname:"/profile"},
    {replaceState(){}},
    {__tbcSetCookie(){},addEventListener(){},prompt(){}},
    {share:async d=>{shared.push(d);},clipboard:{writeText:async t=>{copied.push(t);}}},
    fetchStub,(fn,ms)=>{intervals.push(ms);return intervals.length;},()=>1,
    fn=>fn(),class{set src(v){this._src=v;if(this.onload)this.onload();}},
    class{readAsDataURL(){}});
  await flush();
  // Free render: visible elements exact
  assert.strictEqual(doc.getElementById("signin-form").hidden,true);
  assert.strictEqual(doc.getElementById("change-account").hidden,false);
  assert.match(doc.getElementById("name-row").innerHTML,/Ada\.TBC/);
  assert.doesNotMatch(doc.getElementById("name-row").innerHTML,/blue-badge/,
    "free user has no verified badge");
  assert.match(doc.getElementById("profile-pills").innerHTML,/Free account/);
  assert.strictEqual(doc.getElementById("share-box").hidden,true,"first the missing gender, then the share part");
  assert.strictEqual(doc.getElementById("task-link").hidden,false,"earn link shown for free");
  assert.strictEqual(doc.getElementById("gender-settings").hidden,false,
    "gender settings shown until saved");
  assert.strictEqual(doc.getElementById("verified-banner").hidden,true,
    "no verified banner for free user");
  // Gender save: fetch exact + local flag written (dead handler would fail)
  doc.getElementById("settings-gender").value="female";
  await doc.getElementById("gender-save").click();await flush();
  const genderCall=calls.find(c=>c.body?.action==="set-gender");
  assert.deepStrictEqual(genderCall.body,
    {action:"set-gender",phone:"+2348031234567",gender:"female"});
  assert.strictEqual(storage.data["tbc-gender-saved-+2348031234567"],undefined,"only the server says it is saved");
  await doc.getElementById("profile-check").click();await flush();
  assert.strictEqual(doc.getElementById("gender-settings").hidden,true,"answered: never asked again");
  assert.strictEqual(doc.getElementById("share-box").hidden,false,"share is there for everybody (owner 2026-12-27)");
  assert.ok(!doc.body.classList.contains("share-fixed"),"only Premium has it fixed at the bottom");
  // Becomes premium: poll/check re-renders verified state
  premiumNow=true;
  await doc.getElementById("profile-check").click();await flush();
  assert.match(doc.getElementById("name-row").innerHTML,
    /Ada\.TBC<\/span><svg class="blue-badge"/,"badge AFTER name when verified");
  assert.match(doc.getElementById("profile-pills").innerHTML,/Premium forever/);
  assert.match(doc.getElementById("profile-pills").innerHTML,/Verified account/);
  assert.strictEqual(doc.getElementById("share-box").hidden,false,"share shown for verified");
  assert.strictEqual(doc.getElementById("task-link").hidden,true,"earn link hidden for verified");
  assert.strictEqual(doc.getElementById("profile-status").hidden,true);
  assert.strictEqual(doc.getElementById("proof-code").hidden,true,
    "proof code never displayed (automatic device token)");
  assert.strictEqual(doc.getElementById("proof-code-value").textContent,"");
  assert.strictEqual(storage.data["bitplug-premium"],undefined,"no local premium flag ever");
  // Share handler really shares
  await doc.getElementById("share-btn").click();await flush();
  assert.strictEqual(shared.length,1,"share handler invoked navigator.share");
  assert.deepStrictEqual(shared[0],{text:SHARE});
  assert.deepStrictEqual(copied,[SHARE],"the same words are on the clipboard");
  assert.ok(intervals.includes(15000),"15s poll interval registered");
  // Brand wording still present in markup
  assert.match(profile,/Share the page to your loved ones/);
  assert.match(profile,/Activated by TheBetCeo/);
  assert.doesNotMatch(profile,/Activated by Diana|Diana verifies/);
  assert.match(profile,/\[hidden\]\{display:none!important\}/);
  assert.match(profile,/tbc-photo-data-/);
  assert.match(profile,/x-proof-code/);
  assert.doesNotMatch(profile,/Enter your proof code/,
    "LOCKED: no proof-code prompt ever for picture upload");
  assert.match(profile,/tbc-device-token-/,"device token stored silently");
  assert.match(profile,/x-device-token/,"device token sent automatically");
}

// ---- 152: execute index applyPremiumView free/verified/revoked ----
{
  const html=readPage("index.html");
  const fnText=html.match(/let removedNodes=null[\s\S]*?window\.__applyPremiumView=applyPremiumView;/);
  assert.ok(fnText,"applyPremiumView extractable");
  const doc=makeDocument(html);
  const card=doc.getElementById("premium-card"),keep=doc.getElementById("verified-keep");
  const selling=doc.getElementById("premium-compare");
  for(const id of ["profile-card","open-profile"]){
    const el=doc.getElementById(id);el.dataset.populated="1";card.appendChild(el);
  }
  card.appendChild(keep);card.appendChild(selling);
  const nav=doc.getElementById("nav-premium");
  doc.body.appendChild(nav);
  // Diana LOCKED: Hide my number removed EVERYWHERE (main + profile).
  assert.strictEqual(doc.getElementById("premium-hide"),null,
    "no premium-hide element on main");
  assert.doesNotMatch(html,/Hide my number|Show my number again/,
    "no hide-number wording on main");
  const window={};
  new Function("$","document","window","resetPremiumPickers","store",
    fnText[0]+"\nreturn applyPremiumView;")(
    id=>doc.getElementById(id),doc,window,()=>{},
    {get:()=>null,set:()=>{}});
  const apply=window.__applyPremiumView;
  assert.strictEqual(typeof apply,"function");
  // Free: selling sections stay
  apply(false);
  assert.ok(card.children.includes(selling),"free view keeps selling sections");
  assert.strictEqual(keep.hidden,true);
  // Verified: selling removed, keep visible, nav gone
  apply(true);
  assert.ok(!card.children.includes(selling),"verified view removes selling sections");
  assert.strictEqual(keep.hidden,false);
  assert.ok(keep.children.includes(doc.getElementById("profile-card")));
  assert.strictEqual(nav.removed,true,"premium nav removed for verified");
  assert.ok(doc.documentElement.classList.contains("verified-member"));
  // Revoked/stale: everything restored without reload
  apply(false);
  assert.ok(card.children.includes(selling),"revoked view restores selling sections");
  assert.ok(!doc.documentElement.classList.contains("verified-member"));
  assert.match(html,/Share the page to your loved ones/);
  assert.doesNotMatch(html,/Diana reviews|Diana is reviewing|Diana verifies/);
}

// ---- LOCKED design: verified sections gone forever, owner regression ----
{
  const html=readPage("index.html"),profile=readPage("profile.html");
  assert.match(html,/classList\.add\("owner-mode"\);document\.documentElement\.classList\.add\("verified-member"\)/,
    "owner mode is verified-member pre-paint (no flash)");
  assert.doesNotMatch(html,/bitplug-premium"\)==="1"&&!myPhone\(\)/,
    "missing saved number must never clear verified flag");
  assert.match(html,/if\(window\.__tbcOwner\)applyPremiumView\(true\)/,
    "owner path only removes selling sections at startup");
  assert.doesNotMatch(html,/bitplug-premium"\)==="1"/,"local flag never grants Premium");
  assert.match(html,/removeItem\("bitplug-premium"\)/,"stale local flag deleted on load");
  // Notice Close topmost: above install/setup, first modal priority
  assert.match(html,/\.overlay \{[^}]*z-index:97/,"notice above install/setup sheets");
  assert.ok(html.indexOf('["overlay","note-close"]')<html.indexOf('["install-sheet","install-close"]'),
    "notice modal priority above install sheet (Close never inert)");
  assert.match(html,/tbc-my-phone/,"phone persists in cookie across app partitions");
  assert.match(profile,/html\.verified-member #task-link,html\.verified-member #signin-form/,
    "profile premium/task entry hidden pre-paint for verified");
  assert.match(profile,/tbc-my-phone/,"profile restores phone cookie");
}
// STRICT identity: stranger typing Premium number = free, blocked.
{
  const ph="+2348031234567";
  await env.DB.prepare("INSERT OR IGNORE INTO premium (phone,method) VALUES (?,?)").bind(ph,"paystack").run();
  const {issueDeviceToken}=await import("../functions/api/device-token.js");
  const idToken=await issueDeviceToken(env.DB,ph);
  let rr=await premiumApi({request:new Request("https://x/api/premium?phone="+encodeURIComponent(ph)),env});
  let jj=await rr.json();
  assert.strictEqual(jj.premium,false,"no token: Premium not shown/granted");
  assert.strictEqual(jj.identityRequired,true);
  rr=await premiumApi({request:new Request("https://x/api/premium?phone="+encodeURIComponent(ph),
    {headers:{"x-device-token":"f".repeat(64)}}),env});
  assert.strictEqual((await rr.json()).premium,false,"wrong token blocked");
  rr=await premiumApi({request:new Request("https://x/api/premium?phone="+encodeURIComponent(ph),
    {headers:{"x-device-token":idToken}}),env});
  assert.strictEqual((await rr.json()).premium,true,"identity token device gets Premium");
  rr=await contacts({request:new Request(
    "https://x/api/contacts?action=list&state=Lagos&phone="+encodeURIComponent(ph)),env});
  assert.strictEqual(rr.status,403,"stranger filtered download blocked");
  assert.strictEqual((await rr.json()).premium,false);
  rr=await contacts({request:new Request(
    "https://x/api/contacts?action=list&state=Lagos&phone="+encodeURIComponent(ph),
    {headers:{"x-device-token":idToken}}),env});
  assert.strictEqual(rr.status,200,"identity device filtered download ok");
  rr=await taskApi({request:new Request("https://x/api/task?phone="+encodeURIComponent(ph)),env});
  jj=await rr.json();
  assert.strictEqual(jj.premium,false,"task/profile stranger sees free");
  assert.strictEqual(jj.profile.premium,false);
}

// Identity any-token + queue clear (Diana 2026-12-27 test run):
// stale header token must not block valid cookie; owner cookie is a
// separate name; activation clears pending task + receipt queues.
{
  const ph="+2348039998888";
  let rr=await contacts({request:req({name:"Testy",phone:"08039998888",city:"Lagos",gender:"male"},"5.5.5.5"),env});
  assert.strictEqual(rr.status,201);
  const tok=(await rr.clone().json()).deviceToken;
  await env.DB.prepare("INSERT OR IGNORE INTO premium (phone,method) VALUES (?,?)").bind(ph,"owner-approved").run();
  // stale/wrong header + valid user cookie -> premium-only amount=2 works
  rr=await contacts({request:new Request(
    "https://x/api/contacts?action=list&mode=new&premiumOnly=1&amount=2&phone="+encodeURIComponent(ph),
    {headers:{"x-device-token":"f".repeat(64),cookie:"tbc-device-token="+tok}}),env});
  assert.strictEqual(rr.status,200,"valid cookie wins over stale header token");
  let jj=await rr.json();
  assert.strictEqual(jj.premium,true);
  assert.ok(jj.contacts.length>=1&&jj.contacts.length<=2,"premium-only amount=2 returns up to 2");
  // owner cookie alone (other number) never grants this phone
  const {issueDeviceToken,ownerDeviceCookie}=await import("../functions/api/device-token.js");
  const ownerTok=await issueDeviceToken(env.DB,ownerPhone());
  assert.match(ownerDeviceCookie(ownerTok),/^tbc-owner-device-token=/,"owner cookie separate name");
  rr=await premiumApi({request:new Request("https://x/api/premium?phone="+encodeURIComponent(ph),
    {headers:{cookie:"tbc-owner-device-token="+ownerTok}}),env});
  assert.strictEqual((await rr.json()).premium,false,"owner token does not grant another number");
  // both cookies present: user identity still recognised
  rr=await premiumApi({request:new Request("https://x/api/premium?phone="+encodeURIComponent(ph),
    {headers:{cookie:"tbc-device-token="+tok+"; tbc-owner-device-token="+ownerTok}}),env});
  assert.strictEqual((await rr.json()).premium,true,"user cookie survives owner cookie");
  // activation clears pending task + receipt queues
  const db=env.DB._db;
  db.prepare("CREATE TABLE IF NOT EXISTS task_submissions (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT, kind TEXT, status TEXT, claim_hash TEXT, storage TEXT, r2_key TEXT, decided_at TEXT, proof_deleted INTEGER)").run();
  db.prepare("CREATE TABLE IF NOT EXISTS premium_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT, status TEXT, proof_data BLOB, decided_at TEXT)").run();
  db.prepare("INSERT INTO task_submissions (phone,kind,status) VALUES (?,'group','pending')").run(ph);
  db.prepare("INSERT INTO premium_requests (phone,status) VALUES (?,'pending')").run(ph);
  const {activatePremiumAndNotify}=await import("../functions/api/verified.js");
  await activatePremiumAndNotify(env,ph,"owner-approved");
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM task_submissions WHERE phone=? AND status='pending'").get(ph).n,0,
    "receipt approval clears pending task queue");
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM premium_requests WHERE phone=? AND status='pending'").get(ph).n,0,
    "activation clears pending receipt queue");
  // OWNER premium-only amount=2 (Diana 2026-12-27): with her owner
  // device cookie it downloads; without identity it says exactly why.
  const own=ownerPhone();
  await env.DB.prepare("INSERT OR IGNORE INTO contacts (name,phone,city,gender) VALUES ('TheBetCeo',?,'Ogun','female')").bind(own).run();
  await env.DB.prepare("INSERT OR IGNORE INTO premium (phone,method) VALUES (?,?)").bind(own,"owner").run();
  rr=await contacts({request:new Request(
    "https://x/api/contacts?action=list&mode=new&premiumOnly=1&amount=2&phone="+encodeURIComponent(own),
    {headers:{cookie:"tbc-owner-device-token="+ownerTok}}),env});
  assert.strictEqual(rr.status,200,"owner premium-only amount=2 downloads with owner cookie");
  jj=await rr.json(); assert.strictEqual(jj.premium,true);
  assert.ok(jj.contacts.length>=1&&jj.contacts.length<=2,"owner file has up to 2 premium contacts");
  rr=await contacts({request:new Request(
    "https://x/api/contacts?action=list&mode=new&premiumOnly=1&amount=2&phone="+encodeURIComponent(own)),env});
  assert.strictEqual(rr.status,403,"owner number alone grants nothing");
  jj=await rr.json(); assert.strictEqual(jj.identityRequired,true);
  assert.match(jj.message,/unlock once/,"clear owner identity message, not check-connection");
  const page=readPage("index.html");
  assert.ok(page.includes("serverMessage"),"download error shows server message, not generic connection error");
  assert.ok(page.includes("__verifiedPollNow"),"identity refresh before premium download");
}

// D1 survival (Diana 2026-12-27, no paid upgrade): download payload
// edge-cached 60s, seen filtered in memory after cache, unseen count
// = cached total - seen intersection (no per-user contacts scan).
{
  const cacheStore=new Map();
  globalThis.caches={default:{
    async match(k){const v=cacheStore.get(k.url);return v?v.clone():null;},
    async put(k,r){cacheStore.set(k.url,r.clone());}}};
  const raw=mockDB();let listScans=0;
  const wrapped={prepare:sql=>{if(sql.includes("ORDER BY is_premium"))listScans++;
      return raw.prepare(sql);},
    batch:raw.batch.bind(raw),exec:raw.exec.bind(raw)};
  const envC={DB:wrapped};
  const post=(body,ip="9.9.9.9")=>contacts({request:new Request("https://x/api/contacts",
    {method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":ip},
     body:JSON.stringify(body)}),env:envC});
  let rc=await post({name:"Cache Ada",phone:"08031110001",city:"Lagos",gender:"female"});
  const tokC=(await rc.json()).deviceToken;
  await post({name:"Cache Bob",phone:"08031110002",city:"Oyo",gender:"male"});
  raw._db.prepare("UPDATE contacts SET created_at='2026-12-20 00:00:00'").run(); // released at a past drop
  const getC=(qs,headers={})=>contacts({request:new Request(
    "https://x/api/contacts?"+qs,{headers:{"cf-connecting-ip":"9.9.9.9",...headers}}),env:envC});
  let jc=await (await getC("action=list&phone=08031110001")).json();
  assert.strictEqual(jc.contacts.length,3,"first download lists the owner and both");
  assert.strictEqual(listScans,1,"first download scans contacts once");
  jc=await (await getC("action=list&phone=08031110002")).json();
  assert.strictEqual(jc.contacts.length,3,"second user same file from cache");
  assert.strictEqual(listScans,1,"second download served from payload cache, zero contacts scan");
  // Seen still exact after cache: mark one seen, New excludes it.
  await post({action:"mark-seen",phone:"08031110001",phones:["+2348031110002"],deviceToken:tokC});
  jc=await (await getC("action=list&mode=new&phone=08031110001",
    {"x-device-token":tokC})).json();
  assert.deepStrictEqual(jc.contacts.map(c=>c.phone),[ownerPhone(),"+2348031110001"],
    "cached payload + server seen = no duplicates");
  assert.strictEqual(listScans,1,"seen filtering needs no new contacts scan");
  jc=await (await getC("action=count&mode=new&phone=08031110001",
    {"x-device-token":tokC})).json();
  assert.strictEqual(jc.count,1,"unseen count = total - seen intersection");
  delete globalThis.caches;
}

// R2 download payload (Diana 2026-12-27): a fresh private R2 object
// serves the file with ZERO D1 contacts scan; D1 stays joins/premium/
// seen only. Distinct filter (Lagos) so the isolate memo above cannot
// mask the R2 path.
{
  const rawR=mockDB();let scansR=0;
  const wrappedR={prepare:sql=>{if(sql.includes("ORDER BY is_premium"))scansR++;
      return rawR.prepare(sql);},
    batch:rawR.batch.bind(rawR),exec:rawR.exec.bind(rawR)};
  const storeR=new Map();
  const fakeR2={
    async get(k){const v=storeR.get(k);if(!v)return null;
      return {customMetadata:v.customMetadata,
        async json(){return JSON.parse(v.body);}};},
    async put(k,body,opts){storeR.set(k,{body,customMetadata:opts?.customMetadata||{}});}};
  const envR={DB:wrappedR,CONTACTS_R2:fakeR2};
  const postR=(body)=>contacts({request:new Request("https://x/api/contacts",
    {method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":"6.6.6.6"},
     body:JSON.stringify(body)}),env:envR});
  let rr2=await postR({name:"R2 Ada",phone:"08031110011",city:"Lagos",gender:"female"});
  const tokR=(await rr2.json()).deviceToken;
  rawR._db.prepare("INSERT INTO premium (phone,method) VALUES ('+2348031110011','test')").run();
  // Pre-fill R2 exactly as the refresh path writes it (hashed filter key).
  const cacheIdR=["Lagos","","all",0,""].join("|");
  const hashR=[...new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(cacheIdR)))].map(b=>b.toString(16).padStart(2,"0")).join("");
  await fakeR2.put("contacts-payload/v1/"+hashR+".json",
    JSON.stringify({rows:[{id:1,name:"R2 Ada",phone:"+2348031110011",city:"Lagos",
      gender:"female",created_at:"2026-12-20 00:00:00",is_premium:1}]}),
    {customMetadata:{generatedAt:String(Date.now())}});
  rr2=await contacts({request:new Request(
    "https://x/api/contacts?action=list&state=Lagos&phone=08031110011",
    {headers:{"cf-connecting-ip":"6.6.6.6","x-device-token":tokR}}),env:envR});
  assert.strictEqual(rr2.status,200,"R2 payload download ok for strict Premium identity");
  const jr=await rr2.json();
  assert.deepStrictEqual(jr.contacts.map(c=>c.phone),[ownerPhone(),"+2348031110011"],
    "file rows come from R2 payload");
  assert.strictEqual(scansR,0,"fresh R2 payload = zero D1 contacts scan");
  const pageR=readPage("index.html");
  assert.ok(pageR.includes('let shortAmountNote = "";'),
    "shortAmountNote declared before download (ReferenceError fix)");
}

// Owner download via Admin session cookie (no device token): Diana
// unlocked Admin on this device = identity proof for OWNER only.
{
  const raw2=mockDB();const envO={DB:raw2};
  await contacts({request:new Request("https://x/api/contacts?action=count"),env:envO}); // ensure tables
  raw2._db.prepare("INSERT INTO contacts (name,phone,city,gender,created_at) VALUES ('TheBetCeo',?,'Ogun','female','2026-12-20 00:00:00'),('Ada','+2348031110009','Lagos','female','2026-12-20 00:00:00')").run(ownerPhone());
  raw2._db.prepare("CREATE TABLE IF NOT EXISTS premium (phone TEXT PRIMARY KEY, hidden INTEGER NOT NULL DEFAULT 0, method TEXT, activated_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  raw2._db.prepare("INSERT INTO premium (phone,method) VALUES (?,'owner')").run(ownerPhone());
  raw2._db.prepare("CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL)").run();
  const sess="a".repeat(64);
  const hash=[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(sess)))]
    .map(b=>b.toString(16).padStart(2,"0")).join("");
  raw2._db.prepare("INSERT INTO admin_sessions (token_hash,expires_at) VALUES (?,datetime('now','+1 hour'))").run(hash);
  const url="https://x/api/contacts?action=list&premiumOnly=1&amount=2&phone="+encodeURIComponent(ownerPhone());
  let ro=await contacts({request:new Request(url,{headers:{"cf-connecting-ip":"8.8.8.8"}}),env:envO});
  assert.strictEqual(ro.status,403,"owner number alone still grants nothing");
  assert.match((await ro.json()).message,/Owner identity not recognised/,
    "exact server message, never generic connection error");
  ro=await contacts({request:new Request(url,{headers:{"cf-connecting-ip":"8.8.8.8",
    cookie:"tbc-admin-session="+sess}}),env:envO});
  assert.strictEqual(ro.status,200,"admin session cookie proves owner download");
  const jo=await ro.json();
  assert.strictEqual(jo.premium,true);
  assert.ok(jo.contacts.length>=1,"premium-only file returned for owner");
}

// Watermark mark-seen writes ONE row, not the whole file (writes cap),
// and New list still excludes everything up to the cutoff.
{
  const raw3=mockDB();const envW={DB:raw3};
  await contacts({request:new Request("https://x/api/contacts?action=count"),env:envW});
  const postW=(body)=>contacts({request:new Request("https://x/api/contacts",
    {method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":"7.7.7.7"},
     body:JSON.stringify(body)}),env:envW});
  let rw=await postW({name:"Wm Ada",phone:"08032220001",city:"Lagos",gender:"female"});
  const tokW=(await rw.json()).deviceToken;
  await postW({name:"Wm Bob",phone:"08032220002",city:"Oyo",gender:"male"});
  raw3._db.prepare("UPDATE contacts SET created_at='2026-12-20 00:00:00'").run();
  rw=await postW({action:"mark-seen",phone:"08032220001",
    phones:["+2348032220001","+2348032220002"],deviceToken:tokW,
    watermark:{filter:"all||all|0",cutoff:"2026-12-25T19:00:00.000Z",total:2}});
  assert.strictEqual((await rw.json()).watermark,true);
  assert.strictEqual(raw3._db.prepare(
    "SELECT COUNT(*) AS n FROM download_seen WHERE phone='+2348032220001'").get().n,0,
    "watermark download writes no per-contact seen rows");
  rw=await contacts({request:new Request(
    "https://x/api/contacts?action=list&mode=new&phone=08032220001",
    {headers:{"cf-connecting-ip":"7.7.7.7","x-device-token":tokW}}),env:envW});
  const jw=await rw.json();
  assert.strictEqual(jw.contacts.length,0,"watermark New list: no duplicates");
  assert.strictEqual(jw.noNewContacts,true);
}

// ---- Sign-in by TYPING a fresh number must fetch the profile ----
// Regression: the load() wrapper used to drop its arguments, so an
// explicit "Show my profile" (and the input/change handlers) became a
// non-explicit poll that bails out while phoneDirty is true (the user
// just typed). Result: the page never logged in. This types a brand
// new number into an empty session and asserts /api/task is fetched
// for THAT number — it fails if the wrapper drops (ph, explicit).
{
  const profile=readPage("profile.html");
  const doc=makeDocument(profile);
  const storage=makeStorage({}); // no saved number: a true fresh sign-in
  const calls=[];
  const fetchStub=async(url,opts={})=>{
    calls.push(String(url));
    if(String(url).startsWith("/api/task"))
      return new Response(JSON.stringify({premium:false,status:"none",proofCode:null,
        profile:{name:"Test Member.TBC",phone:"+2348011111111",city:"Lagos",gender:"female",
          premium:false,verified:false,method:null,since:null,registered:true}}),
        {status:200,headers:{"content-type":"application/json"}});
    return new Response(JSON.stringify({ok:true}),
      {status:200,headers:{"content-type":"application/json"}});
  };
  const script=[...profile.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(m=>m[1]).sort((x,y)=>y.length-x.length)[0];
  new Function("document","localStorage","location","history","window",
    "navigator","fetch","setInterval","setTimeout","requestAnimationFrame",
    "Image","FileReader",script)(
    doc,storage,{search:"",pathname:"/profile"},
    {replaceState(){}},
    {__tbcSetCookie(){},addEventListener(){},prompt(){}},
    {share:async()=>{},clipboard:{writeText:async()=>{}}},
    fetchStub,()=>1,()=>1,fn=>fn(),
    class{set src(v){this._src=v;if(this.onload)this.onload();}},
    class{readAsDataURL(){}});
  await flush();
  // Nothing fetched yet: empty session has no number to load.
  assert.ok(!calls.some(u=>u.startsWith("/api/task")),
    "fresh session with no saved number does not auto-fetch a profile");
  // User types their number, then taps Show my profile.
  const input=doc.getElementById("profile-phone");
  input.value="+2348011111111";
  await input.dispatch("input"); // marks phoneDirty=true, as a real keystroke does
  await doc.getElementById("profile-check").click();
  await flush();
  const signInCall=calls.find(u=>u.startsWith("/api/task")
    &&u.includes(encodeURIComponent("+2348011111111")));
  assert.ok(signInCall,
    "Show my profile must fetch /api/task for the typed number (sign-in not dropped)");
  // The profile actually rendered (logged in), not stuck on the hint.
  assert.match(doc.getElementById("name-row").innerHTML,/Test Member\.TBC/,
    "typed sign-in renders the member's profile");
}

console.log("profile.test.mjs all pass");
