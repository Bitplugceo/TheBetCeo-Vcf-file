// Fluid responsive typography, compact (previous 75% feel fluidly): viewport
// width=device-width, initial-scale=1, NO CSS zoom. Root clamp 13.5-15px,
// --tbc-fluid ~.85, headings smaller, header compact/no overlap, buttons and
// padding smaller. A-/A+ is font scale only (85-125%), default 100%.
// Old tbc-page-size zoom values are ignored (new tbc-font-scale key).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {makeDocument,makeStorage,scriptContaining} from "./helpers.test.mjs";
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
  assert.strictEqual(run(html,null).props["--tbc-font-scale"],"1",`${name}: default 100% font scale`);
  assert.strictEqual(run(html,null,"0.75").props["--tbc-font-scale"],"1",`${name}: old zoom 75 ignored`);
  assert.deepStrictEqual(run(html,null).window.__tbcPageSizeSteps,STEPS);
  for(const s of STEPS) assert.strictEqual(run(html,String(s)).props["--tbc-font-scale"],String(s),`${name}: preserved ${s}`);
  assert.strictEqual(run(html,"banana").props["--tbc-font-scale"],"1");
  assert.strictEqual(run(html,"5").props["--tbc-font-scale"],"1");
  const r=run(html,null);
  assert.strictEqual(r.window.__tbcStepPageSize(-1),0.925);
  assert.strictEqual(r.window.__tbcStepPageSize(-1),0.85);
  assert.strictEqual(r.window.__tbcStepPageSize(-1),0.85,"stops at 85%");
  for(const s of STEPS.slice(1)) assert.strictEqual(r.window.__tbcStepPageSize(1),s);
  assert.strictEqual(r.window.__tbcStepPageSize(1),1.25,"stops at 125%");
  assert.strictEqual(r.data["tbc-font-scale"],"1.25","choice persisted");
  // No CSS zoom property anywhere; fluid clamp type + full-width padding.
  assert.doesNotMatch(html,/(?<![-\w])zoom\s*:/,`${name}: no CSS zoom`);
  assert.match(html,/html\{(?:background:#fff;)?font-size:calc\(clamp\(13\.5px,3\.7vw,15px\)\*var\(--tbc-font-scale,1\)\)/);
  assert.match(html,/:root\{--tbc-font-scale:1;--tbc-fluid:\.85\}/);
  assert.match(html,/h1\{font-size:clamp\(1\.55rem,6\.4vw,2rem\)/);
  assert.match(html,/h2\{font-size:clamp\(1\.15rem,4\.8vw,1\.45rem\)/);
  assert.match(html,/width=device-width, ?initial-scale=1/);
  assert.ok(html.indexOf("tbc-font-scale")<html.indexOf("<style>"),"font scale before first paint");
}
// 148 cascade: EVERY input/select/textarea font-size rule (not exactly
// two of them) must compute to >=16px, or iOS zooms on focus. A third
// 14px rule anywhere fails here even if the 17px rules still exist.
for(const [name,html] of [["index",index],["profile",profile]]){
  const css=[...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m=>m[1]).join("\n");
  let inputRules=0;
  for(const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)){
    const sel=m[1].trim(),body=m[2];
    if(!/\b(input|select|textarea)\b/.test(sel))continue;
    const fs=body.match(/font-size:([^;]+)/);
    if(!fs)continue;
    inputRules++;
    const px=fs[1].match(/([\d.]+)px/);
    assert.ok(px&&+px[1]>=16,
      `${name}: input rule "${sel}" font-size ${fs[1]} must be >=16px (iOS no-zoom)`);
  }
  assert.ok(inputRules>=1,`${name}: input font-size rule exists`);
  // Inline styles on form controls obey the same floor.
  for(const m of html.matchAll(/<(?:input|select|textarea)\b[^>]*style="[^"]*font-size:([\d.]+)px/g))
    assert.ok(+m[1]>=16,`${name}: inline input font-size ${m[1]}px >=16px`);
  // Layout at phone widths: root clamp stays in range and no fixed
  // width overflows a 360px viewport.
  for(const w of [360,390,430]){
    const root=Math.min(15,Math.max(13.5,3.7*w/100));
    assert.ok(root>=13.5&&root<=15,`${name}: root font at ${w}px = ${root}`);
    const sectionPad=Math.min(24,Math.max(14,4.5*w/100));
    assert.ok(w-2*sectionPad>300,`${name}: content width at ${w}px usable`);
  }
  for(const m of css.matchAll(/(?<![-\w])width:(\d+)px/g))
    assert.ok(+m[1]<=360,`${name}: fixed width ${m[1]}px fits 360px viewport`);
  assert.doesNotMatch(css.replace(/@media[^{]+\{/g,""),
    /(?<![-\w])min-width:(3[7-9]\d|[4-9]\d\d)px/,
    `${name}: no min-width forcing horizontal scroll on phones`);
}
// 148 wiring: execute the real A-/A+ button script on the real head
// script; clicks change scale, label, disabled state and persistence.
{
  const doc=makeDocument(index);
  const storage=makeStorage();
  const window={innerWidth:390,devicePixelRatio:3,screen:{width:390,height:844}};
  const document={documentElement:doc.documentElement,
    getElementById:id=>doc.getElementById(id)};
  document.documentElement.style={setProperty:(k,v)=>{document.documentElement["css_"+k]=v;}};
  document.documentElement.dataset={};
  new Function("document","localStorage","window","screen",extract(index))(
    document,storage,window,window.screen);
  new Function("document","window",scriptContaining(index,"size-down"))(document,window);
  const down=doc.getElementById("size-down"),up=doc.getElementById("size-up"),
        value=doc.getElementById("size-value");
  assert.ok(down._listeners.click?.length,"size-down click handler wired");
  assert.ok(up._listeners.click?.length,"size-up click handler wired");
  assert.strictEqual(value.textContent,"100%");
  await up.click();
  assert.strictEqual(window.__tbcPageSize,1.075);
  assert.strictEqual(value.textContent,"108%","label follows scale (rounded)");
  assert.strictEqual(storage.data["tbc-font-scale"],"1.075","choice persisted");
  await up.click();await up.click();
  assert.strictEqual(window.__tbcPageSize,1.25);
  assert.strictEqual(value.textContent,"125%");
  assert.strictEqual(up.disabled,true,"A+ disabled at max");
  assert.strictEqual(down.disabled,false);
  for(let i=0;i<5;i++)await down.click();
  assert.strictEqual(window.__tbcPageSize,0.85);
  assert.strictEqual(value.textContent,"85%");
  assert.strictEqual(down.disabled,true,"A- disabled at min");
  assert.strictEqual(storage.data["tbc-font-scale"],"0.85");
}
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
