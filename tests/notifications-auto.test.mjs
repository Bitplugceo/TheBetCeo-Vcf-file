import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const index=readFileSync(new URL("../index.html",import.meta.url),"utf8");
const profile=readFileSync(new URL("../profile.html",import.meta.url),"utf8");

// Prompt sheet exists, once-only wording, Allow/Later
assert.ok(index.includes('id="notify-prompt"'),"notify prompt sheet");
assert.ok(index.includes('id="notify-prompt-allow"')&&index.includes('id="notify-prompt-later"'),"allow/later buttons");
assert.ok(index.includes("asks ONCE on first open"),"once-only rule stated");
// Once-only guards: prompted flag, already-asked flag, granted, OFF
assert.ok(index.includes('NOTIFY_PROMPTED_KEY="tbc-notify-prompted-once"'),"prompted key");
assert.ok(index.includes('store.get(NOTIFY_PROMPTED_KEY)==="1")return; // once only'),"never prompt twice");
assert.ok(index.includes('store.get("bitplug-notify")'),"already asked before = no prompt");
assert.ok(index.includes('Notification.permission==="granted"){ store.set(NOTIFY_PROMPTED_KEY,"1"); return; }'),"granted = never prompt");
assert.ok(index.includes("if(notificationsOff()||"),"OFF = never prompt");
// Installed app only, waits for setup wizard/other sheets
assert.ok(index.includes("if(!installStandalone())return;"),"standalone only");
assert.ok(index.includes('"setup-wizard"'),"waits for setup wizard");
// Later / denied mark prompted so it never auto-asks again
assert.ok((index.match(/store\.set\(NOTIFY_PROMPTED_KEY,"1"\)/g)||[]).length>=5,"prompted set on later/denied/on");
// Auto subscribe silently when granted, respects OFF
assert.ok(index.includes("await subscribePush(false);"),"silent auto subscribe on open");
assert.ok(index.includes("if(notificationsOff()){ updateNotifyToggle(false); return; }"),"auto subscribe respects OFF");
// Settings toggles on main + profile, OFF unsubscribes + deletes server sub
for(const [name,html] of [["index",index],["profile",profile]]){
  assert.ok(html.includes("tbc-notifications-off"),name+" off key shared");
  assert.ok(html.includes("Notifications: ON ✅ — tap to turn OFF"),name+" toggle ON state");
  assert.ok(html.includes('method:"DELETE"'),name+" toggle OFF deletes subscription");
  assert.ok(html.includes("unsubscribe()"),name+" toggle OFF unsubscribes");
  assert.ok(html.includes("requestPermission()"),name+" toggle ON requests permission (user tap)");
}
assert.ok(profile.includes('id="notify-toggle"'),"profile settings toggle");
assert.ok(index.includes('id="notify-btn" aria-pressed='),"main toggle aria-pressed");
// Browser Allow tap cannot be bypassed: wording present, no fake auto-grant
assert.ok(index.includes("that one tap is required by iPhone/Android, nobody can skip it"),"allow tap honesty");
console.log("notifications-auto.test.mjs OK");
