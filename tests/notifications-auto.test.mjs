// Round-2 issue 137: the real notification prompt/toggle code is
// EXECUTED in the strict fake DOM for standalone/browser,
// prompted/unprompted, granted/denied/default, Allow/Later — sheet
// visibility, storage writes and subscribe calls asserted exactly.
// Diana LOCKED order: NO notification toggle/button anywhere (main or
// profile), NO hide-number option anywhere; only the auto prompt (until
// they allow, owner 2026-12-27) + silent subscribe when already granted.
import assert from "node:assert/strict";
import vm from "node:vm";
import {readPage,makeDocument,makeStorage,flush} from "./helpers.test.mjs";
const index=readPage("index.html");
const profile=readPage("profile.html");
const adminPanel=readPage("admin-panel.html");

// ---- Diana order: no notification OFF option anywhere in the UI ----
for(const [name,html] of [["index",index],["profile",profile],
    ["admin-panel",adminPanel]]){
  assert.doesNotMatch(html,/turn OFF/i,name+": no turn-OFF wording");
  assert.doesNotMatch(html,/Notifications: OFF/,name+": no OFF state label");
  assert.doesNotMatch(html,/disableNotify/,name+": no disable-notify path");
  // The old off key may only be CLEARED, never read or set.
  for(const m of html.matchAll(/.{40}tbc-notifications-off.{10}/g))
    assert.match(m[0],/removeItem\("tbc-notifications-off"\)/,
      name+": old off key only cleared, context: "+m[0]);
}
for(const [name,html] of [["index",index],["profile",profile]])
  assert.doesNotMatch(html,/\/api\/subscribe"[^}]*method:"DELETE"/,
    name+": no subscription DELETE (OFF) call");
// ---- Diana LOCKED: no hide-number, no notify toggle ANYWHERE ----
for(const [name,html] of [["index",index],["profile",profile]]){
  assert.doesNotMatch(html,/premium-hide|profile-hide|Hide my number|Show my number again/,
    name+": no hide-number control or wording anywhere");
  assert.doesNotMatch(html,/id="notify-btn"|id="notify-toggle"|updateNotifyToggle/,
    name+": no notification toggle/button anywhere");
  assert.doesNotMatch(html,/Turn ON notifications|Turn notifications ON|Notifications: ON/,
    name+": no notification toggle wording");
}

// ---- Extract the real main-page notification code ----
function indexNotifySlice(html){
  const start=html.indexOf('const NOTIFY_ASKED_KEY=');
  const shareAt=html.indexOf("const shareSiteVisible=",start);
  const autoAt=html.indexOf('if("serviceWorker" in navigator){ navigator.serviceWorker.register',start);
  const autoEnd=html.indexOf("let reminderChecked",autoAt);
  assert.ok(start>0&&shareAt>start&&autoAt>shareAt&&autoEnd>autoAt,
    "notification code slices found in index");
  return html.slice(start,shareAt)+"\n"+html.slice(autoAt,autoEnd);
}
const vapidKeyB64=index.match(/atob\("([A-Za-z0-9_-]+)"/)[1];
const vapidKeyBytes=Uint8Array.from(
  atob(vapidKeyB64.replace(/-/g,"+").replace(/_/g,"/")),
  c=>c.charCodeAt(0));

function runIndexNotify({standalone=true,permission="default",
    requestResult=null,seed={},subscribed=false,busyId=null,
    slice=null,phone="+2348031234567",visit={},login=false,preview=false}={}){
  const doc=makeDocument(index);
  if(busyId)doc.getElementById(busyId).classList.add("show");
  const storage=makeStorage(seed);
  const storeData={...seed};
  const store={get:k=>storeData[k]??null,set:(k,v)=>{storeData[k]=String(v);}};
  const calls={fetch:[],subscribe:0,unsubscribe:0,requestPermission:0,
    showNotification:[],timers:[]};
  let currentSub=subscribed?{
    endpoint:"https://push.example/existing",
    options:{applicationServerKey:vapidKeyBytes.buffer},
    toJSON:()=>({endpoint:"https://push.example/existing",keys:{}}),
    unsubscribe:async()=>{calls.unsubscribe++;currentSub=null;},
  }:null;
  const reg={
    pushManager:{
      getSubscription:async()=>currentSub,
      subscribe:async(opts)=>{
        calls.subscribe++;
        assert.strictEqual(opts.userVisibleOnly,true);
        currentSub={endpoint:"https://push.example/new",
          options:{applicationServerKey:opts.applicationServerKey.buffer},
          toJSON:()=>({endpoint:"https://push.example/new",keys:{}}),
          unsubscribe:async()=>{calls.unsubscribe++;currentSub=null;}};
        return currentSub;
      },
    },
    showNotification:async(title,opts)=>{
      calls.showNotification.push({title,opts});},
  };
  const Notification={
    permission,
    requestPermission:async()=>{
      calls.requestPermission++;
      Notification.permission=requestResult??permission;
      return Notification.permission;
    },
  };
  const window={PushManager:function(){},Notification,
    __tbcPreviewUnverified:preview,__tbcDropShort:()=>"Mon, Wed & Fri 8pm"};
  const navigator={serviceWorker:{
    register:async()=>reg,ready:Promise.resolve(reg)}};
  const code=slice??indexNotifySlice(index);
  const api=new Function("$","store","installStandalone","window",
    "navigator","Notification","localStorage","swReady","myPhone",
    "proofFields","checkNewContacts","fetch","setTimeout","clearTimeout",
    "document","sessionStorage",
    code+"\nreturn {maybeAutoNotifyPrompt,enableNotify};")(
    id=>doc.getElementById(id),store,()=>standalone,window,navigator,
    Notification,storage,async()=>reg,()=>phone,
    ()=>({proofCode:"TBC-PROOF"}),()=>{},
    async(url,opts={})=>{
      calls.fetch.push({url,method:opts.method||"GET",body:opts.body});
      return new Response(JSON.stringify({ok:true}),
        {status:200,headers:{"content-type":"application/json"}});
    },
    (fn,ms)=>{const t=setTimeout(fn,ms);if(t.unref)t.unref();
      calls.timers.push({fn,ms});return t;},
    clearTimeout,Object.assign(doc,{documentElement:{classList:{contains:c=>login&&c==="need-login"}}}),
    {getItem:k=>visit[k]??null,setItem:(k,v)=>{visit[k]=v;}});
  return {doc,storage,storeData,calls,api,Notification,
    sheet:()=>doc.getElementById("notify-prompt")};
}

// Prompt sheet + buttons exist with exact labels.
{
  const doc=makeDocument(index);
  assert.ok(doc.getElementById("notify-prompt"),"prompt sheet exists");
  assert.match(index,/id="notify-prompt-allow"[^>]*>/);
  assert.ok(doc.getElementById("notify-prompt-later"),"Later button exists");
  assert.strictEqual(doc.getElementById("notify-btn"),null,
    "no notification toggle button on main");
}
// 1. Standalone, default permission: the prompt shows.
{
  const r=runIndexNotify({});
  await flush();
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "prompt waits for its timer, not instant");
  r.api.maybeAutoNotifyPrompt(0);
  assert.strictEqual(r.sheet().classList.contains("show"),true,
    "standalone first open shows the prompt");
  assert.strictEqual(r.calls.fetch.length,0,"no subscribe before Allow");
}
// 2. In the browser too: right after they join, then once a day.
{
  const go=o=>{const r=runIndexNotify({standalone:false,...o});r.api.maybeAutoNotifyPrompt(0);return r;};
  const shown=r=>r.sheet().classList.contains("show");
  const first=go({});assert.strictEqual(shown(first),true,"new people are asked in the browser");
  assert.strictEqual(shown(go({seed:first.storeData})),false,"not twice on one day");
  assert.strictEqual(shown(go({seed:{"tbc-notify-asked":String(Date.now()-21*3600e3)}})),true,"again the next day");
  assert.strictEqual(shown(go({seed:{"tbc-notify-asked":String(Date.now()+9e9)}})),true,"a wrong phone clock does not stop it for long");
  const wait=go({busyId:"install-sheet"});assert.strictEqual(shown(wait),false,"the install sheet comes first");
  assert.ok(wait.calls.timers.some(t=>t.ms===3000),"and this one after it");
}
// 3. Nobody who is not logged in, and not in the owner's preview.
for(const o of [{phone:""},{login:true},{preview:true}]){
  const r=runIndexNotify(o);r.api.maybeAutoNotifyPrompt(0);
  assert.strictEqual(r.sheet().classList.contains("show"),false,JSON.stringify(o));
}
{ // An answer from before ("Maybe later", once only) no longer stops it.
  const r=runIndexNotify({seed:{"tbc-notify-prompted-once":"1","bitplug-notify":"default"}});
  r.api.maybeAutoNotifyPrompt(0);assert.strictEqual(r.sheet().classList.contains("show"),true);
}
{ // Refused in the phone's own box: only the phone settings can change it.
  const r=runIndexNotify({permission:"denied"});
  r.api.maybeAutoNotifyPrompt(0);assert.strictEqual(r.sheet().classList.contains("show"),false);
}
// 5. Granted: no prompt, silent auto-subscribe on open, ON status.
{
  const r=runIndexNotify({permission:"granted"});
  await flush();
  r.api.maybeAutoNotifyPrompt(0);
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "granted users are never prompted");
  assert.strictEqual(r.calls.subscribe,1,"auto-subscribed silently");
  assert.deepStrictEqual(r.calls.fetch.map(c=>[c.method,c.url]),
    [["POST","/api/subscribe"]],"exactly one subscribe POST");
  const body=JSON.parse(r.calls.fetch[0].body);
  assert.strictEqual(body.endpoint,"https://push.example/new");
  assert.strictEqual(body.phone,"+2348031234567");
  assert.strictEqual(r.calls.requestPermission,0,
    "auto-subscribe never re-asks permission");
}
// 6. Busy sheet (setup wizard): prompt waits and retries.
{
  const r=runIndexNotify({busyId:"setup-wizard"});
  r.api.maybeAutoNotifyPrompt(0);await flush();
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "prompt never stacks on the setup wizard");
  assert.ok(r.calls.timers.some(t=>t.ms===3000),
    "busy prompt schedules a 3s retry");
}
// 7. Later: hides, and comes back the next time the app is opened.
{
  const visit={},r=runIndexNotify({visit});
  r.api.maybeAutoNotifyPrompt(0);
  await r.doc.getElementById("notify-prompt-later").click();await flush();
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "Later hides the prompt");
  assert.strictEqual(r.calls.fetch.length,0,"Later subscribes nothing");
  r.api.maybeAutoNotifyPrompt(0);
  assert.strictEqual(r.sheet().classList.contains("show"),false,"not again on the same visit");
  const same=runIndexNotify({visit,seed:r.storeData});same.api.maybeAutoNotifyPrompt(0);
  assert.strictEqual(same.sheet().classList.contains("show"),false,"not again on the next page of the same visit");
  const next=runIndexNotify({seed:r.storeData});next.api.maybeAutoNotifyPrompt(0);
  assert.strictEqual(next.sheet().classList.contains("show"),true,"the app asks again when it is opened again");
}
// 8. Allow -> granted: subscribes, hides, confirmation.
{
  const r=runIndexNotify({requestResult:"granted"});
  r.api.maybeAutoNotifyPrompt(0);
  await r.doc.getElementById("notify-prompt-allow").click();await flush();
  assert.strictEqual(r.calls.requestPermission,1,
    "Allow tap is the browser permission gesture");
  assert.strictEqual(r.calls.subscribe,1);
  assert.deepStrictEqual(r.calls.fetch.map(c=>[c.method,c.url]),
    [["POST","/api/subscribe"]]);
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "prompt hides after Allow succeeds");
  assert.strictEqual(r.storeData["bitplug-notify"],"granted");
  assert.strictEqual(r.calls.showNotification.length,1,
    "confirmation notification shown");
}
// 9. Allow -> denied: prompt becomes Close, second tap only closes.
{
  const r=runIndexNotify({requestResult:"denied"});
  r.api.maybeAutoNotifyPrompt(0);
  const allow=r.doc.getElementById("notify-prompt-allow");
  await allow.click();await flush();
  assert.strictEqual(r.calls.subscribe,0,"denied subscribes nothing");
  assert.strictEqual(r.calls.fetch.length,0);
  assert.match(r.doc.getElementById("notify-prompt-note").textContent,/Settings → Notifications/,"told where the phone keeps it");
  assert.strictEqual(allow.textContent,"Close");
  assert.strictEqual(r.sheet().classList.contains("show"),true,
    "denied explanation stays visible until Close");
  await allow.click();await flush();
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "Close hides the prompt");
  assert.strictEqual(r.calls.requestPermission,1,
    "Close does not re-ask permission");
}
{
  const r=runIndexNotify({standalone:false,requestResult:"denied"});r.api.maybeAutoNotifyPrompt(0);
  await r.doc.getElementById("notify-prompt-allow").click();await flush();
  assert.match(r.doc.getElementById("notify-prompt-note").textContent,/left of the address/,"the browser has its own place");
}
// 10. Old OFF key from before Diana's rule is cleared and ignored:
// granted users auto-subscribe again.
{
  const r=runIndexNotify({permission:"granted",
    seed:{"tbc-notifications-off":"1"}});
  await flush();
  assert.strictEqual(r.storage.data["tbc-notifications-off"],undefined,
    "old off key cleared on open");
  assert.strictEqual(r.calls.subscribe,1,
    "old OFF no longer blocks auto-subscribe");
}
// 11. Mutation self-checks (the audit's proofs): show->remove must
// be caught by scenario 1, and a syntax error must not parse.
{
  const mutated=indexNotifySlice(index)
    .replace('sheet.classList.add("show")','sheet.classList.remove("show")');
  assert.notStrictEqual(mutated,indexNotifySlice(index),
    "mutation applied to the slice");
  const r=runIndexNotify({slice:mutated});
  r.api.maybeAutoNotifyPrompt(0);await flush();
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "mutated prompt can never show — scenario 1 would fail");
  assert.throws(()=>new vm.Script(
    indexNotifySlice(index).replace(
      'const NOTIFY_ASKED_KEY=','const NOTIFY_ASKED_KEY==')),
    SyntaxError,"syntax error in notify code fails parsing");
  new vm.Script(indexNotifySlice(index)); // real slice parses
}

// ---- Profile: NO toggle button; silent subscribe only ----
function profileNotifySlice(html){
  const start=html.indexOf('async function subscribePushProfile');
  const end=html.indexOf("function loadError",start);
  assert.ok(start>0&&end>start,"profile notify slice found");
  return html.slice(start,end);
}
function runProfileNotify({permission="default",subscribed=false,seed={}}={}){
  const doc=makeDocument(profile);
  const storage=makeStorage(seed);
  const calls={fetch:[],subscribe:0,unsubscribe:0,requestPermission:0};
  let currentSub=subscribed?{
    endpoint:"https://push.example/existing",
    options:{applicationServerKey:vapidKeyBytes.buffer},
    toJSON:()=>({endpoint:"https://push.example/existing",keys:{}}),
    unsubscribe:async()=>{calls.unsubscribe++;currentSub=null;},
  }:null;
  const reg={pushManager:{
      getSubscription:async()=>currentSub,
      subscribe:async(opts)=>{
        calls.subscribe++;
        currentSub={endpoint:"https://push.example/new",
          options:{applicationServerKey:opts.applicationServerKey.buffer},
          toJSON:()=>({endpoint:"https://push.example/new",keys:{}}),
          unsubscribe:async()=>{calls.unsubscribe++;currentSub=null;}};
        return currentSub;
      }},
    showNotification:async()=>{}};
  const Notification={permission,
    requestPermission:async()=>{calls.requestPermission++;return permission;}};
  const window={PushManager:function(){},Notification};
  const navigator={serviceWorker:{
    register:async()=>reg,getRegistration:async()=>reg,
    ready:Promise.resolve(reg)}};
  new Function("$","window","navigator","Notification","localStorage",
    "fetch","me","stored","document",
    profileNotifySlice(profile))(
    id=>doc.getElementById(id),window,navigator,Notification,storage,
    async(url,opts={})=>{
      calls.fetch.push({url,method:opts.method||"GET",body:opts.body});
      return new Response(JSON.stringify({ok:true}),
        {status:200,headers:{"content-type":"application/json"}});
    },
    "+2348031234567",k=>storage.getItem(k)||"",doc);
  return {doc,storage,calls};
}
{
  const doc=makeDocument(profile);
  assert.strictEqual(doc.getElementById("notify-toggle"),null,
    "no notification toggle button on profile");
  assert.strictEqual(doc.getElementById("profile-hide"),null,
    "no hide-number button on profile");
}
{
  // Granted: silent subscribe/refresh on profile open, no prompt/button.
  const r=runProfileNotify({permission:"granted"});
  await flush();
  assert.strictEqual(r.calls.subscribe,1,"profile silently subscribes when granted");
  assert.strictEqual(r.calls.requestPermission,0,"profile never asks permission");
  assert.deepStrictEqual(r.calls.fetch.map(c=>[c.method,c.url]),
    [["POST","/api/subscribe"]]);
}
{
  // Not granted: profile does nothing (auto prompt lives on main, once).
  const r=runProfileNotify({permission:"default"});
  await flush();
  assert.strictEqual(r.calls.subscribe,0);
  assert.strictEqual(r.calls.fetch.length,0);
  assert.strictEqual(r.calls.requestPermission,0);
}
console.log("notifications-auto.test.mjs OK");
