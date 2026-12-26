// Fluid responsive typography (Oluwayemi-style): viewport width=device-width,
// initial-scale=1, NO CSS zoom. Root type = clamp() by screen width; full-width
// padding clamp(16px,5vw,28px). A-/A+ is font scale only (85-125%), default 100%.
// Old tbc-page-size zoom values are ignored (new tbc-font-scale key).
import assert from "node:assert";
import { readFileSync } from "node:fs";
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const profile = readFileSync(new URL("../profile.html", import.meta.url), "utf8");
const STEPS = [0.85, 0.925, 1, 1.075, 1.15, 1.25];
function extract(html){return html.match(/<script>\(function\(\)\{var STEPS=([\s\S]*?)\}\)\(\);<\/script>/)[0].replace(/^<script>|<\/script>$/g,"");}
function run(html, stored, oldZoom){
  const props={}, data={};
  if(stored!==null)data["tbc-font-scale"]=stored;
  if(oldZoom)data["tbc-page-size"]=oldZoom;
  const document={documentElement:{style:{setProperty:(k,v)=>{props[k]=v;}},dataset:{}}};
  const localStorage={getItem:k=>data[k]??null,setItem:(k,v)=>{data[k]=v;}};
  const window={innerWidth:390,devicePixelRatio:3,screen:{width:390,height:844}};
  new Function("document","localStorage","window","screen",extract(html))(document,localStorage,window,window.screen);
  return {props,data,window};
}
for(const [name,html] of [["index",index],["profile",profile]]){
  assert.equal(run(html,null).props["--tbc-font-scale"],"1",`${name}: default 100% font scale`);
  assert.equal(run(html,null,"0.75").props["--tbc-font-scale"],"1",`${name}: old zoom 75 ignored`);
  assert.deepEqual(run(html,null).window.__tbcPageSizeSteps,STEPS);
  for(const s of STEPS) assert.equal(run(html,String(s)).props["--tbc-font-scale"],String(s),`${name}: preserved ${s}`);
  assert.equal(run(html,"banana").props["--tbc-font-scale"],"1");
  assert.equal(run(html,"5").props["--tbc-font-scale"],"1");
  const r=run(html,null);
  assert.equal(r.window.__tbcStepPageSize(-1),0.925);
  assert.equal(r.window.__tbcStepPageSize(-1),0.85);
  assert.equal(r.window.__tbcStepPageSize(-1),0.85,"stops at 85%");
  for(const s of STEPS.slice(1)) assert.equal(r.window.__tbcStepPageSize(1),s);
  assert.equal(r.window.__tbcStepPageSize(1),1.25,"stops at 125%");
  assert.equal(r.data["tbc-font-scale"],"1.25","choice persisted");
  // No CSS zoom property anywhere; fluid clamp type + full-width padding.
  assert.doesNotMatch(html,/(?<![-\w])zoom\s*:/,`${name}: no CSS zoom`);
  assert.match(html,/html\{(?:background:#fff;)?font-size:calc\(clamp\(15px,4\.1vw,17\.5px\)\*var\(--tbc-font-scale,1\)\)/);
  assert.match(html,/h1\{font-size:calc\(clamp\(2\.1rem,9\.5vw,3rem\)/);
  assert.match(html,/section\{padding-left:clamp\(16px,5vw,28px\);padding-right:clamp\(16px,5vw,28px\)\}/);
  assert.match(html,/width=device-width, ?initial-scale=1/);
  assert.ok(html.indexOf("tbc-font-scale")<html.indexOf("<style>"),"font scale before first paint");
}
assert.equal((index.match(/input[^{]*\{[^}]*font-size:17px !important/g)||[]).length,2,"inputs fixed 17px, no iOS zoom");
assert.match(profile,/input,select\{[^}]*font-size:17px;/);
assert.doesNotMatch(profile,/Text size|size-down|size-up/,"profile: no text-size control");
for(const id of ["size-down","size-value","size-up"]) assert.match(index,new RegExp(`id="${id}"`));
assert.match(index,/Text size:/); assert.match(index,/id="size-value">100%</);
assert.match(profile,/main\{width:100%;max-width:none;margin:0;padding:0\}/);
assert.match(profile,/body\{margin:0;[^}]*background:#fff;/,"profile body white, no green strip");
assert.match(profile,/\.share-box\{[^}]*background:#fff;/,"share box white only");
assert.doesNotMatch(profile,/linear-gradient\(180deg,#e7f8ee/,"no mint strip");
console.log("page-size.test.mjs: all assertions passed");
