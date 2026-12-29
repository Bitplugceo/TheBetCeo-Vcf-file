// Shared test helpers (issue 140): ONE D1-like mock for every test file,
// a small fake DOM for executing page scripts, a Web Push stub with real
// VAPID/encryption checks, and production identifiers DERIVED from the
// page (issue 167) so no owner number / payment account / domain literal
// ever lives in a test. This file also runs its own assertions (mock
// semantics) whenever it is executed or imported.
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";

export const readPage=name=>readFileSync(new URL("../"+name,import.meta.url),"utf8");
// Structurally valid minimal JPEG (SOI/APP0/SOF0/SOS/entropy/EOI) —
// server image validation rejects magic-bytes-only fakes with 415.
export const validJpegBytes=(seed=0x11)=>new Uint8Array([
  0xff,0xd8,                                     // SOI
  0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01,0x01,0x00,0x00,0x01,0x00,0x01,0x00,0x00, // APP0 JFIF
  0xff,0xc0,0x00,0x0b,0x08,0x00,0x01,0x00,0x01,0x01,0x01,0x11,0x00, // SOF0 1x1
  0xff,0xda,0x00,0x08,0x01,0x01,0x00,0x00,0x3f,0x00, // SOS
  seed,0x22,0x33,                                // entropy data
  0xff,0xd9]);                                   // EOI
export const validPngBytes=()=>{
  const crcTable=Array.from({length:256},(_,n)=>{
    let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
  const crc32=b=>{let c=0xffffffff;
    for(const x of b)c=crcTable[(c^x)&255]^(c>>>8);return (c^0xffffffff)>>>0;};
  const chunk=(type,data)=>{
    const body=[...type].map(c=>c.charCodeAt(0)).concat(data);
    const crc=crc32(body);
    return [data.length>>>24&255,data.length>>>16&255,
      data.length>>>8&255,data.length&255,...body,
      crc>>>24&255,crc>>>16&255,crc>>>8&255,crc&255];
  };
  return new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]
    .concat(chunk("IHDR",[0,0,0,1,0,0,0,1,8,6,0,0,0]))
    .concat(chunk("IDAT",[0x78,0x9c,0x63,0x00,0x01,0x00,0x00,0x05,0x00,0x01]))
    .concat(chunk("IEND",[])));
};
export const validWebpBytes=()=>new Uint8Array([
  ..."RIFF"].map(c=>c.charCodeAt(0)).concat(
  [17,0,0,0],[..."WEBP"].map(c=>c.charCodeAt(0)),
  [..."VP8L"].map(c=>c.charCodeAt(0)),[5,0,0,0],[0x2f,0,0,0,0]));
export const sqlTime=d=>new Date(d).toISOString().slice(0,19).replace("T"," ");

// ---- Derived production identifiers (never hardcode them in tests) ----
export function ownerPhone(){ // most frequent wa.me number on the page
  const counts=new Map();
  for(const m of readPage("index.html").matchAll(/wa\.me\/(\d{13})/g))
    counts.set(m[1],(counts.get(m[1])||0)+1);
  const top=[...counts.entries()].sort((a,b)=>b[1]-a[1])[0];
  assert.ok(top,"owner wa.me number derivable from index.html");
  return "+"+top[0];
}
export const ownerLocal=()=>"0"+ownerPhone().slice(4);
export function paymentAccount(){ // visible account element on the page
  const html=readPage("index.html");
  const m=html.match(/id="opay-account"[^>]*>(\d{10})</)
    ||html.match(/clipboard\.writeText\("(\d{10})"\)/);
  assert.ok(m,"payment account derivable from index.html");
  return m[1];
}
export function siteDomain(){
  const m=readPage("index.html").match(/property="og:url" content="https:\/\/([^/"]+)\//);
  assert.ok(m,"site domain derivable from index.html og:url");
  return m[1];
}
// Round-2 issue 145: the security-alert recipient, derived from the one
// OWNER_EMAIL definition in security.js (never a literal in a test), so
// the exact recipient list can be asserted. Exactly one definition and
// exactly one email-shaped literal may exist in that file: a second
// address appearing anywhere (e.g. a hardcoded wrong recipient at the
// send site) fails here instead of silently receiving the unlock link.
export function ownerEmail(){
  const src=readPage("functions/api/security.js");
  const defs=[...src.matchAll(/OWNER_EMAIL\s*=\s*"([^"]+)"/g)];
  assert.strictEqual(defs.length,1,"exactly one OWNER_EMAIL definition");
  const emails=[...src.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)]
    .map(m=>m[0]);
  assert.deepStrictEqual([...new Set(emails)].sort(),
    [defs[0][1],"onboarding@resend.dev"].sort(),
    "security.js carries only the owner + Resend sender addresses");
  return defs[0][1];
}

// ---- D1-like mock DB ----
// D1 semantics that matter: bind() returns a NEW statement (the original
// is unchanged), batch() is transactional (all or nothing), run/all/first
// return uniform meta, BLOBs come back as ArrayBuffer.
// The free file can only be taken from the drop until 12 hours later. A test
// that takes one opens the hours around now (a drop every day, one hour ago);
// otherwise it would pass only on Monday and Thursday evenings.
export function openHours(db){
  const S={dropDays:"0,1,2,3,4,5,6",dropHourLagos:new Date(Date.now()).getUTCHours()}; // Lagos is one hour ahead
  for(const [k,v] of Object.entries(S))db.prepare("INSERT INTO site_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k,JSON.stringify(v));
  return S;
}
export function mockDB(){
  const db=new DatabaseSync(":memory:");
  // Tests simulate Diana having unlocked downloads; live default is LOCKED.
  db.prepare("CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
  db.prepare("INSERT INTO site_settings (key,value) VALUES ('downloadsOpen','true')").run();
  db.prepare("INSERT INTO site_settings (key,value) VALUES ('launchAt','\"2020-01-01T00:00:00.000Z\"')").run(); // tests: launch already passed unless a test sets it future
  const conv=v=>v instanceof Uint8Array?Buffer.from(v.buffer,v.byteOffset,v.byteLength)
    :v instanceof ArrayBuffer?Buffer.from(v):v;
  const outRow=row=>{
    if(!row)return null;
    const o={};
    for(const [k,v] of Object.entries(row))
      o[k]=ArrayBuffer.isView(v)?v.buffer.slice(v.byteOffset,v.byteOffset+v.byteLength):v;
    return o;
  };
  const isReader=sql=>/^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql)||/\bRETURNING\b/i.test(sql);
  function statement(sql,args){
    const meta=(changes,lastId)=>({changes:Number(changes||0),
      last_row_id:Number(lastId||0),duration:0,rows_read:0,rows_written:Number(changes||0)});
    const execRun=()=>{
      const st=db.prepare(sql);
      if(isReader(sql)){
        const results=st.all(...args.map(conv)).map(outRow);
        // A write that gives rows back (RETURNING) also counts its changes, as on the live database.
        const wrote=/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)?results.length:0;
        return {success:true,results,meta:meta(wrote,0)};
      }
      const r=st.run(...args.map(conv));
      return {success:true,results:[],meta:meta(r.changes,r.lastInsertRowid)};
    };
    const st={
      bind(...a){return statement(sql,Object.freeze([...a]));}, // immutable
      async run(){return execRun();},
      async all(){
        const results=db.prepare(sql).all(...args.map(conv)).map(outRow);
        return {success:true,results,meta:meta(0,0)};
      },
      async first(col){
        const row=outRow(db.prepare(sql).get(...args.map(conv))||null);
        if(col===undefined)return row;
        return row?row[col]??null:null;
      },
      _execRun:execRun,
    };
    return st;
  }
  return {
    prepare:sql=>statement(sql,Object.freeze([])),
    async batch(stmts){
      db.exec("BEGIN IMMEDIATE");
      try{
        const out=stmts.map(s=>s._execRun());
        db.exec("COMMIT");
        return out;
      }catch(e){try{db.exec("ROLLBACK");}catch(_){}throw e;}
    },
    async exec(sql){db.exec(sql);return {count:1,duration:0};},
    _db:db,
  };
}

// The same database, but slow: every command waits a little before and after.
// Two requests at once then really mix, as with the live database.
export function slowDB(low=1,high=6){
  const fast=mockDB(),wait=()=>new Promise(r=>setTimeout(r,low+Math.random()*(high-low)));
  const slow=f=>async(...a)=>{await wait();try{return await f(...a);}finally{await wait();}};
  const wrap=st=>({bind:(...a)=>wrap(st.bind(...a)),run:slow(()=>st.run()),all:slow(()=>st.all()),
    first:slow(c=>st.first(c)),_execRun:st._execRun});
  return {prepare:sql=>wrap(fast.prepare(sql)),batch:slow(l=>fast.batch(l)),exec:slow(q=>fast.exec(q)),_db:fast._db};
}

// ---- Fake DOM (just enough to execute the real page scripts) ----
export function makeElement(id=""){
  const classes=new Set(),listeners={};
  const el={
    id,value:"",textContent:"",hidden:false,disabled:false,checked:false,
    dataset:{},style:{setProperty(k,v){this[k]=v;}},children:[],files:[],
    className:"",removed:false,offsetHeight:0,offsetWidth:0,
    parent:null,src:"",href:"",download:"",open:false,
    classList:{
      add:c=>classes.add(c),remove:c=>classes.delete(c),
      contains:c=>classes.has(c),
      toggle:(c,force)=>{const on=force===undefined?!classes.has(c):!!force;
        if(on)classes.add(c);else classes.delete(c);return on;},
    },
    addEventListener:(ev,fn)=>{(listeners[ev]??=[]).push(fn);},
    // Round-2 issue 143: really remove, like a browser — a no-op here
    // would keep firing handlers the page meant to detach.
    removeEventListener:(ev,fn)=>{
      if(listeners[ev])listeners[ev]=listeners[ev].filter(f=>f!==fn);
    },
    setAttribute:(k,v)=>{el["attr_"+k]=String(v);},
    getAttribute:k=>el["attr_"+k]??null,
    appendChild(child){
      if(child.parent)child.parent.children=
        child.parent.children.filter(c=>c!==child);
      child.parent=el;el.children.push(child);return child;
    },
    insertBefore(child,ref){
      if(child.parent)child.parent.children=
        child.parent.children.filter(c=>c!==child);
      child.parent=el;
      const i=ref?el.children.indexOf(ref):-1;
      if(i<0)el.children.push(child);else el.children.splice(i,0,child);
      return child;
    },
    get parentNode(){return el.parent;},
    get nextSibling(){
      if(!el.parent)return null;
      const i=el.parent.children.indexOf(el);
      return el.parent.children[i+1]||null;
    },
    remove(){
      el.removed=true;
      if(el.parent)el.parent.children=el.parent.children.filter(c=>c!==el);
    },
    focus(){el.focused=true;},
    select(){el.selected=true;},
    scrollIntoView(){el.scrolled=true;},
    _classes:classes,
    querySelector:()=>null,
    querySelectorAll:()=>[],
    getContext:()=>({drawImage(){}}),
    toBlob:cb=>cb(new Blob(["x"],{type:"image/jpeg"})),
    click(){return el.dispatch("click");},
    async dispatch(ev,event={}){
      if(ev==="click"&&typeof el.onclick==="function")await el.onclick(event);
      for(const fn of listeners[ev]||[])await fn.call(el,event);
      if(ev==="change"&&typeof el.onchange==="function")await el.onchange(event);
    },
    _listeners:listeners,
  };
  let html="";
  Object.defineProperty(el,"innerHTML",{
    get:()=>html,
    set:v=>{html=String(v);if(el._onInnerHTML)el._onInnerHTML(html);},
  });
  return el;
}
// Round-2 issue 143: STRICT fake DOM. getElementById/querySelector
// return null for ids/selectors that are not in the real markup (or
// registered later through innerHTML), exactly like a browser — a
// misspelled id in page code throws here instead of being silently
// auto-vivified. Unknown lookups are recorded on doc._unknownIds /
// doc._unknownSelectors so a test can assert the list is empty.
// Deliberate stubs a test needs can be allowlisted via
// makeDocument(html,{stubIds:["x"],stubSelectors:["meta[name=y]"]}).
export function makeDocument(html="",opts={}){
  const byId=new Map(),dataEls=[],unknownIds=[],unknownSelectors=[];
  const stubIds=new Set(opts.stubIds||[]);
  const stubSelectors=new Set(opts.stubSelectors||[]);
  const camel=s=>s.replace(/-([a-z])/g,(_,c)=>c.toUpperCase());
  // Markup = the page without script/style bodies, so an id that only
  // appears inside a JS string is NOT a real element.
  const markup=String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,"")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g,"");
  const knownClasses=new Set(),knownTags=new Set();
  const applyAttrs=(el,tag,attrs)=>{
    el.tagName=tag.toUpperCase();
    knownTags.add(tag.toLowerCase());
    if(/\bhidden\b/.test(attrs))el.hidden=true;
    if(/\bchecked\b/.test(attrs))el.checked=true;
    const vm=attrs.match(/\bvalue="([^"]*)"/);
    if(vm)el.value=vm[1];
    const cm=attrs.match(/\bclass="([^"]*)"/);
    if(cm)for(const c of cm[1].split(/\s+/).filter(Boolean)){
      el._classes.add(c);knownClasses.add(c);
    }
    for(const dm of attrs.matchAll(/\bdata-([a-z-]+)="([^"]*)"/g))
      el.dataset[camel(dm[1])]=dm[2];
    const tm=attrs.match(/\btype="([^"]*)"/);
    if(tm)el.type=tm[1];
    return el;
  };
  function registerData(fragment){
    // Elements appearing in innerHTML become real: ids are findable,
    // data-* controls are clickable, classes/tags become known.
    for(const m of fragment.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/g)){
      const tag=m[1],attrs=m[2];
      knownTags.add(tag);
      const cm=attrs.match(/\bclass="([^"]*)"/);
      if(cm)for(const c of cm[1].split(/\s+/).filter(Boolean))
        knownClasses.add(c);
      const idm=attrs.match(/\bid="([^"]+)"/);
      const dm=attrs.match(/\bdata-([a-z-]+)="([^"]*)"/);
      if(!idm&&!dm)continue;
      let el=idm?byId.get(idm[1]):null;
      if(!el){
        el=makeElement(idm?idm[1]:"");
        el._onInnerHTML=registerData;
        if(idm)byId.set(idm[1],el);
      }
      applyAttrs(el,tag,attrs);
      const textM=fragment.slice(m.index).match(
        new RegExp("^<"+tag+"\\b[^>]*>([^<]*)</"+tag+">"));
      if(textM&&textM[1].trim())el.textContent=textM[1].trim();
      if(dm){
        el._dataAttr="data-"+dm[1];
        // Re-render replaces the stale control for the same data key,
        // like a browser replacing the node.
        const stale=dataEls.findIndex(e=>e!==el
          &&e._dataAttr===el._dataAttr
          &&e.dataset[camel(dm[1])]===dm[2]);
        if(stale>=0)dataEls.splice(stale,1);
        if(!dataEls.includes(el))dataEls.push(el);
      }
    }
    // select value = selected option, else first option
    for(const m of fragment.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/g)){
      const dm=m[1].match(/\bdata-([a-z-]+)="([^"]*)"/);
      const idm=m[1].match(/\bid="([^"]+)"/);
      const el=idm?byId.get(idm[1])
        :dm?dataEls.find(e=>e._dataAttr==="data-"+dm[1]
          &&e.dataset[camel(dm[1])]===dm[2]):null;
      if(!el)continue;
      const sel=m[2].match(/<option value="([^"]*)"[^>]*\bselected\b/)
        ||m[2].match(/<option value="([^"]*)"/);
      if(sel)el.value=sel[1];
    }
  }
  const selectorStubs=new Map();
  const doc={
    cookie:"",title:"",visibilityState:"visible",activeElement:null,
    documentElement:makeElement("html"),
    body:makeElement("body"),
    getElementById(id){
      if(byId.has(id))return byId.get(id);
      if(stubIds.has(id)){
        const el=makeElement(id);el._onInnerHTML=registerData;
        byId.set(id,el);return el;
      }
      if(!unknownIds.includes(id))unknownIds.push(id);
      return null; // browser behaviour: typo ids are dead, and throw on use
    },
    createElement:tag=>{
      const el=makeElement();el.tagName=String(tag).toUpperCase();
      el._onInnerHTML=registerData;return el;
    },
    querySelector(sel){
      sel=String(sel).trim();
      const m=sel.match(/^\[data-([a-z-]+)="([^"]*)"\]$/);
      if(m)return dataEls.find(e=>e._dataAttr==="data-"+m[1]
        &&e.dataset[camel(m[1])]===m[2])||null;
      if(stubSelectors.has(sel)){
        if(!selectorStubs.has(sel))selectorStubs.set(sel,makeElement());
        return selectorStubs.get(sel);
      }
      // Compound/descendant: the rightmost compound decides existence,
      // a leading #id must also be a real element.
      const idm=sel.match(/#([A-Za-z][\w-]*)/);
      if(idm){
        const el=byId.get(idm[1]);
        if(el&&sel.trim()===("#"+idm[1]))return el;
        if(el){
          if(!selectorStubs.has(sel))selectorStubs.set(sel,makeElement());
          return selectorStubs.get(sel);
        }
        if(!unknownSelectors.includes(sel))unknownSelectors.push(sel);
        return null;
      }
      const last=sel.split(/[\s>+~]+/).pop();
      const classm=last.match(/\.([A-Za-z][\w-]*)/);
      if(classm){
        if(!knownClasses.has(classm[1])){
          if(!unknownSelectors.includes(sel))unknownSelectors.push(sel);
          return null;
        }
        if(!selectorStubs.has(sel))selectorStubs.set(sel,makeElement());
        return selectorStubs.get(sel);
      }
      const tagm=last.match(/^([a-z][a-z0-9-]*)/i);
      if(tagm&&knownTags.has(tagm[1].toLowerCase())){
        if(!selectorStubs.has(sel))selectorStubs.set(sel,makeElement());
        return selectorStubs.get(sel);
      }
      if(!unknownSelectors.includes(sel))unknownSelectors.push(sel);
      return null;
    },
    querySelectorAll(sel){
      sel=String(sel).trim();
      const m=sel.match(/^\[data-([a-z-]+)\]$/);
      if(m)return dataEls.filter(e=>e._dataAttr==="data-"+m[1]);
      const dm=sel.match(/\[data-([a-z-]+)\]$/);
      if(doc._queryAll)return doc._queryAll(sel);
      if(dm)return dataEls.filter(e=>e._dataAttr==="data-"+dm[1]);
      return [];
    },
    addEventListener:(ev,fn)=>{(doc._listeners[ev]??=[]).push(fn);},
    removeEventListener:(ev,fn)=>{
      if(doc._listeners[ev])
        doc._listeners[ev]=doc._listeners[ev].filter(f=>f!==fn);
    },
    _listeners:{},_byId:byId,_dataEls:dataEls,
    _unknownIds:unknownIds,_unknownSelectors:unknownSelectors,
  };
  doc.documentElement.classList=makeElement().classList;
  doc.body._onInnerHTML=registerData;
  // Pre-create elements for ids present in the real markup, honouring
  // hidden/checked/value/class/data-* where simple.
  for(const m of markup.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/g)){
    knownTags.add(m[1]);
    const cm=m[2].match(/\bclass="([^"]*)"/);
    if(cm)for(const c of cm[1].split(/\s+/).filter(Boolean))
      knownClasses.add(c);
    const idm=m[2].match(/\bid="([^"]+)"/);
    if(!idm)continue;
    if(byId.has(idm[1]))continue; // first in document order wins
    const el=makeElement(idm[1]);
    el._onInnerHTML=registerData;
    applyAttrs(el,m[1],m[2]);
    byId.set(idm[1],el);
    // Simple text content from the markup (button labels etc.).
    const textM=markup.slice(m.index).match(
      new RegExp("^<"+m[1]+"\\b[^>]*>([^<]*)</"+m[1]+">"));
    if(textM)el.textContent=textM[1].trim();
  }
  return doc;
}
export const flush=async(n=6)=>{for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));};
export function makeStorage(seed={}){
  const data={...seed};
  return {data,
    getItem:k=>k in data?data[k]:null,
    setItem:(k,v)=>{data[k]=String(v);},
    removeItem:k=>{delete data[k];}};
}
// Extract a <script> block containing a marker, to execute the real code.
export function scriptContaining(html,marker){
  const blocks=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
  const hit=blocks.find(b=>b.includes(marker));
  assert.ok(hit,"script containing "+marker+" exists");
  return hit;
}

// ---- CSS cascade (round-2 issues 141 + 144) ----
// Parse every <style> rule (including inside @media/@supports) and
// compute the WINNING declaration for an element by specificity,
// !important and source order — so a later higher-specificity rule
// that breaks tabs or shrinks an input is caught, not just the last
// exact-selector rule.
export function cssRules(html){
  const css=[...String(html).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)]
    .map(m=>m[1]).join("\n").replace(/\/\*[\s\S]*?\*\//g,"");
  const rules=[];let order=0;
  const parseBlock=(text,media)=>{
    let i=0;
    while(i<text.length){
      const open=text.indexOf("{",i);
      if(open<0)break;
      const prelude=text.slice(i,open).trim();
      let depth=1,j=open+1;
      while(j<text.length&&depth>0){
        if(text[j]==="{")depth++;
        else if(text[j]==="}")depth--;
        j++;
      }
      const body=text.slice(open+1,j-1);
      if(/^@(media|supports)\b/.test(prelude)){
        parseBlock(body,[...media,prelude.replace(/^@(media|supports)\s*/,"")]);
      }else if(prelude.startsWith("@")){
        // @keyframes/@font-face etc: not element style rules.
      }else if(prelude){
        const declarations={};
        for(const decl of body.split(";")){
          const ci=decl.indexOf(":");
          if(ci<0)continue;
          const prop=decl.slice(0,ci).trim().toLowerCase();
          let value=decl.slice(ci+1).trim();
          const important=/!important\s*$/.test(value);
          if(important)value=value.replace(/!important\s*$/,"").trim();
          if(prop)declarations[prop]={value,important};
        }
        rules.push({selectors:splitSelectorList(prelude),declarations,
          media,order:order++});
      }
      i=j;
    }
  };
  parseBlock(css,[]);
  return rules;
}
function splitSelectorList(s){
  const out=[];let depth=0,cur="";
  for(const ch of s){
    if(ch==="("||ch==="[")depth++;
    if(ch===")"||ch==="]")depth--;
    if(ch===","&&depth===0){out.push(cur.trim());cur="";}
    else cur+=ch;
  }
  if(cur.trim())out.push(cur.trim());
  return out.filter(Boolean);
}
export function specificity(sel){
  // [ids, classes/attrs/pseudo-classes, elements/pseudo-elements];
  // :not()/:is()/:has() contribute their most specific argument.
  let a=0,b=0,c=0,s=String(sel);
  s=s.replace(/:(not|is|has|matches)\(([^()]*)\)/g,(_,fn,inner)=>{
    const parts=splitSelectorList(inner).map(specificity)
      .sort((x,y)=>y[0]-x[0]||y[1]-x[1]||y[2]-x[2]);
    if(parts[0]){a+=parts[0][0];b+=parts[0][1];c+=parts[0][2];}
    return " ";
  });
  a+=(s.match(/#[\w-]+/g)||[]).length;
  b+=(s.match(/\.[\w-]+/g)||[]).length;
  b+=(s.match(/\[[^\]]+\]/g)||[]).length;
  b+=(s.match(/:(?!:)[a-z-]+(\([^)]*\))?/gi)||[]).length;
  c+=(s.match(/::[a-z-]+/gi)||[]).length;
  const noPseudo=s.replace(/#[\w-]+|\.[\w-]+|\[[^\]]+\]|::?[a-z-]+(\([^)]*\))?/gi," ");
  c+=(noPseudo.match(/(^|[\s>+~])([a-z][a-z0-9-]*)/gi)||[]).length;
  return [a,b,c];
}
function compoundMatches(compound,el){
  let s=compound.trim();
  if(!s||s==="*")return true;
  let ok=true;
  s=s.replace(/:not\(([^()]*)\)/g,(_,inner)=>{
    if(compoundMatches(inner,el))ok=false;
    return " ";
  });
  if(!ok)return false;
  const tag=s.match(/^([a-z][a-z0-9-]*|\*)/i);
  if(tag&&tag[1]!=="*"&&tag[1].toLowerCase()!==String(el.tag||"").toLowerCase())
    return false;
  for(const m of s.matchAll(/#([\w-]+)/g))
    if(el.id!==m[1])return false;
  for(const m of s.matchAll(/\.([\w-]+)/g))
    if(!(el.classes||[]).includes(m[1]))return false;
  for(const m of s.matchAll(/\[([\w-]+)(?:\s*([*^$~|]?=)\s*"?([^"\]]*)"?)?\]/g)){
    const actual=(el.attrs||{})[m[1]];
    if(actual===undefined)return false;
    if(m[2]==="="&&String(actual)!==m[3])return false;
    if(m[2]==="*="&&!String(actual).includes(m[3]))return false;
    if(m[2]==="^="&&!String(actual).startsWith(m[3]))return false;
    if(m[2]==="$="&&!String(actual).endsWith(m[3]))return false;
  }
  return true;
}
export function selectorMatches(sel,el,ancestors=[]){
  // Descendant/child combinators matched against the ancestor chain
  // (outermost first); sibling combinators approximated as descendant.
  const parts=String(sel).trim().split(/\s*[>+~]\s*|\s+/).filter(Boolean);
  if(!parts.length||!compoundMatches(parts[parts.length-1],el))return false;
  let ai=ancestors.length-1;
  for(let pi=parts.length-2;pi>=0;pi--){
    let found=false;
    while(ai>=0){
      if(compoundMatches(parts[pi],ancestors[ai])){found=true;ai--;break;}
      ai--;
    }
    if(!found)return false;
  }
  return true;
}
function mediaApplies(media,width){
  for(const q of media||[]){
    for(const m of q.matchAll(/\((min|max)-width:\s*([\d.]+)px\)/g)){
      if(width===undefined)continue;
      if(m[1]==="max"&&width>+m[2])return false;
      if(m[1]==="min"&&width<+m[2])return false;
    }
    // Non-width features (colour scheme, motion, supports) are treated
    // as applying: conservative, a rule that could apply must be safe.
  }
  return true;
}
// Winning declaration for prop on el, or null. Inline style beats
// non-important rules; !important rules beat inline non-important.
export function winningDeclaration(rules,el,prop,opts={}){
  let best=null;
  const consider=(cand)=>{
    if(!best){best=cand;return;}
    if(cand.important!==best.important){
      if(cand.important)best=cand;
      return;
    }
    if(cand.inline!==best.inline){
      if(cand.inline)best=cand;
      return;
    }
    for(let i=0;i<3;i++){
      if(cand.specificity[i]!==best.specificity[i]){
        if(cand.specificity[i]>best.specificity[i])best=cand;
        return;
      }
    }
    if(cand.order>=best.order)best=cand;
  };
  for(const rule of rules){
    const decl=rule.declarations[prop];
    if(!decl||!mediaApplies(rule.media,opts.width))continue;
    for(const sel of rule.selectors){
      if(!selectorMatches(sel,el,opts.ancestors||[]))continue;
      consider({value:decl.value,important:decl.important,inline:false,
        specificity:specificity(sel),order:rule.order,selector:sel});
    }
  }
  if(opts.inlineStyle){
    for(const decl of String(opts.inlineStyle).split(";")){
      const ci=decl.indexOf(":");
      if(ci<0||decl.slice(0,ci).trim().toLowerCase()!==prop)continue;
      let value=decl.slice(ci+1).trim();
      const important=/!important\s*$/.test(value);
      if(important)value=value.replace(/!important\s*$/,"").trim();
      consider({value,important,inline:true,specificity:[0,0,0],
        order:Number.MAX_SAFE_INTEGER,selector:"inline style"});
    }
  }
  return best;
}

// ---- Web Push stub: real VAPID keys, real aes128gcm decryption ----
const b64u=b=>Buffer.from(b).toString("base64url");
export async function makePush(){
  const vapid=await crypto.subtle.generateKey(
    {name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
  const vapidPub=new Uint8Array(await crypto.subtle.exportKey("raw",vapid.publicKey));
  const vapidJwk=await crypto.subtle.exportKey("jwk",vapid.privateKey);
  async function receiver(){
    const kp=await crypto.subtle.generateKey(
      {name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
    const pub=new Uint8Array(await crypto.subtle.exportKey("raw",kp.publicKey));
    const auth=crypto.getRandomValues(new Uint8Array(16));
    return {kp,pub,auth,p256dh:b64u(pub),authB64:b64u(auth)};
  }
  async function decrypt(rec,bytes){
    const salt=bytes.slice(0,16),senderPub=bytes.slice(21,86),cipher=bytes.slice(86);
    assert.strictEqual(bytes[20],65,"aes128gcm key length byte");
    const senderKey=await crypto.subtle.importKey(
      "raw",senderPub,{name:"ECDH",namedCurve:"P-256"},false,[]);
    const shared=new Uint8Array(await crypto.subtle.deriveBits(
      {name:"ECDH",public:senderKey},rec.kp.privateKey,256));
    const hkdf=async(s,ikm,info,len)=>{
      const k=await crypto.subtle.importKey("raw",ikm,"HKDF",false,["deriveBits"]);
      return new Uint8Array(await crypto.subtle.deriveBits(
        {name:"HKDF",hash:"SHA-256",salt:s,info},k,len*8));};
    const info=new Uint8Array([...new TextEncoder().encode("WebPush: info\0"),
      ...rec.pub,...senderPub]);
    const ikm=await hkdf(rec.auth,shared,info,32);
    const cek=await hkdf(salt,ikm,new TextEncoder().encode("Content-Encoding: aes128gcm\0"),16);
    const nonce=await hkdf(salt,ikm,new TextEncoder().encode("Content-Encoding: nonce\0"),12);
    const aes=await crypto.subtle.importKey("raw",cek,"AES-GCM",false,["decrypt"]);
    const plain=new Uint8Array(await crypto.subtle.decrypt(
      {name:"AES-GCM",iv:nonce},aes,cipher));
    assert.strictEqual(plain[plain.length-1],2,"push padding delimiter");
    return JSON.parse(new TextDecoder().decode(plain.slice(0,-1)));
  }
  // Assert a captured push request carries a valid VAPID JWT for its
  // endpoint origin, signed by the configured key (issue 160).
  // Round-2 issue 148: callers pass the EXACT expected TTL for the
  // event type; a wide range let an urgent 1h TTL become 24h.
  async function assertVapid(call,expectedTtl,expectedSub){
    const h=call.headers;
    assert.strictEqual(h["content-encoding"],"aes128gcm");
    assert.strictEqual(h["content-type"],"application/octet-stream");
    if(expectedTtl!==undefined)
      assert.strictEqual(String(h.ttl),String(expectedTtl),
        "push TTL header exact for this event type");
    else
      assert.ok(/^\d+$/.test(String(h.ttl))&&+h.ttl>=60&&+h.ttl<=86400,
        "push TTL header present and sane: "+h.ttl);
    assert.strictEqual(h.urgency,"high");
    const m=String(h.authorization||"").match(/^vapid t=([^,]+), k=(.+)$/);
    assert.ok(m,"authorization is vapid t=JWT, k=key: "+h.authorization);
    assert.strictEqual(m[2],b64u(vapidPub),"VAPID k is the configured public key");
    const [head,payload,sig]=m[1].split(".");
    const dec=s=>JSON.parse(Buffer.from(s,"base64url").toString());
    assert.deepStrictEqual(dec(head),{typ:"JWT",alg:"ES256"});
    const claims=dec(payload);
    assert.strictEqual(claims.aud,new URL(call.url).origin,"JWT aud = push origin");
    assert.ok(claims.exp>Math.floor(Date.now()/1000),"JWT exp in future");
    assert.ok(claims.exp<=Math.floor(Date.now()/1000)+13*3600,"JWT exp within 12h+skew");
    assert.strictEqual(claims.sub,expectedSub??("https://"+siteDomain()),
      "JWT sub is the configured subject, not just present");
    const ok=await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},
      vapid.publicKey,Buffer.from(sig,"base64url"),
      new TextEncoder().encode(head+"."+payload));
    assert.strictEqual(ok,true,"VAPID JWT signature verifies");
  }
  // Install a fetch stub; handler(url,opts,callIndex) -> Response.
  function stubFetch(handler){
    const calls=[],real=globalThis.fetch;
    globalThis.fetch=async(url,opts={})=>{
      const call={url:String(url),method:opts.method||"GET",
        headers:opts.headers||{},
        body:opts.body instanceof Uint8Array?opts.body
          :typeof opts.body==="string"?opts.body:null,rawBody:opts.body};
      calls.push(call);
      return handler?handler(call,calls.length-1):new Response("",{status:201});
    };
    return {calls,restore:()=>{globalThis.fetch=real;}};
  }
  async function seedSub(env,endpoint,rec,phone){
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS push_subscriptions
      (endpoint TEXT PRIMARY KEY,p256dh TEXT NOT NULL,auth TEXT NOT NULL,
       phone TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
    await env.DB.prepare(
      "INSERT INTO push_subscriptions (endpoint,p256dh,auth,phone) VALUES (?,?,?,?)")
      .bind(endpoint,rec.p256dh,rec.authB64,phone).run();
  }
  return {vapidPub,vapidJwk,receiver,decrypt,assertVapid,stubFetch,seedSub,
    envFields:{VAPID_PUBLIC_KEY:b64u(vapidPub),VAPID_PRIVATE_KEY:vapidJwk.d}};
}

// ---- Self-tests: mock semantics (140) + strict assert (141) ----
{
  assert.throws(()=>assert.strictEqual("3",3),"strictEqual rejects type coercion");
  assert.throws(()=>assert.deepStrictEqual({a:1},{a:"1"}));
  const DB=mockDB();
  await DB.prepare("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT UNIQUE, b BLOB)").run();
  // Immutable bind: rebinding one statement never changes another.
  const base=DB.prepare("INSERT INTO t (v) VALUES (?)");
  const s1=base.bind("a"),s2=base.bind("b"),s3=s1.bind("c");
  await DB.batch([s1,s2]);
  assert.deepStrictEqual(
    (await DB.prepare("SELECT v FROM t ORDER BY id").all()).results.map(r=>r.v),
    ["a","b"],"batch executes each statement's own bind values");
  const r3=await s3.run();
  assert.strictEqual(r3.meta.changes,1);
  assert.strictEqual(typeof r3.meta.last_row_id,"number");
  assert.ok(r3.meta.last_row_id>0,"last_row_id populated");
  // Transactional batch: second failure rolls the first back.
  await assert.rejects(DB.batch([
    DB.prepare("INSERT INTO t (v) VALUES (?)").bind("d"),
    DB.prepare("INSERT INTO t (v) VALUES (?)").bind("a"), // UNIQUE clash
  ]));
  assert.strictEqual(
    (await DB.prepare("SELECT COUNT(*) AS n FROM t WHERE v='d'").first()).n,0,
    "failed batch rolls back earlier statements");
  // Uniform meta + first(col) + blob as ArrayBuffer with exact bytes.
  const bytes=new Uint8Array([0xff,0xd8,1,2,3,250]);
  await DB.prepare("INSERT INTO t (v,b) VALUES (?,?)").bind("blob",bytes).run();
  const row=await DB.prepare("SELECT b FROM t WHERE v='blob'").first();
  assert.ok(row.b instanceof ArrayBuffer,"D1 blob returns ArrayBuffer");
  assert.deepStrictEqual([...new Uint8Array(row.b)],[...bytes],"blob bytes exact");
  assert.strictEqual(await DB.prepare("SELECT v FROM t WHERE v='blob'").first("v"),"blob");
  assert.strictEqual(await DB.prepare("SELECT v FROM t WHERE v='nope'").first(),null);
  const all=await DB.prepare("SELECT v FROM t").all();
  assert.strictEqual(all.success,true);
  assert.ok(all.meta&&typeof all.meta.changes==="number","all() carries meta");
  // Derived identifiers are well-formed (values themselves never printed).
  assert.match(ownerPhone(),/^\+234[789]\d{9}$/);
  assert.match(paymentAccount(),/^\d{10}$/);
  assert.ok(siteDomain().includes("."));
  assert.match(ownerEmail(),/^[^@\s]+@[^@\s]+\.[^@\s]+$/);
  // Round-2 issue 143: strict DOM — typo id/selector are null (and
  // throw on use, like a browser), real + innerHTML ids resolve,
  // removeEventListener really detaches.
  {
    const doc=makeDocument(
      '<div id="real" class="box"><button id="go" class="btn">Go</button></div>'
      +'<script>var x="<i id=\\"script-only\\"></i>";</script>');
    assert.ok(doc.getElementById("real"),"real markup id resolves");
    assert.strictEqual(doc.getElementById("real-TYPO"),null,
      "typo id is null, not auto-vivified");
    assert.strictEqual(doc.getElementById("script-only"),null,
      "id only inside a script string is not an element");
    assert.throws(()=>doc.getElementById("sponsored-price-TYPO").textContent="x",
      TypeError,"using a typo id throws like a browser");
    assert.deepStrictEqual(doc._unknownIds,
      ["real-TYPO","script-only","sponsored-price-TYPO"],
      "unknown lookups are recorded for assertion");
    assert.strictEqual(doc.querySelector(".no-such-class"),null);
    assert.strictEqual(doc.querySelector("#no-such-id"),null);
    assert.ok(doc.querySelector(".btn"),"real class selector resolves");
    assert.ok(doc.querySelector("#real .btn"),"descendant of real id resolves");
    doc.getElementById("real").innerHTML=
      '<input id="dyn" type="checkbox" checked>'
      +'<button data-approve="9" class="small ghost">OK</button>';
    assert.strictEqual(doc.getElementById("dyn").checked,true,
      "innerHTML-registered id resolves with checked state");
    const dynBtn=doc.querySelectorAll("[data-approve]")[0];
    assert.strictEqual(dynBtn.dataset.approve,"9");
    assert.strictEqual(dynBtn.classList.contains("ghost"),true,
      "innerHTML classes are parsed (drop-day ghost state depends on it)");
    let fired=0;const handler=()=>{fired++;};
    const go=doc.getElementById("go");
    go.addEventListener("click",handler);
    await go.click();assert.strictEqual(fired,1);
    go.removeEventListener("click",handler);
    await go.click();
    assert.strictEqual(fired,1,"removeEventListener detaches the handler");
  }
  // Round-2 issues 141/144: cascade resolver honours specificity,
  // !important, inline style and @media width — and detects the
  // exact mutations the audit used.
  {
    const page="<style>section[data-tab]{display:none}"
      +"section[data-tab].on{display:block}"
      +"input{font-size:17px}.tiny{font-size:12px}"
      +"@media (max-width:430px){.tiny{font-size:11px}}</style>";
    const rules=cssRules(page);
    const section={tag:"section",classes:[],attrs:{"data-tab":"members"}};
    const panel=[{tag:"body",classes:[],attrs:{}},
      {tag:"div",id:"panel",classes:[],attrs:{}}];
    assert.strictEqual(
      winningDeclaration(rules,section,"display",{ancestors:panel}).value,
      "none","inactive tab hidden by cascade");
    assert.strictEqual(winningDeclaration(rules,
      {...section,classes:["on"]},"display",{ancestors:panel}).value,
      "block","active tab shown by cascade");
    const mutated=cssRules(page.replace("</style>",
      "#panel section{display:block}</style>"));
    assert.strictEqual(
      winningDeclaration(mutated,section,"display",{ancestors:panel}).value,
      "block","higher-specificity override is detected, not invisible");
    const input={tag:"input",classes:["tiny"],attrs:{}};
    assert.strictEqual(
      winningDeclaration(rules,input,"font-size",{width:390}).value,"11px",
      "class-only small font on an input wins the cascade at phone width");
    assert.strictEqual(
      winningDeclaration(rules,input,"font-size",{width:800}).value,"12px");
    const important=cssRules("<style>input{font-size:17px!important}"
      +".tiny{font-size:12px}</style>");
    assert.strictEqual(
      winningDeclaration(important,input,"font-size",{}).value,"17px",
      "!important input rule beats the class rule");
    assert.strictEqual(winningDeclaration(rules,
      {tag:"input",classes:[],attrs:{}},"font-size",
      {inlineStyle:"font-size:13px"}).value,"13px",
      "inline style beats a plain tag rule");
  }
}
// A person with a login: creates the account with a PIN and gives the key the
// phone gets. Nothing else gives a key (owner 2026-12-27).
export const TEST_PIN="7391";
export async function logIn(env,phone,{name="Ada",city="Lagos",gender="female",pin=TEST_PIN,action="create",ip="10.77.0.1"}={}){
  const {onRequest}=await import("../functions/api/account.js");
  const r=await onRequest({env,request:new Request("https://x/api/account",{method:"POST",
    headers:{"content-type":"application/json","cf-connecting-ip":ip},body:JSON.stringify({action,phone,pin,name,city,gender})})});
  const j=await r.json();
  if(!j.deviceToken)throw new Error("no login for "+phone+": "+JSON.stringify(j));
  return j.deviceToken;
}
// "I have posted it" was tapped 11 minutes ago.
export function postedTask(env,phone){
  if(phone)env.DB._db.prepare("INSERT OR REPLACE INTO task_starts (phone,started_at) VALUES (?,datetime('now','-11 minutes'))").run(phone);
  else env.DB._db.prepare("UPDATE task_starts SET started_at=datetime('now','-11 minutes')").run();
}
if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].split("/").pop()))
  console.log("helpers.test.mjs OK");
