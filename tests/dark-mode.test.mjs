// Dark mode: text that is dark green, black or grey in light mode must get a
// light colour on the dark page (#0b1714) and dark cards (#12241f).
import assert from "node:assert/strict";
import {readPage} from "./helpers.test.mjs";
const css=readPage("index.html").match(/DARK-READABLE[\s\S]*?<\/style>/)[0].replace(/^[\s\S]*?\*\//,"");
const lum=hex=>{const v=[1,3,5].map(i=>{const x=parseInt(hex.slice(i,i+2),16)/255;return x<=.03928?x/12.92:((x+.055)/1.055)**2.4;});return .2126*v[0]+.7152*v[1]+.0722*v[2];};
const contrast=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((m,n)=>n-m);return (x+.05)/(y+.05);};
const rules=[...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(m=>({sel:m[1].split(",").map(s=>s.trim()),body:m[2]}));
const colorOf=sel=>{const r=rules.find(x=>x.sel.includes(sel));assert.ok(r,"dark rule missing for "+sel);
  const c=r.body.match(/(?:^|;)color:(#[0-9a-f]{6}|#fff)/);assert.ok(c,"no text colour for "+sel);return c[1]==="#fff"?"#ffffff":c[1];};
for(const sel of ["body.dark .stat b","body.dark .kicker","body.dark .proof b","body.dark .how li","body.dark .link","body.dark .legal a",
  "body.dark #sponsored .kicker","body.dark #review-stars button",'body.dark [style*="#c81e1e"]',"body.dark details.guide>summary"])
  for(const bg of ["#0b1714","#12241f"])assert.ok(contrast(colorOf(sel),bg)>=4.5,sel+" unreadable on "+bg);
// The Premium tools box had light text left on its light background.
assert.ok(rules.some(r=>r.sel.includes("body.dark #premium-tools")&&/background:#12241f!important/.test(r.body)),"Premium tools box is dark in dark mode");
console.log("dark mode tests pass");
