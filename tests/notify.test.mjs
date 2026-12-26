import assert from "node:assert/strict";
import {mockDB,makePush,sqlTime,ownerPhone} from "./helpers.test.mjs";
import {notifyBroadcast,notifyPhone,notifyOwner,notifyNewAdLive,notifySlotFree,claimEvent,NOTIFY_TITLE} from "../functions/api/notify.js";
import {notifyTick} from "../functions/api/notify-cron.js";
import {ensureSponsoredTables} from "../functions/api/sponsored.js";
import {ensureTables} from "../functions/api/contacts.js";

const push=await makePush();
// Fresh env with real VAPID + subscribed receivers, so delivery (not
// just claiming) is proven: exact recipients, payload, headers (146).
async function scenario(people){
  const env={DB:mockDB(),...push.envFields};
  await ensureTables(env.DB);await ensureSponsoredTables(env.DB);
  const recs={};
  for(const [name,phone,premium] of people){
    recs[name]=await push.receiver();
    await push.seedSub(env,"https://push.example/"+name,recs[name],phone);
    if(premium)env.DB._db.prepare(
      "INSERT INTO premium (phone,method) VALUES (?,'test')").run(phone);
  }
  const stub=push.stubFetch();
  const payloads=async()=>{
    const out=[];
    for(const call of stub.calls){
      const name=call.url.split("/").pop();
      out.push({name,url:call.url,headers:call.headers,
        payload:await push.decrypt(recs[name],call.body)});
    }
    return out;
  };
  return {env,recs,stub,payloads};
}
const ADA=["ada","+2348031234567",true],BOB=["bob","+2348039876543",false],
      CAROL=["carol","+2348035554444",true];

// Dedupe claim: same key fires once, ever; stored row exact.
{
  const {env,stub,payloads}=await scenario([ADA,BOB,CAROL]);
  try{
    assert.strictEqual(await claimEvent(env,"k1","all","hi","/"),true);
    assert.strictEqual(await claimEvent(env,"k1","all","hi","/"),false);
    // Broadcast to ALL: every subscriber, exact payload + VAPID headers.
    let r=await notifyBroadcast(env,{key:"b1",audience:"all",body:"hello all",url:"/#download"});
    assert.strictEqual(r.deduped,false);assert.strictEqual(r.sent,3);
    assert.deepStrictEqual(stub.calls.map(c=>c.url).sort(),
      ["https://push.example/ada","https://push.example/bob","https://push.example/carol"],
      "all-audience reaches every subscriber exactly once");
    for(const call of stub.calls)await push.assertVapid(call,7200);
    let got=await payloads();
    for(const g of got)assert.deepStrictEqual(g.payload,
      {title:NOTIFY_TITLE,body:"hello all",url:"/#download",tag:"b1"},
      "broadcast payload exact (title/body/url/tag)");
    let row=env.DB._db.prepare(
      "SELECT audience,title,body,url,sent FROM notify_events WHERE event_key='b1'").get();
    assert.deepStrictEqual({...row},{audience:"all",title:NOTIFY_TITLE,
      body:"hello all",url:"/#download",sent:3},"event row records delivery");
    // Second broadcast same key: deduped, zero new sends.
    r=await notifyBroadcast(env,{key:"b1",audience:"all",body:"hello all",url:"/#download"});
    assert.strictEqual(r.deduped,true);
    assert.strictEqual(stub.calls.length,3,"deduped broadcast sends nothing");
    // Premium audience: premium subscribers ONLY, free Bob excluded.
    r=await notifyBroadcast(env,{key:"b2",audience:"premium",body:"premium only",url:"/"});
    assert.strictEqual(r.sent,2);
    assert.deepStrictEqual(stub.calls.slice(3).map(c=>c.url).sort(),
      ["https://push.example/ada","https://push.example/carol"],
      "premium audience excludes free subscribers");
    got=await payloads();
    assert.strictEqual(got[3].payload.body,"premium only");
    row=env.DB._db.prepare(
      "SELECT audience,sent FROM notify_events WHERE event_key='b2'").get();
    assert.deepStrictEqual({...row},{audience:"premium",sent:2});
  }finally{stub.restore();}
}

// Sponsored events: new ad + full + slot-free payloads and dedupe.
{
  const {env,stub,payloads}=await scenario([ADA,BOB]);
  try{
    let r=await notifyNewAdLive(env,{id:7,business:"Ada Fashion",ends_at:"2027-01-01 00:00:00"},
      {liveCount:5,maxSlots:5});
    assert.strictEqual(r.newAd.deduped,false);assert.strictEqual(r.full.deduped,false);
    assert.strictEqual(r.newAd.sent,2);assert.strictEqual(r.full.sent,2);
    let bodies=(await payloads()).map(p=>p.payload.body);
    assert.ok(bodies.some(b=>b.includes("New Sponsored")&&b.includes("Ada Fashion")),
      "new-ad payload names the business: "+bodies.join(" | "));
    assert.ok(bodies.some(b=>b.includes("Slots Full")&&b.includes("Top 5")),
      "full payload exact slot count");
    const before=stub.calls.length;
    r=await notifyNewAdLive(env,{id:7,business:"Ada Fashion",ends_at:"2027-01-01 00:00:00"},
      {liveCount:5,maxSlots:5});
    assert.strictEqual(r.newAd.deduped,true);
    assert.strictEqual(stub.calls.length,before,"re-announcing same ad sends nothing");
    r=await notifySlotFree(env,{key:"slot-free:test:1",slotsLeft:1,maxSlots:5});
    assert.strictEqual(r.deduped,false);assert.strictEqual(r.sent,2);
    bodies=(await payloads()).map(p=>p.payload.body);
    assert.ok(bodies.some(b=>b.includes("1/5 left hurry")),"slot-free payload exact count");
    r=await notifySlotFree(env,{key:"slot-free:test:2",slotsLeft:0,maxSlots:5});
    assert.strictEqual(r.skipped,true,"no slot-free push when still full");
    assert.strictEqual(stub.calls.length,before+2,"skipped slot-free sends nothing");
  }finally{stub.restore();}
}

// Drop reminder/live timing with injected clock (165): not before the
// hour, yes at the hour, deduped, and again next drop (146).
{
  const {env,stub,payloads}=await scenario([ADA,BOB]);
  try{
    const mon1759=new Date(Date.UTC(2026,11,28,17,59)); // Mon, drop 19:00 UTC
    let t=await notifyTick(env,mon1759);
    assert.ok(!t.fired.some(f=>f.event==="drop-reminder"),
      "no reminder before the final hour");
    assert.strictEqual(stub.calls.length,0,"nothing sent at 17:59");
    const mon1800=new Date(Date.UTC(2026,11,28,18,0));
    t=await notifyTick(env,mon1800);
    assert.ok(t.fired.some(f=>f.event==="drop-reminder"),"reminder at 18:00 UTC");
    assert.strictEqual(stub.calls.length,2,"reminder to all subscribers");
    let got=await payloads();
    assert.strictEqual(got[0].headers.ttl,"3600",
      "drop-reminder TTL exact 1h (urgent, never a day late)");
    assert.deepStrictEqual(got[0].payload,{title:NOTIFY_TITLE,
      body:"New contacts drop in 1 hour ⏰\nSave your contact now so you are inside the file when it opens!",
      url:"/#download",tag:"drop-reminder:2026-12-28T19:00:00.000Z"});
    t=await notifyTick(env,mon1800);
    assert.ok(!t.fired.some(f=>f.event==="drop-reminder"),"reminder deduped on re-tick");
    assert.strictEqual(stub.calls.length,2);
    // Drop live just after 19:00, exact locked wording.
    t=await notifyTick(env,new Date(Date.UTC(2026,11,28,19,5)));
    assert.ok(t.fired.some(f=>f.event==="drop-live"),"drop live fired");
    got=await payloads();
    const live=got.filter(g=>g.payload.body.startsWith("New contacts are ready"));
    assert.strictEqual(live.length,2);
    assert.strictEqual(live[0].headers.ttl,"7200","drop-live TTL exact 2h");
    assert.deepStrictEqual(live[0].payload,{title:NOTIFY_TITLE,
      body:"New contacts are ready\nDownload is now available for everyone",
      url:"/#download",tag:"drop-live:2026-12-28T19:00:00.000Z"});
    t=await notifyTick(env,new Date(Date.UTC(2026,11,28,19,20)));
    assert.ok(!t.fired.some(f=>f.event==="drop-live"),"drop live deduped");
    // Next drop (Wed) reminder + live fire again with fresh keys.
    t=await notifyTick(env,new Date(Date.UTC(2026,11,30,18,0)));
    assert.ok(t.fired.some(f=>f.event==="drop-reminder"),"next drop reminder fires");
    t=await notifyTick(env,new Date(Date.UTC(2026,11,30,19,5)));
    assert.ok(t.fired.some(f=>f.event==="drop-live"),"next drop live fires");
    const keys=env.DB._db.prepare(
      "SELECT event_key FROM notify_events WHERE event_key LIKE 'drop-%' ORDER BY event_key")
      .all().map(r=>r.event_key);
    assert.deepStrictEqual(keys,[
      "drop-live:2026-12-28T19:00:00.000Z","drop-live:2026-12-30T19:00:00.000Z",
      "drop-reminder:2026-12-28T19:00:00.000Z","drop-reminder:2026-12-30T19:00:00.000Z"],
      "exact dedupe keys per drop");
  }finally{stub.restore();}
}

// Premium drop-day count (Diana 2026-12-26): NO hourly digest, NO
// per-joiner push. One Premium-only count on drop days from midday
// Lagos, deduped per day; free users get nothing extra.
{
  const {env,stub,payloads}=await scenario([ADA,BOB]);
  try{
    const db=env.DB._db;
    // Wed 2026-12-30 is a drop day; last drop Mon 28th 19:00 UTC.
    db.prepare("INSERT INTO contacts (name,phone,city,created_at) VALUES (?,?,?,?)")
      .run("SecretNameOne.TBC","+2348039990001","Lagos","2026-12-29 09:15:00");
    db.prepare("INSERT INTO contacts (name,phone,city,created_at) VALUES (?,?,?,?)")
      .run("SecretNameTwo.TBC","+2348039990002","Oyo","2026-12-30 08:45:00");
    db.prepare("INSERT INTO contacts (name,phone,city,created_at) VALUES (?,?,?,?)")
      .run("BeforeLastDrop.TBC","+2348039990003","Lagos","2026-12-28 18:00:00");
    // 10:05 UTC = 11:05 Lagos: too early, nothing.
    let t=await notifyTick(env,new Date(Date.UTC(2026,11,30,10,5)));
    assert.ok(!t.fired.some(f=>f.event==="premium-drop-digest"),"no digest before midday Lagos");
    assert.strictEqual(stub.calls.length,0);
    // 11:05 UTC = 12:05 Lagos drop day: Premium Ada only, exact count.
    t=await notifyTick(env,new Date(Date.UTC(2026,11,30,11,5)));
    assert.ok(t.fired.some(f=>f.event==="premium-drop-digest"),
      "premium drop digest fired: "+JSON.stringify(t.fired.map(f=>f.event)));
    let got=await payloads();
    assert.strictEqual(got.length,1,"premium only — free Bob gets no digest");
    assert.strictEqual(got[0].name,"ada");
    assert.strictEqual(got[0].payload.body,
      "2 new contacts since the last drop 🔥\nPremium ⭐ early access from 6pm today — download anytime, free waits till 8pm.");
    assert.strictEqual(got[0].headers.ttl,"7200");
    assert.ok(!/SecretName|803999/.test(got[0].payload.body),"no names/numbers leaked");
    // Same drop day again: deduped.
    const before=stub.calls.length;
    t=await notifyTick(env,new Date(Date.UTC(2026,11,30,13,5)));
    assert.ok(!t.fired.some(f=>f.event==="premium-drop-digest"),"deduped same drop day");
    assert.strictEqual(stub.calls.length,before);
    // Non-drop day (Thu 31st midday Lagos): nothing.
    t=await notifyTick(env,new Date(Date.UTC(2026,11,31,11,5)));
    assert.ok(!t.fired.some(f=>f.event==="premium-drop-digest"),"no digest on non-drop day");
    // (drop-live catch-up for Wed may fire here — that is the free drop
    // announcement, not a digest; assert no second digest payload.)
    got=await payloads();
    assert.strictEqual(got.filter(g=>g.payload.body.includes("since the last drop")).length,1);
  }finally{stub.restore();}
}

// Sponsored tick: countdown broadcast to all, expiry warning to the
// advertiser only, expiry sweep frees the slot with a slot-free push.
{
  const {env,stub,payloads}=await scenario([ADA,BOB]);
  try{
    const db=env.DB._db;
    const soon=sqlTime(new Date(Date.now()+30*60000));
    for(let i=0;i<5;i++)
      db.prepare("INSERT INTO sponsored_ads (phone,business,ad_text,status,ends_at) VALUES (?,?,?,?,?)")
        .run(i===0?"+2348031234567":"+234803123456"+i,"Biz"+i,"text","live",soon);
    let t=await notifyTick(env,new Date());
    assert.ok(t.fired.some(f=>f.event==="slot-countdown-1h"),
      "countdown 1h: "+JSON.stringify(t.fired.map(f=>f.event)));
    assert.ok(t.fired.some(f=>f.event==="ad-expiry-1h"),"advertiser expiry warning");
    let got=await payloads();
    const countdown=got.filter(g=>g.payload.body.includes("slot opens in under 1 hour"));
    assert.strictEqual(countdown.length,2,"countdown broadcast to all");
    assert.strictEqual(countdown[0].headers.ttl,"3600",
      "slot-countdown-1h TTL exact 1h");
    const expiry=got.filter(g=>g.payload.body.includes("ending soon"));
    assert.deepStrictEqual(expiry.map(g=>g.name),["ada"],
      "expiry warning only to the advertiser's phone");
    assert.match(expiry[0].payload.body,/Biz0/);
    assert.strictEqual(expiry[0].headers.ttl,"3600",
      "ad-expiry-1h TTL exact 1h");
    // Expire Biz0: sweep marks it, slot-free broadcast claimed + sent.
    db.prepare("UPDATE sponsored_ads SET ends_at=? WHERE business='Biz0'")
      .run(sqlTime(new Date(Date.now()-60000)));
    const before=stub.calls.length;
    t=await notifyTick(env,new Date());
    assert.strictEqual(db.prepare(
      "SELECT status FROM sponsored_ads WHERE business='Biz0'").get().status,"expired");
    const ev=db.prepare(
      "SELECT event_key,audience,sent FROM notify_events WHERE event_key LIKE 'slot-free:expired:%'").get();
    assert.ok(ev,"slot-free event claimed on expiry");
    assert.strictEqual(ev.audience,"all");
    got=await payloads();
    const free=got.slice(before).filter(g=>g.payload.body.includes("slot is FREE"));
    assert.strictEqual(free.length,2,"slot-free push delivered to all");
    assert.strictEqual(free[0].headers.ttl,"3600","slot-free TTL exact 1h");
    assert.strictEqual(ev.sent,2,"slot-free sent count recorded");
  }finally{stub.restore();}
}
// Round-2 issue 148: exact TTL per event-key class + audience, driven
// through the real notify entry points (not just tick scenarios).
{
  const {env,stub}=await scenario([ADA]);
  try{
    const ownerRec=await push.receiver();
    await push.seedSub(env,"https://push.example/owner",ownerRec,ownerPhone());
    const cases=[
      ["drop-reminder:ttl",3600],["drop-live:ttl",7200],
      ["premium-drop-digest:ttl",7200],["slot-free:ttl",3600],
      ["slot-countdown-1h:ttl",3600],["slot-countdown-24h:ttl",7200],
      ["ad-expiry-1h:ttl",3600],["ad-expiry-24h:ttl",7200],
      ["ad-live:ttl",7200],["slots-full:ttl",7200],
      ["generic-broadcast:ttl",7200]];
    for(const [key,ttl] of cases){
      const before=stub.calls.length;
      const r=await notifyBroadcast(env,{key,audience:"all",body:"ttl "+key});
      assert.strictEqual(r.sent,2,key+" sent to both subscribers");
      for(const call of stub.calls.slice(before))
        assert.strictEqual(call.headers.ttl,String(ttl),
          key+" TTL exact "+ttl);
    }
    let before=stub.calls.length;
    let r=await notifyPhone(env,{key:"private:ttl",phone:"+2348031234567",
      body:"private"});
    assert.strictEqual(r.sent,1);
    assert.strictEqual(stub.calls[before].headers.ttl,"86400",
      "private phone push TTL exact 24h");
    before=stub.calls.length;
    r=await notifyOwner(env,{key:"owner:ttl",body:"owner"});
    assert.strictEqual(r.sent,1);
    assert.deepStrictEqual(stub.calls.slice(before).map(c=>c.url),
      ["https://push.example/owner"],"owner push only to owner sub");
    assert.strictEqual(stub.calls[before].headers.ttl,"86400",
      "owner push TTL exact 24h");
    // Explicit ttlSeconds override is honoured exactly, not clamped away.
    before=stub.calls.length;
    r=await notifyBroadcast(env,{key:"override:ttl",audience:"all",
      body:"override",ttlSeconds:1800});
    assert.strictEqual(stub.calls[before].headers.ttl,"1800",
      "explicit TTL override exact");
  }finally{stub.restore();}
}
console.log("notify.test.mjs OK");
