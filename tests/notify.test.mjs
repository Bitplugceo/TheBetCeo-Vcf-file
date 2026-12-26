import assert from "node:assert";
import {DatabaseSync} from "node:sqlite";
import {notifyBroadcast,notifyNewAdLive,notifySlotFree,claimEvent} from "../functions/api/notify.js";
import {notifyTick} from "../functions/api/notify-cron.js";
import {ensureSponsoredTables} from "../functions/api/sponsored.js";
import {ensureTables} from "../functions/api/contacts.js";
function mockDB(){const db=new DatabaseSync(":memory:");
 const prep=sql=>{let args=[];const st={bind(...a){args=a;return st;},
  async run(){const r=db.prepare(sql).run(...args.map(a=>a instanceof Uint8Array?Buffer.from(a):a));
    return{meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};},
  async first(){return db.prepare(sql).get(...args)||null;},
  async all(){return{results:db.prepare(sql).all(...args)};}};return st;};
 return {prepare:prep,async batch(stmts){const out=[];for(const s of stmts)out.push(await s.run());return out;},_db:db};}
const env={DB:mockDB()}; // no VAPID: sends return 0 but dedupe must still claim
// dedupe: same key fires once, ever
assert.equal(await claimEvent(env,"k1","all","hi","/"),true);
assert.equal(await claimEvent(env,"k1","all","hi","/"),false);
let r=await notifyBroadcast(env,{key:"b1",audience:"all",body:"hello",url:"/"});
assert.equal(r.deduped,false);
r=await notifyBroadcast(env,{key:"b1",audience:"all",body:"hello",url:"/"});
assert.equal(r.deduped,true,"second broadcast same key deduped");
// new ad + slots full, then slot free
r=await notifyNewAdLive(env,{id:7,business:"Ada Fashion",ends_at:"2027-01-01 00:00:00"},{liveCount:5,maxSlots:5});
assert.equal(r.newAd.deduped,false);assert.equal(r.full.deduped,false);
r=await notifyNewAdLive(env,{id:7,business:"Ada Fashion",ends_at:"2027-01-01 00:00:00"},{liveCount:5,maxSlots:5});
assert.equal(r.newAd.deduped,true);
r=await notifySlotFree(env,{key:"slot-free:test:1",slotsLeft:1,maxSlots:5});
assert.equal(r.deduped,false);
r=await notifySlotFree(env,{key:"slot-free:test:2",slotsLeft:0,maxSlots:5});
assert.equal(r.skipped,true,"no slot-free push when still full");
// tick: drop reminder (Mon 19:30 UTC = 20:30 Lagos? drop 19:00 UTC; use 18:30 UTC Mon)
await ensureTables(env.DB);await ensureSponsoredTables(env.DB);
env.DB._db.prepare("UPDATE sponsored_settings SET preview_full=0,preview_ends_at=NULL").run();
const monday1830=new Date(Date.UTC(2026,11,28,18,30)); // Mon 2026-12-28
assert.equal(monday1830.getUTCDay(),1);
let t=await notifyTick(env,monday1830);
assert.ok(t.fired.some(f=>f.event==="drop-reminder"),"drop reminder fired: "+JSON.stringify(t.fired));
t=await notifyTick(env,monday1830);
assert.ok(!t.fired.some(f=>f.event==="drop-reminder"),"drop reminder deduped on re-tick");
// tick: drop live just after 19:00 UTC
t=await notifyTick(env,new Date(Date.UTC(2026,11,28,19,5)));
assert.ok(t.fired.some(f=>f.event==="drop-live"),"drop live fired");
// tick: full slots countdown ending within 1h + advertiser expiry warning
const soon=new Date(Date.now()+30*60000).toISOString().slice(0,19).replace("T"," ");
for(let i=0;i<5;i++)
  env.DB._db.prepare("INSERT INTO sponsored_ads (phone,business,ad_text,status,ends_at) VALUES (?,?,?,?,?)")
    .run("+234803123456"+i,"Biz"+i,"text","live",soon);
t=await notifyTick(env,new Date());
assert.ok(t.fired.some(f=>f.event==="slot-countdown-1h"),"countdown 1h: "+JSON.stringify(t.fired.map(f=>f.event)));
assert.ok(t.fired.some(f=>f.event==="ad-expiry-1h"),"advertiser expiry warning");
// tick: expiry sweep frees slot + slot-free broadcast claimed
const past=new Date(Date.now()-60000).toISOString().slice(0,19).replace("T"," ");
env.DB._db.prepare("UPDATE sponsored_ads SET ends_at=? WHERE business='Biz0'").run(past);
t=await notifyTick(env,new Date());
const row=env.DB._db.prepare("SELECT status FROM sponsored_ads WHERE business='Biz0'").get();
assert.equal(row.status,"expired");
const ev=env.DB._db.prepare("SELECT event_key FROM notify_events WHERE event_key LIKE 'slot-free:expired:%'").get();
assert.ok(ev,"slot-free event claimed on expiry");
// digest: contacts joined in previous hour
const hourStart=new Date();hourStart.setUTCMinutes(0,0,0);
const now=new Date(hourStart.getTime()+65*60000); // next hour: digest window = this hour
const inPrev=new Date(hourStart.getTime()+30*60000).toISOString().slice(0,19).replace("T"," ");
env.DB._db.prepare("INSERT INTO contacts (name,phone,city,created_at) VALUES (?,?,?,?)")
  .run("New Person.TBC","+2348039999999","Lagos",inPrev);
t=await notifyTick(env,now);
assert.ok(t.fired.some(f=>f.event==="digest"),"hourly digest fired: "+JSON.stringify(t.fired.map(f=>f.event)));
t=await notifyTick(env,now);
assert.ok(!t.fired.some(f=>f.event==="digest"),"digest deduped same hour");
console.log("notify.test.mjs OK");
