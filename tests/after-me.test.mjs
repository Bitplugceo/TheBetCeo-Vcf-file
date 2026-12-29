// Premium: how many people joined after me, and a file with only them (owner 2026-12-29).
import assert from "node:assert/strict";
import {mockDB,logIn,ownerPhone,readPage} from "./helpers.test.mjs";
import {onRequest as contacts} from "../functions/api/contacts.js";
import {onRequest as member} from "../functions/api/member.js";

const env={DB:mockDB()},db=env.DB._db,ME="+2348030007001",TWIN="+2348030007002",FREE="+2348030007003",key={};
await contacts({request:new Request("https://x/api/contacts?action=count"),env});
for(const p of [ME,TWIN,FREE])key[p]=await logIn(env,p,{name:"M"+p.slice(-1)});
db.prepare("INSERT OR IGNORE INTO contacts (name,phone,city,gender) VALUES (?,?,'Lagos','male')").run("Owner",ownerPhone());
db.prepare("UPDATE contacts SET created_at='2026-12-10 10:00:00'").run();
const add=(p,when,city="Lagos",gender="male")=>{db.prepare("INSERT INTO contacts (name,phone,city,gender,created_at) VALUES (?,?,?,?,?)").run("P"+p,"+23480600000"+p,city,gender,when);return "+23480600000"+p;};
add("01","2026-12-01 10:00:00");add("02","2026-12-10 09:59:59");
const A=add("11","2026-12-10 10:00:01"),B=add("12","2026-12-15 10:00:00","Kano","female"),C=add("13","2026-12-20 10:00:00","Kano");
add("21","2026-12-16 10:00:00","Unknown"); // a list the owner put in: nobody joined
for(const p of [ME,TWIN])db.prepare("INSERT INTO premium (phone,activated_at) VALUES (?,'2026-12-11 00:00:00')").run(p);
db.prepare("INSERT INTO premium (phone) VALUES (?)").run(C);

let n=0;const h=p=>({"x-device-token":key[p],"cf-connecting-ip":"7.7.7."+(++n%200),"content-type":"application/json"}),clock=Date.now;
const raw=(p,q)=>{const plus=++n*61000;Date.now=()=>clock()+plus; // past the one-minute memory
  return contacts({request:new Request("https://x/api/contacts?"+q+"&phone="+encodeURIComponent(p),{headers:h(p)}),env}).finally(()=>{Date.now=clock;});};
const both=async(p,q)=>{const c=await (await raw(p,"action=count&"+q)).json(),l=await (await raw(p,"action=list&limit=5000&"+q)).json();
  assert.strictEqual(c.count,l.contacts.length,"the page and the file say the same: "+q);return l.contacts.map(x=>x.phone).filter(x=>x!==ownerPhone()).sort();};
const top=async p=>(await member({request:new Request("https://x/api/member?phone="+encodeURIComponent(p),{headers:h(p)}),env})).json();

// The number on the Premium page, and the file.
assert.strictEqual((await top(ME)).after,3);assert.strictEqual((await top(FREE)).after,undefined,"Premium only");
for(const mode of ["","&mode=new","&mode=whole"])assert.deepStrictEqual(await both(ME,"state=all&gender=all&after=me"+mode),[A,B,C],"only who joined after me"+mode);
const first=(await (await raw(ME,"action=list&after=me&mode=new")).json()).contacts[0].phone;assert.strictEqual(first,ownerPhone(),"the owner is number 1 in every file");
// Together with the other tools.
assert.deepStrictEqual(await both(ME,"state=Kano&gender=all&after=me&mode=new"),[B,C]);
assert.deepStrictEqual(await both(ME,"states=Kano,Lagos&gender=female&after=me&mode=new"),[B]);
assert.deepStrictEqual(await both(ME,"state=all&after=me&premiumOnly=1&mode=new"),[C]);
assert.strictEqual((await (await raw(ME,"action=list&after=me&mode=new&amount=2")).json()).contacts.length,2);
// The normal file is as before.
assert.ok((await both(ME,"state=all&gender=all&mode=new")).length>=7);

// Free members and wrong words get nothing.
for(const q of ["action=list&after=me","action=count&after=me","action=count&after=me&mode=new"])assert.strictEqual((await raw(FREE,q)).status,403,q);
assert.strictEqual((await contacts({request:new Request("https://x/api/contacts?action=count&after=me&phone="+encodeURIComponent(ME)),env})).status,403,"a typed number is no proof");
assert.strictEqual((await raw(ME,"action=list&after=2020")).status,400);

// Taking it: those three do not come twice, everybody else is still new. The log never reads it as "took everybody".
const before=await both(ME,"state=all&gender=all&mode=new");
const post=b=>contacts({request:new Request("https://x/api/contacts",{method:"POST",headers:h(ME),body:JSON.stringify({phone:ME,...b})}),env});
assert.strictEqual((await post({action:"mark-seen",phones:[A,B,C,ownerPhone()]})).status,200);assert.strictEqual((await post({action:"file-saved"})).status,200);
db.prepare("DELETE FROM download_events WHERE state='all'").run();
assert.ok(db.prepare("SELECT COUNT(*) AS n FROM download_events WHERE state='all|after 2026-12-10 10:00:00' AND saved_at IS NOT NULL").get().n>0);
assert.deepStrictEqual(await both(ME,"state=all&gender=all&after=me&mode=new"),[]);
assert.deepStrictEqual(await both(ME,"state=all&gender=all&after=me&mode=whole"),[A,B,C],"the whole file repeats on purpose");
db.prepare("DELETE FROM download_events WHERE state='all'").run();
assert.deepStrictEqual(await both(ME,"state=all&gender=all&mode=new"),before.filter(p=>![A,B,C].includes(p)));
// Who has a full file of a later day gets only who came after that day.
await contacts({request:new Request("https://x/api/contacts",{method:"POST",headers:h(TWIN),body:JSON.stringify({action:"mark-seen",phone:TWIN,phones:[],watermark:{filter:"all||all|0",cutoff:"2026-12-15T19:00:00.000Z",total:7}})}),env});
assert.deepStrictEqual(await both(TWIN,"state=all&gender=all&after=me&mode=new"),[C]);

// ---- the page asks for it and keeps its count apart ----
{
  const page=readPage("index.html");
  assert.match(page,/id="pick-after"/);assert.match(page,/data-tool="after"/);assert.match(page,/id="ph-after-box" hidden/);
  const f=new Function(page.match(/function premiumToolQuery\(t\)\{[^\n]*\}/)[0]+";return premiumToolQuery;")();
  assert.strictEqual(f({states:[],after:true}),"&after=me");assert.strictEqual(f({states:[],premiumOnly:false,after:false}),"");
  assert.strictEqual((page.match(/\?"a":""\)/g)||[]).length,2,"the kept count of this file is not the count of another");
  assert.match(page,/&&!snap\.tools\.after&&!typedAmount/,"never the mark of a full file");
}
console.log("after-me.test.mjs OK");
