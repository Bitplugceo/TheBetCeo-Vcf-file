import assert from "node:assert/strict";
import {mockDB,makePush,ownerPhone,ownerEmail,siteDomain,sqlTime} from "./helpers.test.mjs";
import {onRequest as admin} from "../functions/api/admin.js";
import {onRequest as premium} from "../functions/api/premium.js";
import {useUnlockToken,securityStatus,sha256} from "../functions/api/security.js";

const push=await makePush();
const env={DB:mockDB(),ADMIN_CODE:"SecretPin9",SEND_SECRET:"s",
  RESEND_API_KEY:"re_test_key",...push.envFields};
const ownerRec=await push.receiver();
await push.seedSub(env,"https://push.example/owner",ownerRec,ownerPhone());
const otherRec=await push.receiver();
await push.seedSub(env,"https://push.example/other",otherRec,"+2348031234567");
const stub=push.stubFetch(call=>call.url.includes("resend")
  ?new Response(JSON.stringify({id:"email1"}),{status:200,
      headers:{"content-type":"application/json"}})
  :new Response("",{status:201}));
const req=(body,ip="1.2.3.4",headers={})=>new Request("https://x/api",{method:"POST",
 headers:{"content-type":"application/json","cf-connecting-ip":ip,...headers},
 body:JSON.stringify(body)});
const login=(code,ip,deviceId)=>admin({request:req({action:"login",code,deviceId},ip),env});
try{
  // Owner 2026-12-27: 3 trials. x1 and x2 warn, x3 bans (401, locked), correct
  // while banned is 429 — status codes exact (155).
  let r=await login("wrong1","1.2.3.4","d1");assert.strictEqual(r.status,401);
  let j=await r.json();assert.strictEqual(j.triesLeft,2);assert.strictEqual(j.locked,false);
  r=await login("wrong1b","1.2.3.4","d1");j=await r.json();
  assert.strictEqual(j.triesLeft,1);assert.strictEqual(j.locked,false);
  const banStart=Date.now();
  r=await login("wrong2","1.2.3.4","d1");assert.strictEqual(r.status,401);
  j=await r.json();assert.strictEqual(j.locked,true);assert.strictEqual(j.triesLeft,0);
  r=await login("SecretPin9","1.2.3.4","d1");assert.strictEqual(r.status,429);
  // Ban scope (155, as redesigned for shared/carrier IPs): the DEVICE
  // is banned wherever it goes; a clean device on the same shared IP
  // is not locked out by someone else's two typos.
  r=await login("SecretPin9","9.9.9.9","d1");
  assert.strictEqual(r.status,429,"different IP, same device still banned");
  r=await login("SecretPin9","9.9.9.9","diana");
  assert.strictEqual(r.status,200,"different IP+device can login");
  const token=(await r.json()).token;assert.ok(token);
  const st=await securityStatus(env,req({},"1.2.3.4"),"admin","d1");
  assert.strictEqual(st.locked,true);
  // Ban duration is 24h (not 1 minute, not permanent).
  const rows=env.DB._db.prepare(
    "SELECT locked_until FROM security_attempts WHERE kind='admin' AND locked_until IS NOT NULL").all();
  assert.strictEqual(rows.length,1,"device key banned (IP escalates only at 10 fails)");
  for(const row of rows){
    const until=new Date(row.locked_until.replace(" ","T")+"Z").getTime();
    assert.ok(until-banStart>23.9*3600e3&&until-banStart<24.1*3600e3,
      "ban lasts 24h, until="+row.locked_until);
  }
  // 154: alert actually delivered — email to owner only + push to owner
  // subscription only, both carrying the one-time unlock link.
  const emails=stub.calls.filter(c=>c.url.includes("api.resend.com"));
  assert.strictEqual(emails.length,1,"one security email sent");
  assert.strictEqual(emails[0].headers.authorization,"Bearer re_test_key");
  const emailBody=JSON.parse(emails[0].body);
  // Round-2 issue 145: exact recipient list (derived owner email),
  // exact sender, and the unlock link host is the site domain — the
  // ban-lift link must never be emailable to anyone else.
  assert.deepStrictEqual(emailBody.to,[ownerEmail()],
    "security email to exactly the owner address");
  assert.strictEqual(emailBody.from,"TheBetCeo <onboarding@resend.dev>",
    "security email sender exact");
  assert.match(emailBody.subject,/security alert/i);
  const unlockMatch=emailBody.text.match(/unlock=([0-9a-f]{32,})/);
  assert.ok(unlockMatch,"email carries the unlock link");
  const unlockToken=unlockMatch[1];
  const unlockUrl=emailBody.text.match(/https:\/\/[^\s]+unlock=[0-9a-f]{32,}/);
  assert.ok(unlockUrl,"email carries a full unlock URL");
  assert.strictEqual(new URL(unlockUrl[0]).host,siteDomain(),
    "unlock URL host is the site domain");
  assert.strictEqual(new URL(unlockUrl[0]).protocol,"https:");
  const pushes=stub.calls.filter(c=>c.url.includes("push.example"));
  assert.deepStrictEqual(pushes.map(c=>c.url),["https://push.example/owner"],
    "security push only to the owner subscription");
  await push.assertVapid(pushes[0],86400);
  const payload=await push.decrypt(ownerRec,pushes[0].body);
  assert.strictEqual(payload.title,"","body-only push: no title");
  assert.match(payload.body,/security alert/i);
  assert.ok(payload.url.includes("unlock="+unlockToken),
    "push opens the same unlock link");
  // Wrong token does not lift; correct token lifts once; reuse fails.
  assert.deepStrictEqual(await useUnlockToken(env,"0".repeat(64)),{ok:false});
  r=await login("SecretPin9","1.2.3.4","d1");assert.strictEqual(r.status,429,
    "wrong unlock token left the ban in place");
  r=await admin({request:req({action:"unlock-link",token:unlockToken},"1.2.3.4"),env});
  assert.strictEqual(r.status,200,"unlock link lifts the ban");
  r=await login("SecretPin9","1.2.3.4","d1");
  assert.strictEqual(r.status,200,"login works after unlock");
  r=await admin({request:req({action:"unlock-link",token:unlockToken},"1.2.3.4"),env});
  assert.strictEqual(r.status,403,"unlock link cannot be reused");
  assert.strictEqual((await useUnlockToken(env,unlockToken)).ok,false);
  // Expired token fails even if never used.
  await env.DB.prepare(
    "INSERT INTO security_unlocks (token_hash,kind,keys,expires_at,used) VALUES (?,?,?,?,0)")
    .bind(await sha256("expired-token-value"),"admin","[]",
      sqlTime(new Date(Date.now()-3600e3))).run();
  assert.strictEqual((await useUnlockToken(env,"expired-token-value")).ok,false,
    "expired unlock token rejected");
  // Security overview + manual lift still work.
  r=await login("wrong1","1.2.3.4","d1");assert.strictEqual(r.status,401);
  r=await login("wrong2","1.2.3.4","d1");j=await r.json();
  assert.strictEqual(j.locked,false,"two fresh wrong trials are not a ban");
  r=await login("wrong3","1.2.3.4","d1");j=await r.json();
  assert.strictEqual(j.locked,true,"re-ban after three fresh wrong trials");
  r=await admin({request:req({action:"list"},"9.9.9.9",{"x-admin-token":token}),env});
  j=await r.json();
  assert.ok(j.security.bans.length>=1);assert.ok(j.security.events.length>=2);
  for(const b of j.security.bans)
    await admin({request:req({action:"lift-ban",kind:b.kind,keyHash:b.key_hash},
      "9.9.9.9",{"x-admin-token":token}),env});
  r=await login("SecretPin9","1.2.3.4","d1");assert.strictEqual(r.status,200);
  // Ban expiry: after locked_until passes, login succeeds again (155).
  await login("wrong1","1.2.3.4","d1");await login("wrong1b","1.2.3.4","d1");
  r=await login("wrong2","1.2.3.4","d1");assert.strictEqual((await r.json()).locked,true);
  r=await login("SecretPin9","1.2.3.4","d1");assert.strictEqual(r.status,429);
  env.DB._db.prepare(
    "UPDATE security_attempts SET locked_until=? WHERE kind='admin'")
    .run(sqlTime(new Date(Date.now()-1000)));
  r=await login("SecretPin9","1.2.3.4","d1");
  assert.strictEqual(r.status,200,"login succeeds after ban expiry");

  // Activation keys removed: guessing/redeeming grants nothing and
  // creates no premium (direct Admin verify / Paystack / receipt only).
  env.PREMIUM_CODE="TBC-GOOD99";
  const activate=(code,ip,deviceId,phone="08031234567")=>
    premium({request:req({phone,code,deviceId},ip),env});
  r=await activate("TBC-BAD111","5.5.5.5","a1");assert.strictEqual(r.status,410);
  r=await activate("TBC-GOOD99","5.5.5.5","a1");assert.strictEqual(r.status,410,
    "even the old env code cannot activate");
  assert.strictEqual(env.DB._db.prepare(
    "SELECT phone FROM premium WHERE phone='+2348031234567'").get(),undefined,
    "code attempt granted no premium");
  // IP hard lock: 10 wrong trials from one IP across rotating device
  // ids escalates to an IP ban even for a clean device.
  for(let i=0;i<10;i++)await login("wrong"+i,"8.8.8.8","rot-"+i);
  r=await login("SecretPin9","8.8.8.8","clean-device");
  assert.strictEqual(r.status,429,"IP hard-locked after 10 failures");
  r=await login("SecretPin9","7.7.7.7","clean-device");
  assert.strictEqual(r.status,200,"clean device on another IP unaffected");
  // Owner 2026-12-27: two devices banned within one hour. Only the first
  // ban sends a link (alert cap), so that one link must open BOTH, and the
  // next ban after it must send a new link at once.
  {
    env.DB._db.exec("DELETE FROM security_attempts; DELETE FROM security_alert_claims;");
    const mails=()=>stub.calls.filter(c=>c.url.includes("api.resend.com")).map(c=>JSON.parse(c.body).text.match(/unlock=([0-9a-f]+)/)[1]);
    const ban=async(ip,d)=>{await login("wrong1",ip,d);await login("wrong1b",ip,d);return (await login("wrong2",ip,d)).json();};
    const before=mails().length;
    assert.strictEqual((await ban("21.0.0.1","first")).locked,true);
    assert.strictEqual((await ban("22.0.0.1","second")).locked,true);
    assert.strictEqual(mails().length,before+1,"one alert per hour is kept");
    // one wrong try elsewhere is not a ban: the lift must not wipe its count
    await login("wrong1","23.0.0.1","third");await login("wrong1b","23.0.0.1","third");
    const lift=token=>admin({request:req({action:"unlock-link",token},"24.0.0.1"),env});
    assert.strictEqual((await login("SecretPin9","22.0.0.1","second")).status,429);
    assert.strictEqual((await lift("0".repeat(64))).status,403);
    assert.strictEqual((await login("SecretPin9","22.0.0.1","second")).status,429,"a wrong link lifts nothing");
    assert.strictEqual((await lift(mails().at(-1))).status,200);
    assert.strictEqual((await login("SecretPin9","21.0.0.1","first")).status,200,"first device open");
    assert.strictEqual((await login("SecretPin9","22.0.0.1","second")).status,200,"second device open too");
    assert.strictEqual((await (await login("wrong2","23.0.0.1","third")).json()).locked,true,"other device keeps its first wrong try");
    assert.strictEqual(mails().length,before+2,"next ban sends a new link at once");
    assert.strictEqual((await lift(mails().at(-1))).status,200);
    assert.strictEqual((await login("SecretPin9","23.0.0.1","third")).status,200);
  }
  // Alert rows logged.
  const alertRows=env.DB._db.prepare(
    "SELECT kind,detail FROM security_events WHERE detail LIKE 'alert%'").all();
  assert.ok(alertRows.length>=1,"alerts logged: "+JSON.stringify(alertRows));
}finally{stub.restore();}
console.log("security tests pass");
