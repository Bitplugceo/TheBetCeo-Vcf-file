// Safari-style page zoom: default 75% (full width, smaller text),
// A- / A+ steps 50/75/85/100/115/125/150, choice preserved,
// inputs stay effectively 17px so tapping a box never zooms.
import assert from "node:assert";
import { readFileSync } from "node:fs";

const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const profile = readFileSync(new URL("../profile.html", import.meta.url), "utf8");
const STEPS = [0.5, 0.75, 0.85, 1, 1.15, 1.25, 1.5];

function extract(html) {
  return html.match(/<script>\(function\(\)\{var DEFAULT=([\s\S]*?)\}\)\(\);<\/script>/)[0]
    .replace(/^<script>|<\/script>$/g, "");
}
function run(html, stored) {
  const props = {};
  const store = { v: stored };
  const document = { documentElement: { style: { setProperty: (k, v) => { props[k] = v; } }, dataset: {} } };
  const localStorage = { getItem: () => store.v, setItem: (k, v) => { store.v = v; } };
  const window = {};
  new Function("document", "localStorage", "window", extract(html))(document, localStorage, window);
  return { props, store, window };
}

for (const [name, html] of [["index", index], ["profile", profile]]) {
  // New user: Safari 75% automatically, default not forced into storage.
  let r = run(html, null);
  assert.equal(r.props["--tbc-page-size"], "0.75", `${name}: new users get 75%`);
  assert.equal(r.store.v, null, `${name}: default not stored`);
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
assert.match(profile, /body\{zoom:\.75;margin:0;/); // profile fixed 75%
assert.equal((index.match(/font-size:calc\(17px \/ var\(--tbc-page-size,\.75\)\) !important/g) || []).length, 2);
assert.match(profile, /input,select\{[^}]*font-size:calc\(17px \/ \.75\)/); assert.match(profile,/<label>Page zoom<\/label>/); assert.doesNotMatch(profile,/⚙️ Settings/);
assert.match(index, /initial-scale=1, maximum-scale=1, user-scalable=no/);

// Safari A- / % / A+ controls on profile Settings and index footer.
for (const id of ["zoom-down", "zoom-value", "zoom-up"]) assert.match(profile, new RegExp(`id="${id}"`));
assert.match(profile, /id="zoom-down"[^>]*>A−</);
assert.match(profile, /id="zoom-up"[^>]*>A\+</);
for (const pct of ["50%", "75%", "85%", "100%", "115%", "125%", "150%"])
  assert.ok(profile.includes(`<span>${pct}</span>`), `profile step label ${pct}`);
assert.doesNotMatch(profile, /zoom-range|Smaller|id="zoom-normal"/);
for (const id of ["size-down", "size-value", "size-up"]) assert.match(index, new RegExp(`id="${id}"`));
assert.match(index, /id="size-down"[^>]*>A−</);
assert.match(index, /id="size-up"[^>]*>A\+</);

// Profile full screen: no slim centered card.
assert.match(profile, /main\{width:100%;max-width:none;margin:0;padding:0\}/);
assert.match(profile, /\.card\{background:#fff;border-radius:0;box-shadow:none;border:0;padding:26px 6vw 44px;text-align:center;width:100%;/);
assert.doesNotMatch(profile, /main\{[^}]*max-width:(?!none)/);

console.log("page-size.test.mjs: all assertions passed");
