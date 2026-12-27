// Fluid responsive typography, compact (previous 75% feel fluidly): viewport
// width=device-width, initial-scale=1, NO CSS zoom. Root clamp 13.5-15px,
// --tbc-fluid ~.85, headings smaller, header compact/no overlap, buttons and
// padding smaller. A-/A+ is font scale only (85-125%), default 100%.
// Old tbc-page-size zoom values are ignored (new tbc-font-scale key).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {makeDocument,makeStorage,scriptContaining,cssRules,winningDeclaration} from "./helpers.test.mjs";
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
  if(name==="index")
    assert.match(html,/h1\{font-size:clamp\(1\.55rem,6\.4vw,2rem\)/);
  assert.match(html,/h2\{font-size:clamp\(1\.15rem,4\.8vw,1\.45rem\)/);
  assert.match(html,/width=device-width, ?initial-scale=1/);
  assert.ok(html.indexOf("tbc-font-scale")<html.indexOf("<style>"),"font scale before first paint");
}
// Round-2 issue 144: resolve the WINNING font-size for every real
// input/select/textarea through the full cascade (specificity,
// !important, source order, @media, inline style, class-only rules)
// at phone widths and font scales — a .tiny{font-size:12px} class on
// an input must fail here (iOS zooms on focus below 16px). Layout
// numbers are derived from the parsed CSS, not copied constants.
function parseControls(html){
  const markup=html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,"")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g,"");
  const voidTags=new Set(["input","br","img","hr","meta","link","source"]);
  const stack=[],controls=[];
  for(const m of markup.matchAll(/<(\/?)([a-z][a-z0-9-]*)\b([^>]*?)(\/?)>/g)){
    const [,closing,tag,attrText,selfClose]=m;
    if(closing){
      const i=stack.map(e=>e.tag).lastIndexOf(tag);
      if(i>=0)stack.length=i;
      continue;
    }
    const attrs={};
    for(const am of attrText.matchAll(/([\w-]+)(?:="([^"]*)")?/g))
      attrs[am[1]]=am[2]??"";
    const el={tag,id:attrs.id||undefined,
      classes:(attrs.class||"").split(/\s+/).filter(Boolean),attrs};
    if(["input","select","textarea"].includes(tag))
      controls.push({...el,ancestors:[...stack],inlineStyle:attrs.style||""});
    if(!voidTags.has(tag)&&!selfClose)stack.push(el);
  }
  return controls;
}
function evalCssLength(value,{width,rootPx=15,fontScale=1}){
  let expr=String(value).trim();
  expr=expr.replace(/var\(--tbc-font-scale(?:,[^)]*)?\)/g,String(fontScale));
  expr=expr.replace(/var\(--tbc-fluid(?:,[^)]*)?\)/g,"0.85");
  expr=expr.replace(/var\([^)]*\)/g,"1");
  // clamp()/min()/max() anywhere in the expression (e.g. inside a
  // calc() multiplication), evaluated innermost-first by substitution.
  for(let guard=0;guard<10;guard++){
    const fn=expr.match(/(clamp|min|max)\(/);
    if(!fn)break;
    const open=fn.index+fn[1].length;
    let depth=1,j=open+1;
    while(j<expr.length&&depth>0){
      if(expr[j]==="(")depth++;else if(expr[j]===")")depth--;j++;
    }
    const inner=expr.slice(open+1,j-1);
    const parts=[];let d2=0,cur="";
    for(const ch of inner){
      if(ch==="(")d2++;if(ch===")")d2--;
      if(ch===","&&d2===0){parts.push(cur);cur="";}else cur+=ch;
    }
    parts.push(cur);
    const vals=parts.map(p=>evalCssLength(p,{width,rootPx,fontScale}));
    const result=fn[1]==="clamp"
      ?Math.min(vals[2],Math.max(vals[0],vals[1]))
      :fn[1]==="min"?Math.min(...vals):Math.max(...vals);
    expr=expr.slice(0,fn.index)+result+expr.slice(j);
  }
  expr=expr.replace(/^calc\(/,"").replace(/\)$/,"");
  expr=expr
    .replace(/([\d.]+)vw/g,(_,n)=>String(+n*width/100))
    .replace(/([\d.]+)(?:rem|em)\b/g,(_,n)=>String(+n*rootPx))
    .replace(/([\d.]+)%/g,(_,n)=>String(+n*rootPx/100))
    .replace(/([\d.]+)px/g,"$1");
  assert.match(expr,/^[\d.+\-*/() ]+$/,
    "font-size expression evaluable: "+value+" -> "+expr);
  return Function('"use strict";return ('+expr+")")();
}
function rootFontPx(rules,width,fontScale=1){
  const win=winningDeclaration(rules,
    {tag:"html",classes:[],attrs:{}},"font-size",{width});
  assert.ok(win,"html font-size rule exists");
  return evalCssLength(win.value,{width,rootPx:16,fontScale});
}
function controlFontPx(html,control,width,fontScale=1){
  const rules=cssRules(html);
  const rootPx=rootFontPx(rules,width,fontScale);
  const win=winningDeclaration(rules,control,"font-size",
    {ancestors:control.ancestors,width,inlineStyle:control.inlineStyle});
  assert.ok(win,"font-size resolves for #"+control.id);
  return {px:evalCssLength(win.value,{width,rootPx,fontScale}),
    value:win.value,selector:win.selector};
}
for(const [name,html] of [["index",index],["profile",profile]]){
  const controls=parseControls(html);
  assert.ok(controls.length>=3,name+": real form controls found: "+controls.length);
  for(const control of controls){
    for(const width of [360,390,430]){
      for(const fontScale of [0.85,1,1.25]){
        const {px,value,selector}=controlFontPx(html,control,width,fontScale);
        assert.ok(px>=16,
          `${name} #${control.id} (${control.tag}) winning font-size `
          +`${value} via "${selector}" = ${px}px at ${width}px/scale `
          +`${fontScale} must be >=16px (iOS no-zoom)`);
      }
    }
  }
  // Layout derived from parsed CSS: root clamp + section padding.
  const rules=cssRules(html);
  const htmlWin=winningDeclaration(rules,
    {tag:"html",classes:[],attrs:{}},"font-size",{width:390});
  const clampNums=[...htmlWin.value.matchAll(/([\d.]+)px/g)].map(m=>+m[1]);
  assert.deepStrictEqual(clampNums,[13.5,15],
    name+": root clamp bounds parsed from CSS are 13.5px..15px");
  for(const width of [360,390,430]){
    const root=rootFontPx(rules,width);
    assert.ok(root>=13.5&&root<=15,
      `${name}: parsed root font at ${width}px = ${root}`);
  }
  if(name==="index"){
    const sectionWin=winningDeclaration(rules,
      {tag:"section",classes:[],attrs:{}},"padding",{width:390});
    assert.ok(sectionWin,"section padding rule exists");
    const padParts=sectionWin.value.trim().split(/\s+/);
    const sidePad=padParts.length>=2?padParts[1]:padParts[0];
    for(const width of [360,390,430]){
      const pad=evalCssLength(sidePad,
        {width,rootPx:rootFontPx(rules,width)});
      assert.ok(width-2*pad>300,
        `index: parsed section side padding ${pad}px at ${width}px `
        +"leaves usable content width");
      assert.ok(pad>=14&&pad<=24,
        `index: section side padding ${pad}px within clamp at ${width}px`);
    }
  }
  const css=[...html.matchAll(/<style>([\s\S]*?)<\/style>/g)]
    .map(m=>m[1]).join("\n");
  for(const m of css.matchAll(/(?<![-\w])width:(\d+)px/g))
    assert.ok(+m[1]<=360,`${name}: fixed width ${m[1]}px fits 360px viewport`);
  assert.doesNotMatch(css.replace(/@media[^{]+\{/g,""),
    /(?<![-\w])min-width:(3[7-9]\d|[4-9]\d\d)px/,
    `${name}: no min-width forcing horizontal scroll on phones`);
}
// Mutation self-check (the audit's exact proof): a class-only small
// font on a profile control is detected by the cascade resolver.
{
  const mutated=profile
    .replace("</style>",".tiny{font-size:12px}</style>")
    .replace('id="settings-gender"','id="settings-gender" class="tiny"');
  const control=parseControls(mutated).find(c=>c.id==="settings-gender");
  assert.ok(control&&control.classes.includes("tiny"));
  const {px,selector}=controlFontPx(mutated,control,390,1);
  assert.strictEqual(px,12,".tiny mutation resolves to 12px");
  assert.strictEqual(selector,".tiny",".tiny rule wins the cascade");
  assert.ok(px<16,"mutation would fail the >=16px assertion above");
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
