// Two people (or two taps) at the very same moment, on a slow database.
// Each case runs a few times, because the order differs every time.
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {slowDB,logIn} from "./helpers.test.mjs";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as contacts,ensureTables} from "../functions/api/contacts.js";
import {onRequest as webhook} from "../functions/api/paystack-webhook.js";
import {ensureSponsoredTables} from "../functions/api/sponsored.js";
import {ensureRevenueTables} from "../functions/api/revenue.js";
import {ensurePaystackTables} from "../functions/api/paystack-init.js";
import {issueDeviceToken} from "../functions/api/device-token.js";
import {onRequest as account,startLogin} from "../functions/api/account.js";

const PIN="246810",A="+2348031234567",B="+2348039876543",KEY="made-up-key";
const env=()=>({DB:slowDB(),ADMIN_KEY:PIN,SEND_SECRET:"made-up",PAYSTACK_SECRET_KEY:KEY});
const post=(fn,e,body,h={},ip="1.1.1.1")=>fn({request:new Request("https://x/api",{method:"POST",
  headers:{"content-type":"application/json","cf-connecting-ip":ip,...h},body:JSON.stringify(body)}),env:e});
const login=(e,code=PIN,ip="1.1.1.1",deviceId="d1")=>post(admin,e,{action:"login",code,deviceId},{},ip);
const open=async e=>({"x-admin-token":(await (await login(e)).json()).token});
const one=(e,sql,...a)=>e.DB._db.prepare(sql).get(...a);
const both=(...f)=>Promise.all(f.map(x=>x()));
const save=(e,phone,name,gender="male")=>post(contacts,e,{name,phone,city:"Lagos",gender});
const join=(e,phone,name)=>logIn(e,phone,{name,gender:"male"});
const TIMES=4;

for(let round=0;round<TIMES;round++){
  { // The first visitors of a new database: set-up runs for all of them at once.
    const e=env(),r=await both(()=>save(e,A,"Ada"),()=>save(e,B,"Bola"),()=>login(e));
    assert.deepStrictEqual(r.map(x=>x.status),[201,201,200]);
  }
  { // The same number twice: one person in the file, the second hears "already added".
    const e=env();await ensureTables(e.DB);
    const r=await both(()=>save(e,A,"Ada"),()=>save(e,A,"Ada Two"));
    assert.deepStrictEqual(r.map(x=>x.status).sort(),[201,409]);
    assert.strictEqual(one(e,"SELECT COUNT(*) n FROM contacts WHERE phone=?",A).n,1);
  }
  { // Guesses sent together: never more than 3 PINs are looked at, then the right one is refused too.
    const e=env();await login(e,"999999","9.9.9.9","other");
    let looked=0,locked=false;
    for(let wave=0;wave<12&&!locked;wave++){
      const r=await both(...["111111","222222","333333","444444"].map(c=>()=>login(e,c)));
      looked+=r.filter(x=>x.status===401).length;
      for(const x of r)assert.ok([401,429].includes(x.status));
      locked=/locked for 24 hours/i.test((await (await login(e,"555555")).json()).error)||looked>=3;
    }
    assert.ok(looked<=3,"looked at "+looked);
    assert.strictEqual((await login(e)).status,429,"locked");
  }
  { // Two people create the account of one number: one gets it, the other is asked for the PIN.
    const e=env();await ensureTables(e.DB);
    const make=pin=>()=>post(account,e,{action:"create",phone:A,pin,name:"P"+pin,city:"Lagos",gender:"male"});
    const r=await both(make("7391"),make("5208")),win=r.findIndex(x=>x.status===200);
    assert.deepStrictEqual(r.map(x=>x.status).sort(),[200,409]);
    assert.strictEqual(one(e,"SELECT name n FROM contacts WHERE phone=?",A).n,["P7391.TBC","P5208.TBC"][win],"name and PIN of the same person");
    assert.strictEqual((await post(account,e,{action:"login",phone:A,pin:["7391","5208"][win]})).status,200);
  }
  { // PIN guesses sent together: 3 are looked at, no more, also not the right one.
    const e=env();await logIn(e,A);
    const r=await both(...["1111","2222","3333","4444","5555","6666","7391"].map((pin,i)=>()=>post(account,e,{action:"login",phone:A,pin},{},"8.8.8."+i)));
    // The right PIN starts the count again, so 3 more after it can be looked at.
    const right=r.some(x=>x.status===200);
    assert.ok(r.filter(x=>x.status===403).length<=(right?5:3),r.map(x=>x.status).join());
    assert.ok(r.every(x=>[200,403,429].includes(x.status)),"nobody hears that the account is gone: "+r.map(x=>x.status).join());
    if(!r.some(x=>x.status===200))assert.strictEqual((await post(account,e,{action:"login",phone:A,pin:"7391"})).status,429,"locked");
  }
  { // The first visitors after the login came: everybody is put out once, never twice.
    const e=env();e.DB._db.exec("CREATE TABLE premium (phone TEXT PRIMARY KEY, method TEXT, activated_at TEXT)");
    e.DB._db.prepare("INSERT INTO premium VALUES (?,'paystack','2026-12-01 00:00:00')").run(A);
    const r=await both(()=>startLogin(e.DB),()=>startLogin(e.DB),()=>startLogin(e.DB));assert.strictEqual(r.length,3);
    assert.strictEqual(one(e,"SELECT COUNT(*) n FROM premium").n,0);
    assert.strictEqual(one(e,"SELECT method m FROM premium_before_login WHERE phone=?",A).m,"paystack","kept in the list from before");
    e.DB._db.prepare("INSERT INTO premium VALUES (?,'owner-admin','2026-12-28 00:00:00')").run(A);
    await startLogin(e.DB);assert.strictEqual(one(e,"SELECT COUNT(*) n FROM premium").n,1,"later members stay");
  }
  { // Verify tapped on two phones: one Premium, one payment, one sale.
    const e=env();await join(e,A,"Ada");const h=await open(e);
    const r=await both(()=>post(admin,e,{action:"activate",phone:A,paymentCollected:true},h),()=>post(admin,e,{action:"activate",phone:A,paymentCollected:true},h));
    for(const x of r)assert.strictEqual(x.status,200);
    assert.strictEqual(one(e,"SELECT COUNT(*) n FROM premium WHERE phone=?",A).n,1);
    assert.strictEqual(one(e,"SELECT COUNT(*) n FROM revenue_events").n,1,"counted once");
    assert.ok(one(e,"SELECT COUNT(*) n FROM premium_codes WHERE used_by=? AND COALESCE(revoked,0)=0",A).n<=1,"one working code");
  }
  { // First gender from two phones: one wins, and the answer is honest.
    const e=env();await ensureTables(e.DB);
    e.DB._db.prepare("INSERT INTO contacts (name,phone,city) VALUES ('Ada.TBC',?,'Unknown')").run(A);
    const deviceToken=await issueDeviceToken(e.DB,A);
    const r=await both(()=>post(contacts,e,{action:"set-gender",phone:A,gender:"male",city:"Oyo",deviceToken}),()=>post(contacts,e,{action:"set-gender",phone:A,gender:"female",city:"Kano",deviceToken}));
    assert.strictEqual(r.filter(x=>x.status===200).length,1);
    const won=await r.find(x=>x.status===200).json();
    assert.strictEqual(one(e,"SELECT gender g FROM contacts WHERE phone=?",A).g,won.gender);
  }
  { // Paystack tells us twice at once: Premium once, money once.
    const e=env();await save(e,A,"Ada");await ensurePaystackTables(e.DB);await ensureRevenueTables(e.DB);
    e.DB._db.prepare("INSERT INTO paystack_inits (reference,phone,purpose,amount_kobo) VALUES ('r1',?,'premium',100000)").run(A);
    const raw=JSON.stringify({event:"charge.success",data:{reference:"r1",amount:100000,currency:"NGN",status:"success",metadata:{phone:A}}});
    const hit=()=>webhook({request:new Request("https://x/api/paystack-webhook",{method:"POST",body:raw,
      headers:{"x-paystack-signature":createHmac("sha512",KEY).update(raw).digest("hex")}}),env:e});
    const r=await both(hit,hit);
    for(const x of r)assert.strictEqual(x.status,200,await x.clone().text());
    assert.strictEqual(one(e,"SELECT COUNT(*) n FROM revenue_events").n,1);
    assert.strictEqual(one(e,"SELECT COUNT(*) n FROM premium WHERE phone=?",A).n,1);
  }
  { // Extend: the same tap sent twice gives one week, two taps give two.
    const e=env();await join(e,A,"Ada");const h=await open(e);await post(admin,e,{action:"activate",phone:A},h);await ensureSponsoredTables(e.DB);
    const id=Number(e.DB._db.prepare("INSERT INTO sponsored_ads (phone,business,ad_text,days,price_ngn,status,paid,ends_at) VALUES (?,'Shop','Good',7,2000,'live',1,datetime('now','+1 days'))").run(A).lastInsertRowid);
    const days=()=>Math.round(one(e,"SELECT (julianday(ends_at)-julianday('now')) d FROM sponsored_ads WHERE id=?",id).d);
    const extend=requestId=>()=>post(admin,e,{action:"sponsored-extend",id,days:7,requestId},h);
    for(const x of await both(extend("t1"),extend("t1")))assert.strictEqual(x.status,200);
    assert.strictEqual(days(),8,"one tap = one week");
    const two=await both(extend("t2"),extend("t3"));
    assert.strictEqual(days(),8+7*two.filter(x=>x.status===200).length,"every tap that said yes counts, no more and no less");
  }
  { // The last ad place: two approvals, one ad gets it.
    const e=env();await join(e,A,"Ada");await join(e,B,"Bola");const h=await open(e);
    for(const p of [A,B])await post(admin,e,{action:"activate",phone:p},h);await ensureSponsoredTables(e.DB);
    await post(admin,e,{action:"sponsored-settings",priceNgn:2000,days:7,maxSlots:1},h);
    const ids=[A,B].map(p=>Number(e.DB._db.prepare("INSERT INTO sponsored_ads (phone,business,ad_text,days,price_ngn) VALUES (?,'Shop','Good',7,2000)").run(p).lastInsertRowid));
    const r=await both(...ids.map(id=>()=>post(admin,e,{action:"sponsored-approve",id,paymentCollected:true},h)));
    assert.strictEqual(r.filter(x=>x.status===200).length,1,r.map(x=>x.status).join());
    assert.strictEqual(one(e,"SELECT COUNT(*) n FROM sponsored_ads WHERE status='live'").n,1);
  }
}
console.log("two-at-once.test.mjs: all assertions passed");
