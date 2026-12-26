// Round-2 issue 137: the real notification prompt/toggle code is
// EXECUTED in the strict fake DOM for standalone/browser,
// prompted/unprompted, granted/denied/default, Allow/Later and both
// ON buttons — sheet visibility, storage writes and subscribe calls
// asserted exactly. Diana orders: NO notification OFF option anywhere
// in the UI (buttons only turn ON / show ON / re-subscribe), and
// Hide my number removed from MAIN while profile keeps it.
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
// ---- Diana order: Hide my number off MAIN, kept on profile ----
assert.doesNotMatch(index,/premium-hide|Hide my number|Show my number again/,
  "main page has no hide-number control or wording");
assert.match(profile,/Hide my number/,
  "profile keeps the Hide my number control");
assert.match(profile,/<button[^>]*id="[^"]*hide[^"]*"[^>]*>[^<]*Hide my number/,
  "profile hide control is a real button");

// ---- Extract the real main-page notification code ----
function indexNotifySlice(html){
  const start=html.indexOf('const NOTIFY_PROMPTED_KEY=');
  const shareAt=html.indexOf("async function shareSiteVisible",start);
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
    slice=null}={}){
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
    __tbcDropShort:()=>"Mon, Wed & Fri 8pm"};
  const navigator={serviceWorker:{
    register:async()=>reg,ready:Promise.resolve(reg)}};
  const code=slice??indexNotifySlice(index);
  const api=new Function("$","store","installStandalone","window",
    "navigator","Notification","localStorage","swReady","myPhone",
    "proofFields","checkNewContacts","fetch","setTimeout","clearTimeout",
    "document",
    code+"\nreturn {maybeAutoNotifyPrompt,enableNotify,updateNotifyToggle};")(
    id=>doc.getElementById(id),store,()=>standalone,window,navigator,
    Notification,storage,async()=>reg,()=>"+2348031234567",
    ()=>({proofCode:"TBC-PROOF"}),()=>{},
    async(url,opts={})=>{
      calls.fetch.push({url,method:opts.method||"GET",body:opts.body});
      return new Response(JSON.stringify({ok:true}),
        {status:200,headers:{"content-type":"application/json"}});
    },
    (fn,ms)=>{const t=setTimeout(fn,ms);if(t.unref)t.unref();
      calls.timers.push({fn,ms});return t;},
    clearTimeout,doc);
  return {doc,storage,storeData,calls,api,Notification,
    sheet:()=>doc.getElementById("notify-prompt"),
    btn:()=>doc.getElementById("notify-btn")};
}

// Prompt sheet + buttons exist with exact labels.
{
  const doc=makeDocument(index);
  assert.ok(doc.getElementById("notify-prompt"),"prompt sheet exists");
  assert.match(index,/id="notify-prompt-allow"[^>]*>/);
  assert.ok(doc.getElementById("notify-prompt-later"),"Later button exists");
  assert.strictEqual(doc.getElementById("notify-btn").textContent.trim(),
    "🔔 Turn ON notifications","main button starts as turn-ON only");
}
// 1. Standalone, unprompted, default permission: prompt shows once.
{
  const r=runIndexNotify({});
  await flush();
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "prompt waits for its timer, not instant");
  r.api.maybeAutoNotifyPrompt(0);
  assert.strictEqual(r.sheet().classList.contains("show"),true,
    "standalone first open shows the prompt");
  assert.strictEqual(r.storeData["tbc-notify-prompted-once"],undefined,
    "showing alone does not mark prompted");
  assert.strictEqual(r.calls.fetch.length,0,"no subscribe before Allow");
}
// 2. Browser (not standalone): never prompts.
{
  const r=runIndexNotify({standalone:false});
  r.api.maybeAutoNotifyPrompt(0);await flush();
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "website visitor gets install sheet, not notify prompt");
}
// 3. Already prompted: never again.
{
  const r=runIndexNotify({seed:{"tbc-notify-prompted-once":"1"}});
  r.api.maybeAutoNotifyPrompt(0);await flush();
  assert.strictEqual(r.sheet().classList.contains("show"),false);
}
// 4. Already asked via old button/setup: marks prompted, no prompt.
{
  const r=runIndexNotify({seed:{"bitplug-notify":"default"}});
  r.api.maybeAutoNotifyPrompt(0);await flush();
  assert.strictEqual(r.sheet().classList.contains("show"),false);
  assert.strictEqual(r.storeData["tbc-notify-prompted-once"],"1");
}
// 5. Granted: no prompt, silent auto-subscribe on open, ON status.
{
  const r=runIndexNotify({permission:"granted"});
  await flush();
  r.api.maybeAutoNotifyPrompt(0);
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "granted users are never prompted");
  assert.strictEqual(r.storeData["tbc-notify-prompted-once"],"1");
  assert.strictEqual(r.calls.subscribe,1,"auto-subscribed silently");
  assert.deepStrictEqual(r.calls.fetch.map(c=>[c.method,c.url]),
    [["POST","/api/subscribe"]],"exactly one subscribe POST");
  const body=JSON.parse(r.calls.fetch[0].body);
  assert.strictEqual(body.endpoint,"https://push.example/new");
  assert.strictEqual(body.phone,"+2348031234567");
  assert.strictEqual(r.btn().textContent,"🔔 Notifications: ON ✅");
  assert.strictEqual(r.btn().getAttribute("aria-pressed"),"true");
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
// 7. Later: hides, marks prompted, button stays turn-ON.
{
  const r=runIndexNotify({});
  r.api.maybeAutoNotifyPrompt(0);
  await r.doc.getElementById("notify-prompt-later").click();await flush();
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "Later hides the prompt");
  assert.strictEqual(r.storeData["tbc-notify-prompted-once"],"1",
    "Later marks prompted once-only");
  assert.strictEqual(r.calls.fetch.length,0,"Later subscribes nothing");
  assert.strictEqual(r.btn().textContent,"🔔 Turn ON notifications");
  r.api.maybeAutoNotifyPrompt(0);
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "prompt never returns after Later");
}
// 8. Allow -> granted: subscribes, hides, ON status, confirmation.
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
  assert.strictEqual(r.storeData["tbc-notify-prompted-once"],"1");
  assert.strictEqual(r.storeData["bitplug-notify"],"granted");
  assert.strictEqual(r.btn().textContent,"🔔 Notifications: ON ✅");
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
  assert.strictEqual(r.storeData["tbc-notify-prompted-once"],"1",
    "denied marks prompted, never auto-asks again");
  assert.strictEqual(allow.textContent,"Close");
  assert.strictEqual(r.sheet().classList.contains("show"),true,
    "denied explanation stays visible until Close");
  await allow.click();await flush();
  assert.strictEqual(r.sheet().classList.contains("show"),false,
    "Close hides the prompt");
  assert.strictEqual(r.calls.requestPermission,1,
    "Close does not re-ask permission");
  assert.strictEqual(r.btn().textContent,
    "🔔 Notifications blocked — tap for help");
}
// 10. Main button tap while ON: re-subscribes, stays ON, never OFF.
{
  const r=runIndexNotify({permission:"granted",subscribed:true});
  await flush();
  const fetchesBefore=r.calls.fetch.length;
  await r.btn().click();await flush();
  assert.strictEqual(r.btn().textContent,"🔔 Notifications: ON ✅",
    "tapping while ON keeps ON status (no OFF option)");
  assert.strictEqual(r.calls.unsubscribe,0,
    "tapping while ON never unsubscribes");
  assert.ok(r.calls.fetch.slice(fetchesBefore)
    .every(c=>c.method==="POST"&&c.url==="/api/subscribe"),
    "tapping while ON only refreshes the subscription");
  assert.strictEqual(r.btn().disabled,false,"button re-enabled");
}
// 11. Main button tap from default: turns ON.
{
  const r=runIndexNotify({requestResult:"granted"});
  await flush();
  await r.btn().click();await flush();
  assert.strictEqual(r.calls.requestPermission,1);
  assert.strictEqual(r.calls.subscribe,1);
  assert.strictEqual(r.btn().textContent,"🔔 Notifications: ON ✅");
}
// 12. Old OFF key from before Diana's rule is cleared and ignored:
// granted users auto-subscribe again.
{
  const r=runIndexNotify({permission:"granted",
    seed:{"tbc-notifications-off":"1"}});
  await flush();
  assert.strictEqual(r.storage.data["tbc-notifications-off"],undefined,
    "old off key cleared on open");
  assert.strictEqual(r.calls.subscribe,1,
    "old OFF no longer blocks auto-subscribe");
  assert.strictEqual(r.btn().textContent,"🔔 Notifications: ON ✅");
}
// 13. Mutation self-checks (the audit's proofs): show->remove must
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
      'const NOTIFY_PROMPTED_KEY=','const NOTIFY_PROMPTED_KEY==')),
    SyntaxError,"syntax error in notify code fails parsing");
  new vm.Script(indexNotifySlice(index)); // real slice parses
}

// ---- Profile ON button executed (no OFF there either) ----
function profileNotifySlice(html){
  const start=html.indexOf('var NOTIFY_PROMPTED_KEY=');
  const end=html.indexOf("function clearAccountDom",start);
  assert.ok(start>0&&end>start,"profile notify slice found");
  return html.slice(start,end);
}
function runProfileNotify({permission="default",requestResult=null,
    subscribed=false,seed={}}={}){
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
    requestPermission:async()=>{
      calls.requestPermission++;
      Notification.permission=requestResult??permission;
      return Notification.permission;}};
  const window={PushManager:function(){},Notification};
  const navigator={serviceWorker:{
    register:async()=>reg,getRegistration:async()=>reg,
    ready:Promise.resolve(reg)}};
  new Function("$","window","navigator","Notification","localStorage",
    "fetch","ownPhone","normalizePhone","document",
    profileNotifySlice(profile))(
    id=>doc.getElementById(id),window,navigator,Notification,storage,
    async(url,opts={})=>{
      calls.fetch.push({url,method:opts.method||"GET",body:opts.body});
      return new Response(JSON.stringify({ok:true}),
        {status:200,headers:{"content-type":"application/json"}});
    },
    ()=>"+2348031234567",p=>p,doc);
  return {doc,storage,calls,
    btn:()=>doc.getElementById("notify-toggle")};
}
{
  const doc=makeDocument(profile);
  assert.strictEqual(doc.getElementById("notify-toggle").textContent.trim(),
    "🔔 Turn notifications ON","profile button starts as turn-ON only");
}
{
  // Granted + subscribed: ON status on load; tap re-subscribes, no OFF.
  const r=runProfileNotify({permission:"granted",subscribed:true});
  await flush();
  assert.strictEqual(r.btn().textContent,"🔔 Notifications: ON ✅",
    "profile shows ON when subscribed");
  const before=r.calls.fetch.length;
  await r.btn().click();await flush();
  assert.strictEqual(r.btn().textContent,"🔔 Notifications: ON ✅",
    "profile tap while ON stays ON");
  assert.strictEqual(r.calls.unsubscribe,0,
    "profile tap while ON never unsubscribes");
  assert.ok(r.calls.fetch.slice(before)
    .every(c=>c.method==="POST"&&c.url==="/api/subscribe"),
    "profile tap while ON only refreshes");
}
{
  // Default: tap turns ON.
  const r=runProfileNotify({requestResult:"granted"});
  await flush();
  await r.btn().click();await flush();
  assert.strictEqual(r.calls.requestPermission,1);
  assert.strictEqual(r.calls.subscribe,1);
  assert.strictEqual(r.btn().textContent,"🔔 Notifications: ON ✅");
  assert.strictEqual(r.storage.data["tbc-notify-prompted-once"],"1");
}
{
  // Denied: blocked help, nothing subscribed, no OFF state.
  const r=runProfileNotify({requestResult:"denied"});
  await flush();
  await r.btn().click();await flush();
  assert.strictEqual(r.calls.subscribe,0);
  assert.strictEqual(r.btn().textContent,
    "🔔 Notifications blocked — tap for help");
}
console.log("notifications-auto.test.mjs OK");
