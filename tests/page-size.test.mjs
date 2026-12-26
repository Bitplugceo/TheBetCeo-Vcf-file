// Safari-style page zoom: auto by device screen (small 75%, normal 85%, large 100%),
// A- / A+ steps 50/75/85/100/115/125/150, choice preserved,
// inputs stay effectively 17px so tapping a box never zooms.
import assert from "node:assert";
import { readFileSync } from "node:fs";

const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const profile = readFileSync(new URL("../profile.html", import.meta.url), "utf8");
const STEPS = [0.5, 0.75, 0.85, 1, 1.15, 1.25, 1.5];

function extract(html) {
  return html.match(/<script>\(function\(\)\{var STEPS=([\s\S]*?)\}\)\(\);<\/script>/)[0]
    .replace(/^<script>|<\/script>$/g, "");
}
function run(html, stored, width = 390, dpr = 3) {
  const props = {};
  const data = {}; if (stored !== null) data["tbc-page-size"] = stored;
  const store = { get v() { return data["tbc-page-size"] ?? null; }, set v(x) { data["tbc-page-size"] = x; }, data };
  const document = { documentElement: { style: { setProperty: (k, v) => { props[k] = v; } }, dataset: {} } };
  const localStorage = { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
  const window = { innerWidth: width, innerHeight: 844, devicePixelRatio: dpr, screen: { width, height: 844 } };
  new Function("document", "localStorage", "window", "screen", extract(html))(document, localStorage, window, window.screen);
  return { props, store, window, document };
}

for (const [name, html] of [["index", index], ["profile", profile]]) {
  // New user: Safari 75% automatically, default not forced into storage.
  let r = run(html, null);
  assert.equal(r.props["--tbc-page-size"], "0.75", `${name}: small phone gets 75%`);
  assert.equal(r.store.v, null, `${name}: auto zoom is not a user choice`);
  assert.equal(JSON.parse(r.store.data["tbc-device-profile"]).class, "small");
  assert.equal(JSON.parse(r.store.data["tbc-device-profile"]).dpr, 3);
  assert.equal(run(html, null, 430, 3).props["--tbc-page-size"], "0.85", `${name}: normal phone 85%`);
  assert.equal(run(html, null, 768, 2).props["--tbc-page-size"], "1", `${name}: large screen 100%`);
  assert.equal(run(html, "0.5", 768, 2).props["--tbc-page-size"], "0.5", `${name}: user choice beats device`);
  assert.deepEqual(r.window.__tbcPageSizeSteps, STEPS, `${name}: Safari steps`);

  // Every chosen step preserved exactly.
  for (const step of STEPS) {
    r = run(html, String(step));
    assert.equal(r.props["--tbc-page-size"], String(step), `${name}: preserved ${step}`);
  }
  // Old slider values snap to nearest Safari step; garbage/out-of-range -> 75%.
  assert.equal(run(html, "0.8").props["--tbc-page-size"], "0.75", `${name}: old 80% snaps`);
  assert.equal(run(html, "1.1").props["--tbc-page-size"], "1.15", `${name}: old 110% snaps`);
  assert.equal(run(html, "banana").props["--tbc-page-size"], "0.75");
  assert.equal(run(html, "5").props["--tbc-page-size"], "0.75", `${name}: out-of-range falls back`);

  // A- / A+ walk the exact steps and stop at both ends, persisting choice.
  r = run(html, null);
  assert.equal(r.window.__tbcStepPageSize(-1), 0.5);
  assert.equal(r.window.__tbcStepPageSize(-1), 0.5, `${name}: stops at 50%`);
  for (const step of STEPS.slice(1)) assert.equal(r.window.__tbcStepPageSize(1), step);
  assert.equal(r.window.__tbcStepPageSize(1), 1.5, `${name}: stops at 150%`);
  assert.equal(r.store.v, "1.5", `${name}: choice persisted`);
  assert.equal(run(html, r.store.v).props["--tbc-page-size"], "1.5", `${name}: choice preserved next open`);
}

// Wiring: before first paint, full-width body zoom, compensated inputs.
assert.ok(index.indexOf("tbc-page-size") < index.indexOf("<style>"), "index size before first paint");
assert.ok(profile.indexOf("tbc-page-size") < profile.indexOf("<style>"), "profile size before first paint");
assert.match(index, /body \{[^}]*zoom:var\(--tbc-page-size,\.75\)/);
assert.match(profile, /body\{zoom:var\(--tbc-page-size,\.75\);margin:0;/);
assert.equal((index.match(/font-size:calc\(17px \/ var\(--tbc-page-size,\.75\)\) !important/g) || []).length, 2);
assert.match(profile, /input,select\{[^}]*font-size:calc\(17px \/ var\(--tbc-page-size,\.75\)\)/); assert.doesNotMatch(profile,/Page zoom/); assert.doesNotMatch(profile,/⚙️ Settings/);
assert.match(index, /initial-scale=1, maximum-scale=1, user-scalable=no/);

// Zoom only small at end of main page; profile has no zoom control.
assert.doesNotMatch(profile,/zoom-down|zoom-up|zoom-value/);
for (const id of ["size-down", "size-value", "size-up"]) assert.match(index, new RegExp(`id="${id}"`));
assert.match(index, /id="size-down"[^>]*>A−</);
assert.match(index, /id="size-up"[^>]*>A\+</);

// Profile full screen: no slim centered card.
assert.match(profile, /main\{width:100%;max-width:none;margin:0;padding:0\}/);
assert.match(profile, /\.card\{background:#fff;border-radius:0;box-shadow:none;border:0;padding:26px 6vw 44px;text-align:center;width:100%;/);
assert.doesNotMatch(profile, /main\{[^}]*max-width:(?!none)/);

console.log("page-size.test.mjs: all assertions passed");
