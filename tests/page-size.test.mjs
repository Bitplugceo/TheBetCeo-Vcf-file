// Default page size is reduced (88%) for new users / installed app,
// a size the user chose is preserved, and inputs stay effectively 17px
// so tapping a box never zooms.
import assert from "node:assert";
import { readFileSync } from "node:fs";

const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");

// Extract and run the real early size script with stubs.
const script = index.match(/<script>\(function\(\)\{var DEFAULT=([\s\S]*?)\}\)\(\);<\/script>/)[0]
  .replace(/^<script>|<\/script>$/g, "");

function run(stored) {
  const props = {};
  const store = { v: stored };
  const document = { documentElement: { style: { setProperty: (k, v) => { props[k] = v; } }, dataset: {} } };
  const localStorage = {
    getItem: () => store.v,
    setItem: (k, v) => { store.v = v; },
  };
  const window = {};
  new Function("document", "localStorage", "window", script)(document, localStorage, window);
  return { props, store, window };
}

// New user (nothing stored): reduced 88% automatically.
let r = run(null);
assert.equal(r.props["--tbc-page-size"], "0.88", "new users get reduced size");
assert.equal(r.store.v, null, "default is not forced into storage");

// User chose Normal before: preserved, not overridden by the default.
r = run("1");
assert.equal(r.props["--tbc-page-size"], "1", "chosen Normal size preserved");

// User chose Smaller before: preserved.
r = run("0.88");
assert.equal(r.props["--tbc-page-size"], "0.88");

// Garbage stored value falls back to the reduced default.
r = run("banana");
assert.equal(r.props["--tbc-page-size"], "0.88");
r = run("5");
assert.equal(r.props["--tbc-page-size"], "0.88", "out-of-range falls back");

// Choosing a size persists it for next open / installed app.
r = run(null);
r.window.__tbcSetPageSize(1);
assert.equal(r.store.v, "1");
assert.equal(r.props["--tbc-page-size"], "1");
r.window.__tbcSetPageSize(0.88);
assert.equal(r.store.v, "0.88");

// Wiring: size script runs before the stylesheet (no big-then-shrink flash),
// body uses it, inputs are compensated to an effective 17px (no tap zoom),
// viewport stays locked, footer choice exists.
assert.ok(index.indexOf("tbc-page-size") < index.indexOf("<style>"), "size set before first paint");
assert.match(index, /body \{[^}]*zoom:var\(--tbc-page-size,\.88\)/);
assert.equal((index.match(/font-size:calc\(17px \/ var\(--tbc-page-size,\.88\)\) !important/g) || []).length, 2,
  "both input rules compensated");
assert.doesNotMatch(index, /input[^{]*\{[^}]*font-size:17px !important/);
assert.match(index, /initial-scale=1, maximum-scale=1, user-scalable=no/);
assert.match(index, /id="size-small"/);
assert.match(index, /id="size-normal"/);
// Effective input size at the default: 17 / 0.88 * 0.88 = 17px >= 16px iOS no-zoom floor.
assert.ok(17 / 0.88 * 0.88 >= 16);

console.log("page-size.test.mjs: all assertions passed");
