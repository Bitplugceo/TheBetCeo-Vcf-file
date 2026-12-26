// Fluid responsive typography, compact (previous 75% feel fluidly): viewport
// width=device-width, initial-scale=1, NO CSS zoom. Root clamp 13.5-15px,
// --tbc-fluid ~.85, headings smaller, header compact/no overlap, buttons and
// padding smaller. A-/A+ is font scale only (85-125%), default 100%.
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
  assert.match(html,/html\{(?:background:#fff;)?font-size:calc\(clamp\(13\.5px,3\.7vw,15px\)\*var\(--tbc-font-scale,1\)\)/);
  assert.match(html,/:root\{--tbc-font-scale:1;--tbc-fluid:\.85\}/);
  assert.match(html,/h1\{font-size:clamp\(1\.55rem,6\.4vw,2rem\)/);
  assert.match(html,/h2\{font-size:clamp\(1\.15rem,4\.8vw,1\.45rem\)/);
  assert.match(html,/width=device-width, ?initial-scale=1/);
  assert.ok(html.indexOf("tbc-font-scale")<html.indexOf("<style>"),"font scale before first paint");
}
assert.equal((index.match(/input[^{]*\{[^}]*font-size:17px !important/g)||[]).length,2,"inputs fixed 17px, no iOS zoom");
assert.match(profile,/input,select\{[^}]*font-size:17px;/);
assert.doesNotMatch(profile,/Text size|size-down|size-up/,"profile: no text-size control");
for(const id of ["size-down","size-value","size-up"]) assert.match(index,new RegExp(`id="${id}"`));
assert.match(index,/Text size:/); assert.match(index,/id="size-value">100%</);
// Compact header: brand shrinks, actions cannot overlap; smaller buttons.
assert.match(index,/header\{padding:calc\(22px \+ env\(safe-area-inset-top\)\) 4vw 12px;gap:8px\}/);
assert.match(index,/\.brand\{flex:1 1 auto;gap:7px;overflow:hidden\}/);
assert.match(index,/\.brand img\{width:32px;height:32px/);
assert.match(index,/header \.btn\{padding:7px 9px/);
assert.match(index,/@media \(max-width:430px\)\{\.brand small\{display:none\}/);
assert.match(index,/\.btn\.big\{padding:12px 14px;min-height:44px/);
assert.match(index,/section\{padding:24px clamp\(14px,4\.5vw,24px\)\}/);
assert.match(profile,/header\{padding:calc\(32px \+ env\(safe-area-inset-top\)\) 5vw 14px;gap:8px\}/);
assert.match(profile,/\.avatar\{width:76px;height:76px\}/);
assert.match(profile,/main\{width:100%;max-width:none;margin:0;padding:0\}/);
assert.match(profile,/body\{margin:0;[^}]*background:#fff;/,"profile body white, no green strip");
assert.match(profile,/\.share-box\{[^}]*background:#fff;/,"share box white only");
assert.doesNotMatch(profile,/linear-gradient\(180deg,#e7f8ee/,"no mint strip");
console.log("page-size.test.mjs: all assertions passed");
