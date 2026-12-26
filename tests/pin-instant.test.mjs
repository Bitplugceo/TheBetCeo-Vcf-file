// Proves VCF admin PIN auto-submit: known length = instant on last digit,
// unknown length = auto-submit after a 300ms typing pause for any PIN >= 4,
// and the top Close button is half its old size (10px/18px/16px -> 5/9/8).
import assert from "node:assert";
import { readFileSync } from "node:fs";

const admin = readFileSync(new URL("../admin-panel.html", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");

// Extract the real scheduler code from the page and run it with stubs.
const chunk = admin.match(/\/\/ PIN-AUTO-BEGIN([\s\S]*?)\/\/ PIN-AUTO-END/)[1];

function harness({ value, knownLen }) {
  let logins = 0, timer = null, cleared = 0;
  const $ = () => ({ value });
  const localStorage = { getItem: () => (knownLen ? String(knownLen) : null) };
  const doLogin = () => { logins++; };
  const setTimeoutStub = (fn, ms) => { timer = { fn, ms }; return 1; };
  const clearTimeoutStub = () => { cleared++; timer = null; };
  const schedule = new Function("$", "localStorage", "doLogin", "setTimeout", "clearTimeout",
    chunk + "\nreturn schedulePinAutoSubmit;")($, localStorage, doLogin, setTimeoutStub, clearTimeoutStub);
  return { schedule, get logins() { return logins; }, get timer() { return timer; }, get cleared() { return cleared; } };
}

// Known length: instant on the last digit, no timer.
let h = harness({ value: "1234", knownLen: 4 });
h.schedule();
assert.equal(h.logins, 1, "known length submits instantly");
assert.equal(h.timer, null, "known length sets no pause timer");

// Known length not yet reached: no instant submit, pause fallback armed.
h = harness({ value: "12345", knownLen: 6 });
h.schedule();
assert.equal(h.logins, 0);
assert.equal(h.timer.ms, 300);

// Unknown length, 4 digits: auto-submit after exactly 300ms pause.
h = harness({ value: "9876", knownLen: 0 });
h.schedule();
assert.equal(h.logins, 0, "does not submit before the pause");
assert.equal(h.timer.ms, 300, "pause is 300ms");
h.timer.fn();
assert.equal(h.logins, 1, "pause fires the login by itself");

// Unknown length, longer PIN (6 digits) also auto-submits on pause.
h = harness({ value: "987654", knownLen: 0 });
h.schedule();
h.timer.fn();
assert.equal(h.logins, 1);

// Under 4 digits: never auto-submits.
h = harness({ value: "987", knownLen: 0 });
h.schedule();
assert.equal(h.logins, 0);
assert.equal(h.timer, null);

// Continued typing resets the pause (previous timer cleared).
h = harness({ value: "9876", knownLen: 0 });
h.schedule(); h.schedule();
assert.ok(h.cleared >= 1, "new keystroke clears the old pause timer");

// Wiring: input handler calls the scheduler; numeric keyboard kept.
assert.match(admin, /addEventListener\("input",\(\)=>\{[^}]*schedulePinAutoSubmit\(\)/s);
assert.match(admin, /id="owner-code"[^>]*inputmode="numeric"/);

// Close button halved.
assert.match(index, /id="admin-close"[^>]*padding:5px 9px;font-weight:800;font-size:8px">Close ✕/);
assert.doesNotMatch(index, /padding:10px 18px;font-weight:800;font-size:16px">Close/);

console.log("pin-instant.test.mjs: all assertions passed");
