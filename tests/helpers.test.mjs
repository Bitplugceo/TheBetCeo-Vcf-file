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

// ---- D1-like mock DB ----
// D1 semantics that matter: bind() returns a NEW statement (the original
// is unchanged), batch() is transactional (all or nothing), run/all/first
// return uniform meta, BLOBs come back as ArrayBuffer.
export function mockDB(){
  const db=new DatabaseSync(":memory:");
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
        return {success:true,results,meta:meta(0,0)};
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
    removeEventListener:()=>{},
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
    scrollIntoView(){el.scrolled=true;},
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
// Document whose getElementById auto-vivifies, and which registers
// data-* buttons/inputs/selects appearing in innerHTML so page wiring
// (querySelectorAll("[data-approve]") etc.) can really be clicked.
export function makeDocument(html=""){
  const byId=new Map(),dataEls=[];
  const camel=s=>s.replace(/-([a-z])/g,(_,c)=>c.toUpperCase());
  function registerData(markup){
    for(const m of markup.matchAll(/<(button|input|select|a|video|img)\b([^>]*)>/g)){
      const attrs=m[2],dm=attrs.match(/\bdata-([a-z-]+)="([^"]*)"/);
      if(!dm)continue;
      const el=makeElement();
      el.tagName=m[1].toUpperCase();
      el.dataset[camel(dm[1])]=dm[2];
      el._dataAttr="data-"+dm[1];
      if(/\bchecked\b/.test(attrs))el.checked=true;
      const vm=attrs.match(/\bvalue="([^"]*)"/);
      if(vm)el.value=vm[1];
      dataEls.push(el);
    }
    // select value = selected option, else first option
    for(const m of markup.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/g)){
      const dm=m[1].match(/\bdata-([a-z-]+)="([^"]*)"/);
      if(!dm)continue;
      const el=dataEls.find(e=>e._dataAttr==="data-"+dm[1]&&e.dataset[camel(dm[1])]===dm[2]);
      if(!el)continue;
      const sel=m[2].match(/<option value="([^"]*)"[^>]*\bselected\b/)
        ||m[2].match(/<option value="([^"]*)"/);
      if(sel)el.value=sel[1];
    }
  }
  const doc={
    cookie:"",title:"",visibilityState:"visible",activeElement:null,
    documentElement:makeElement("html"),
    body:makeElement("body"),
    getElementById(id){
      if(!byId.has(id)){
        const el=makeElement(id);
        el._onInnerHTML=registerData;
        byId.set(id,el);
      }
      return byId.get(id);
    },
    createElement:tag=>{const el=makeElement();el.tagName=tag.toUpperCase();return el;},
    querySelector(sel){
      const m=sel.match(/^\[data-([a-z-]+)="([^"]*)"\]$/);
      if(m)return dataEls.find(e=>e._dataAttr==="data-"+m[1]
        &&e.dataset[camel(m[1])]===m[2])||null;
      if(sel.startsWith("#"))return doc.getElementById(sel.slice(1));
      return makeElement(); // meta/title stubs etc.
    },
    querySelectorAll(sel){
      const m=sel.match(/^\[data-([a-z-]+)\]$/);
      if(m)return dataEls.filter(e=>e._dataAttr==="data-"+m[1]);
      return doc._queryAll?doc._queryAll(sel):[];
    },
    addEventListener:(ev,fn)=>{(doc._listeners[ev]??=[]).push(fn);},
    _listeners:{},_byId:byId,_dataEls:dataEls,
  };
  doc.documentElement.classList=makeElement().classList;
  // Pre-create elements for ids present in the real markup, honouring
  // hidden attributes and initial values where simple.
  for(const m of html.matchAll(/<([a-z]+)\b[^>]*\bid="([^"]+)"([^>]*)>/g)){
    const el=doc.getElementById(m[2]);
    el.tagName=m[1].toUpperCase();
    if(/\bhidden\b/.test(m[0]))el.hidden=true;
    const vm=m[0].match(/\bvalue="([^"]*)"/);
    if(vm)el.value=vm[1];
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
  async function assertVapid(call){
    const h=call.headers;
    assert.strictEqual(h["content-encoding"],"aes128gcm");
    assert.strictEqual(h["content-type"],"application/octet-stream");
    assert.ok(/^\d+$/.test(String(h.ttl))&&+h.ttl>=3600&&+h.ttl<=86400,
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
    assert.ok(claims.sub,"JWT sub present");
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
}
if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].split("/").pop()))
  console.log("helpers.test.mjs OK");
