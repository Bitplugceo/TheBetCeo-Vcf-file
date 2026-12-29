// Names without emoji (owner 2026-12-28): new files are clean, the saved
// names are cleaned once, and nobody gets the same person a second time.
import assert from "node:assert/strict";
import {mockDB,logIn,ownerPhone,openHours} from "./helpers.test.mjs";
import {onRequest as contacts,contactName,cleanNameBase,ensureTables,tidyNames} from "../functions/api/contacts.js";
import {onRequest as admin} from "../functions/api/admin.js";

const P="+2348031234567";
for(const [from,to] of [
  ["🥕 🥕YINKS HAIRLINE","YINKS HAIRLINE"],["Investor Jay🔥 🇺🇸.TBC","Investor Jay"],["Melanie of abj 🤟?.TBC","Melanie of abj"],
  ["Slimzy ❤️‍🔥💍🌺🦋🇺🇸.TBC","Slimzy"],["Ada👩🏽‍💻Obi","Ada Obi"],["1️⃣ Tayo","1 Tayo"],["☆Bola♡™","Bola"],["🅰🅳🅴 Ⓞⓚ","ADE OK"],
  ["Yv’s Glow","Yv’s Glow"],["Ọlámídé Ṣọlá","Ọlámídé Ṣọlá"],["ololade_7.TBC","ololade_7"],["O'Neil-Jr.","O'Neil-Jr."],["𝓐𝓭𝓮","𝓐𝓭𝓮"],["محمد","محمد"],
  ["🔥🔥",""],["🔥.TBC🔥",""],["_🔥_",""],["",""]]){
  assert.strictEqual(cleanNameBase(from),to,from);
  assert.strictEqual(cleanNameBase(cleanNameBase(from)),to,"twice is the same: "+from);
}
assert.strictEqual(contactName("Ada 🔥",P,false),"Ada.TBC");
assert.strictEqual(contactName("Ada 🔥",P,true),"Ada ⭐️","the site's own star stays for Premium");
assert.strictEqual(contactName("🔥",P,false),"Contact 4567.TBC");

const env={DB:mockDB(),ADMIN_CODE:"OwnerPin9"},db=env.DB._db,H={"content-type":"application/json","cf-connecting-ip":"1.1.1.1"};openHours(db);
await ensureTables(env.DB);
const OLD="+2348035550001",PART="+2348035550002",NEW="+2348035550003",KEY={};
for(const [ph,name] of [[OLD,"Old"],[PART,"Part"],[NEW,"New"]])KEY[ph]=await logIn(env,ph,{name,ip:"10.1.1."+ph.slice(-1)});
assert.ok(KEY[OLD]&&KEY[NEW]);
const names=["🥕Yinks","Jay🔥 🇺🇸","Lizzy","🔥🔥","Melanie 🤟?"],phones=names.map((_,i)=>"+23480644400"+(11+i));
names.forEach((n,i)=>db.prepare("INSERT INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,?,'2026-01-01 00:00:00')").run(n+".TBC",phones[i],"Lagos","male"));
db.prepare("UPDATE contacts SET created_at='2026-01-01 00:00:00'").run();
const list=async(ph,q="&mode=new")=>{const r=await contacts({request:new Request("https://x/api/contacts?action=list&phone="+encodeURIComponent(ph)+q,{headers:{...H,"x-device-token":KEY[ph]}}),env});
  const j=await r.json();assert.strictEqual(r.status,200,JSON.stringify(j));return j.contacts;};
const post=(ph,body)=>contacts({request:new Request("https://x/api/contacts",{method:"POST",headers:{...H,"x-device-token":KEY[ph]},body:JSON.stringify({phone:ph,...body})}),env});
// OLD took the whole file, PART took only two people.
assert.ok((await post(OLD,{action:"mark-seen",phones:(await list(OLD)).map(c=>c.phone)})).ok);
assert.ok((await post(PART,{action:"mark-seen",phones:phones.slice(0,2)})).ok);
assert.strictEqual((await list(OLD)).length,0);
const before=db.prepare("SELECT id,phone,city,gender,created_at,proven FROM contacts ORDER BY id").all(),seen=db.prepare("SELECT * FROM download_seen ORDER BY 1,2").all();

assert.strictEqual(await tidyNames(env.DB),4,"only the names that need it");
assert.deepStrictEqual(phones.map(p=>db.prepare("SELECT name FROM contacts WHERE phone=?").get(p).name),
  ["Yinks.TBC","Jay.TBC","Lizzy.TBC","Contact 0014.TBC","Melanie.TBC"]);
assert.deepStrictEqual(db.prepare("SELECT id,phone,city,gender,created_at,proven FROM contacts ORDER BY id").all(),before,"nothing but the name");
assert.deepStrictEqual(db.prepare("SELECT * FROM download_seen ORDER BY 1,2").all(),seen);
assert.strictEqual(db.prepare("SELECT name FROM names_before WHERE phone=?").get(phones[1]).name,"Jay🔥 🇺🇸.TBC","the old name is kept");
assert.strictEqual(await tidyNames(env.DB),0,"a second time does nothing");
assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM names_before").get().n,4);

// Who had them gets nobody again; the rest come once, with clean names.
assert.strictEqual((await list(OLD)).length,0,"no duplicates for who downloaded");
assert.ok(!(await list(PART)).some(c=>phones.slice(0,2).includes(c.phone)));
assert.ok((await list(PART)).some(c=>c.name==="Melanie.TBC"));
const fresh=await list(NEW);
assert.deepStrictEqual(phones.map(p=>fresh.find(c=>c.phone===p).name),["Yinks.TBC","Jay.TBC","Lizzy.TBC","Contact 0014.TBC","Melanie.TBC"]);
assert.ok(fresh.filter(c=>c.phone!==ownerPhone()).every(c=>!/\p{Extended_Pictographic}/u.test(c.name)));

// Every way in: the second number, the correction and the sign-up.
assert.strictEqual((await post(OLD,{name:"🔥",phone:"+2348035550009",city:"Lagos",gender:"male"})).status,400);
assert.strictEqual((await post(OLD,{name:"Kemi 💅",phone:"+2348035550009",city:"Lagos",gender:"female"})).status,201);
assert.strictEqual(db.prepare("SELECT name FROM contacts WHERE phone='+2348035550009'").get().name,"Kemi.TBC");
await logIn(env,"+2348035550010",{name:"Uche 👑",ip:"10.1.1.9"});
assert.strictEqual(db.prepare("SELECT name FROM contacts WHERE phone='+2348035550010'").get().name,"Uche.TBC");

// Admin: a lost emoji is no "old name", and who is removed is gone here too.
const token=(await (await admin({request:new Request("https://x/api/admin",{method:"POST",headers:H,body:JSON.stringify({action:"login",code:"OwnerPin9",deviceId:"d"})}),env})).json()).token;
assert.ok(token);
const ask=async b=>(await admin({request:new Request("https://x/api/admin",{method:"POST",headers:{...H,"x-admin-token":token},body:JSON.stringify(b)}),env})).json();
db.prepare("UPDATE login_accounts SET old_name='Uche 👑.TBC' WHERE phone='+2348035550010'").run();
db.prepare("UPDATE login_accounts SET old_name='Somebody.TBC' WHERE phone=?").run(NEW);
const members=(await ask({action:"members",search:""})).members,old=p=>members.find(m=>m.phone===p).old_name;
assert.strictEqual(old("+2348035550010"),null);assert.strictEqual(old(NEW),"Somebody.TBC");
await ask({action:"remove-contacts",phones:[phones[1]]});
assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM names_before WHERE phone=?").get(phones[1]).n,0);
assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM names_before").get().n,3);
console.log("names ok");
