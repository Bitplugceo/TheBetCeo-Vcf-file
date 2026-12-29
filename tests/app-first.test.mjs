// No download without the app (owner 2026-12-28): the site is open, but in a
// browser every Download button jumps to the guide. Who has the app reads "open the
// app" there: downloads are never on the website, only the owner lets somebody.
import assert from "node:assert/strict";
import {mockDB,readPage,logIn,ownerPhone,makeDocument,makeStorage,flush,TEST_PIN} from "./helpers.test.mjs";
import {onRequest as account,resetPin} from "../functions/api/account.js";
import {onRequest as admin} from "../functions/api/admin.js";

const A="+2348031234567",B="+2348039876543";
const html=readPage("index.html"),profile=readPage("profile.html");
const scripts=p=>[...p.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);

// ---- the server remembers who opened the app, for the account ----
{
  const env={DB:mockDB()};
  const ask=async body=>(await account({env,request:new Request("https://x/api/account",{method:"POST",
    headers:{"content-type":"application/json","cf-connecting-ip":"1.1.1.1"},body:JSON.stringify(body)})})).json();
  const key=await logIn(env,A),other=await logIn(env,B,{name:"Bob"});
  assert.strictEqual((await ask({action:"me",phone:A,deviceToken:key})).app,false);
  assert.strictEqual((await ask({action:"app",phone:A})).loggedIn,false,"without the key nothing is written");
  assert.strictEqual((await ask({action:"app",phone:A,deviceToken:other})).loggedIn,false,"nor with the key of somebody else");
  assert.strictEqual((await ask({action:"me",phone:A,deviceToken:key})).app,false);
  assert.strictEqual((await ask({action:"app",phone:A,deviceToken:key})).app,true);
  const mine=await ask({action:"me",phone:A,deviceToken:key});assert.strictEqual(mine.app,true);assert.strictEqual(mine.letIn,false,"to have the app is not to be let in");
  assert.strictEqual((await ask({action:"login",phone:A,pin:TEST_PIN})).app,true,"known at the next login on any phone");
  assert.strictEqual((await ask({action:"me",phone:B,deviceToken:other})).app,false);
  const at=env.DB._db.prepare("SELECT app_at FROM login_accounts WHERE phone=?").get(A).app_at;
  // The count began again at 0: who had the app keeps it, and counts at the next opening, once.
  const row=()=>({...env.DB._db.prepare("SELECT app_at,app_counted_at FROM login_accounts WHERE phone=?").get(A)});
  env.DB._db.prepare("UPDATE login_accounts SET app_at='2026-12-28 12:00:00',app_counted_at=NULL WHERE phone=?").run(A);
  assert.strictEqual((await ask({action:"me",phone:A,deviceToken:key})).app,true,"no guide again");assert.strictEqual(row().app_counted_at,null,"looking does not count");
  await ask({action:"app",phone:A,deviceToken:key});assert.strictEqual(row().app_at,"2026-12-28 12:00:00");assert.ok(row().app_counted_at);
  env.DB._db.prepare("UPDATE login_accounts SET app_at=?,app_counted_at='2026-12-29 08:00:00' WHERE phone=?").run(at,A);
  await ask({action:"app",phone:A,deviceToken:key});assert.strictEqual(row().app_counted_at,"2026-12-29 08:00:00");
  await resetPin(env.DB,A);
  assert.strictEqual(env.DB._db.prepare("SELECT app_at FROM login_accounts WHERE phone=?").get(A).app_at,at,"a new PIN changes nothing here");
}
// ---- the owner lets one person in whose phone can not add it, and takes it back ----
{
  const env={DB:mockDB(),ADMIN_KEY:"246810",SEND_SECRET:"made-up"};
  const post=async(fn,body,h={})=>{const r=await fn({env,request:new Request("https://x/api",{method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":"1.1.1.1",...h},body:JSON.stringify(body)})});return {status:r.status,...(await r.json())};};
  const key=await logIn(env,A);await logIn(env,B,{name:"Bob"});
  const H={"x-admin-token":(await post(admin,{action:"login",code:"246810",deviceId:"d"})).token};
  const app=async()=>(await post(account,{action:"me",phone:A,deviceToken:key})).app;
  assert.strictEqual((await post(admin,{action:"let-in",phone:A,on:true})).status,401,"only the owner");
  assert.strictEqual((await post(account,{action:"let-in",phone:A,on:true,deviceToken:key})).status,400);assert.strictEqual(await app(),false);
  assert.strictEqual((await post(admin,{action:"let-in",phone:A},H)).status,400);
  assert.strictEqual((await post(admin,{action:"let-in",phone:"+2348050000001",on:true},H)).status,404,"needs a login");
  assert.strictEqual((await post(admin,{action:"let-in",phone:A,on:true},H)).letIn,true);assert.strictEqual(await app(),true);
  const letIn=async()=>(await post(account,{action:"me",phone:A,deviceToken:key})).letIn;assert.strictEqual(await letIn(),true);
  let list=(await post(admin,{action:"members",filter:"noapp"},H)).members;
  assert.deepStrictEqual(list.map(m=>[m.phone,m.let_in,m.has_app]),[[A,1,0]],"this one person, nobody else");
  await post(admin,{action:"let-in",phone:A,on:false},H);assert.strictEqual(await app(),false,"taken back");
  // Who has the app can be let in too (a new phone that can not add it).
  await post(account,{action:"app",phone:A,deviceToken:key});await post(admin,{action:"let-in",phone:A,on:true},H);assert.strictEqual(await letIn(),true);
  await post(admin,{action:"let-in",phone:A,on:false},H);assert.strictEqual(await letIn(),false);
  await post(account,{action:"app",phone:A,deviceToken:key});await post(admin,{action:"let-in",phone:A,on:false},H);assert.strictEqual(await app(),true);
  const panel=readPage("admin-panel.html");assert.match(panel,/Let in without app/);assert.match(panel,/really can not add it/);
}
// ---- before anything is drawn: who gets the screen ----
const head=(page,{store={},cookie="",app=false,win={},search="",login=true}={})=>{
  const cl=new Set(login?[]:["need-login"]),went=[],st=makeStorage(login?{"tbc-login":A,...store}:store),jar={v:cookie};
  const window={matchMedia:q=>({matches:app&&q.includes("standalone")}),__tbcCookie:n=>(jar.v.match(new RegExp("(?:^|; )"+n+"=([^;]*)"))||[])[1]||null,
    __tbcSetCookie:(n,v)=>{jar.v+="; "+n+"="+v;},...win};
  new Function("document","localStorage","window","location","navigator",scripts(page).find(b=>b.includes("__tbcIsApp=function")))(
    {documentElement:{classList:{add:c=>cl.add(c),contains:c=>cl.has(c)}}},st,window,{search,replace:u=>went.push(u)},{});
  return {shut:cl.has("need-app"),went,window,st};
};
{
  const shut=o=>head(html,o).shut;
  assert.strictEqual(shut(),true,"logged in, in a browser: no downloads yet");
  assert.strictEqual(shut({login:false}),false,"before the login: the login");
  assert.strictEqual(shut({app:true}),false,"never in the app");
  assert.strictEqual(shut({store:{"tbc-has-app":"1"}}),true,"also on a phone that has the app: only the app downloads");
  assert.strictEqual(shut({cookie:"tbc-has-app=1"}),true);assert.strictEqual(shut({store:{"tbc-has-app":A}}),true);
  assert.strictEqual(shut({store:{"tbc-let-in":A}}),false,"let in by the owner");
  assert.strictEqual(shut({store:{"tbc-let-in":B}}),true,"another account on this phone does not count");assert.strictEqual(shut({store:{"tbc-let-in":"1"}}),true);
  assert.strictEqual(shut({win:{__tbcOwner:true}}),false);assert.strictEqual(shut({win:{__tbcPreviewUnverified:true}}),false);
  assert.strictEqual(shut({search:"?premium=paid&reference=x"}),true,"an address is no way around it");
  assert.strictEqual(head(html,{app:true}).st.getItem("tbc-has-app"),"1","the app marks the phone");
  const asks=o=>head(html,o).window.__tbcAskInstall;
  assert.strictEqual(asks({login:false}),true);assert.strictEqual(asks({login:false,store:{"tbc-has-app":"1"}}),false);assert.strictEqual(asks(),false);
  assert.doesNotMatch(profile,/need-app|tbc-has-app/,"the profile page is open");
}
// ---- the guide itself, run for real ----
const IPHONE="Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Version/18.5 Mobile Safari/604.1",ANDROID="Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36";
const screen=async({ua=IPHONE,answer=()=>({ok:true,loggedIn:true,app:false}),store={},app=false,let:open=false,apps,events=true}={})=>{
  const doc=makeDocument(html),st=makeStorage({"tbc-login":A,["tbc-device-token-"+A]:"k",...store}),sent=[],went=[],on={},attr={},classes=new Set(app||open?[]:["need-app"]);
  for(const id of ["app-guide","download"])doc.getElementById(id).scrollIntoView=()=>went.push(id);
  const help=doc.getElementById("getapp-help");help.href=html.match(/id="getapp-help"[^>]*href="([^"]+)"/)[1];
  const window={__tbcIsApp:()=>app,__tbcHasApp:()=>["1",A].includes(st.getItem("tbc-has-app")),__tbcSetHasApp:v=>st.setItem("tbc-has-app",v),__tbcLetIn:()=>st.getItem("tbc-let-in")===A,__tbcSetLetIn:v=>st.setItem("tbc-let-in",v),
    __tbcFetch:async(u,o)=>{const b=JSON.parse(o.body);sent.push(b);return new Response(JSON.stringify(answer(b)),{status:200});},
    __tbcCopyText:async()=>true,__tbcNeedLogin:()=>went.push("login"),addEventListener:(n,f)=>on[n]=f,...(events?{onbeforeinstallprompt:null}:{})};
  const d={getElementById:i=>doc.getElementById(i),querySelectorAll:()=>[],addEventListener:(n,f)=>on[n]=f,readyState:"complete",visibilityState:"visible",
    documentElement:{getAttribute:k=>attr[k]??null,setAttribute:(k,v)=>{attr[k]=v;},classList:{contains:c=>classes.has(c),remove:c=>classes.delete(c),add:c=>classes.add(c)}}};
  new Function("document","window","localStorage","sessionStorage","location","navigator","setTimeout",scripts(html).find(b=>b.includes("(function getapp(){")))(
    d,window,st,makeStorage(),{host:"site.example",origin:"https://site.example",reload:()=>went.push("reload")},
    {userAgent:ua,platform:"",maxTouchPoints:5,...(apps?{getInstalledRelatedApps:async()=>apps}:{})},f=>setImmediate(f));
  await flush();
  const el=id=>doc.getElementById(id);
  return {el,sent,went,on,attr,st,classes,window,tap:async id=>{await el(id).dispatch("click");await flush(40);},steps:()=>el("getapp-steps").innerHTML,bad:()=>el("getapp-bad").textContent};
};
{
  let s=await screen();
  assert.deepStrictEqual(s.sent.map(b=>b.action),["me"],"one question to the server, no more");assert.deepStrictEqual(s.went,[]);
  assert.match(s.steps(),/^$/);assert.match(s.el("getapp-last").innerHTML,/Home Screen and tap[\s\S]*08031234567/);
  assert.ok(s.classes.has("app-pictures")&&s.el("app-details").open,"the owner's three real pictures stand open");
  assert.strictEqual(s.el("getapp-which").hidden,false);assert.match(s.el("getapp-say").innerHTML,/not find it in the App Store[\s\S]*in <b>4 taps/);assert.match(html,/id="getapp-which"[\s\S]{0,1500}Do not use the green Share button/);
  await s.tap("which-old");assert.match(s.el("getapp-say").innerHTML,/in <b>3 taps/,"the person says what they see");assert.strictEqual(s.attr["data-ios"],"old");
  await s.tap("which-page");assert.match(s.el("getapp-say").innerHTML,/in <b>4 taps/);assert.match(s.el("tap-here").innerHTML,/<svg/);assert.strictEqual(s.attr["data-ios"],"page");
  await s.tap("which-new");assert.match(s.el("getapp-say").innerHTML,/in <b>4 taps/);assert.match(s.el("tap-here").innerHTML,/•••/);
  assert.strictEqual(s.window.__tbcAppFirst(),true);await flush(40);assert.ok(s.went.length>0&&s.went.every(x=>x==="app-guide"),"Download jumps to the guide");s.went.length=0;
  const wa=new URL(s.el("getapp-help").href);assert.strictEqual(wa.origin+wa.pathname,"https://wa.me/"+ownerPhone().slice(1),"straight to the owner");
  assert.match(wa.searchParams.get("text"),/problem adding the app.*08031234567.*iPhone/);
  await s.tap("getapp-have");assert.match(s.el("getapp-note").textContent,/do not see it yet/);assert.deepStrictEqual(s.went,[],"saying so is not enough");
  // An iPhone member who has the app and opens a link in Safari.
  s=await screen({answer:()=>({ok:true,loggedIn:true,app:true})});assert.deepStrictEqual(s.went,[],"no new start, no jump");assert.strictEqual(s.st.getItem("tbc-has-app"),A);
  assert.ok(s.classes.has("need-app")&&s.classes.has("have-app"));assert.match(s.el("getapp-title").textContent,/have the app already/);assert.match(s.el("getapp-say").innerHTML,/Home Screen[\s\S]*download there/);
  assert.strictEqual(s.window.__tbcAppFirst(),true,"downloads stay shut on the website");await flush(40);assert.ok(s.went.every(x=>x==="app-guide"));
  await s.tap("getapp-have");assert.ok(!s.classes.has("have-app"),"I can not find the app: the guide comes back");assert.match(s.el("getapp-title").textContent,/Add it on your iPhone/);assert.strictEqual(s.window.__tbcAppFirst(),true);assert.ok(!s.classes.has("have-app"),"and stays");
  await s.tap("getapp-have");assert.ok(s.classes.has("have-app"));assert.strictEqual(s.el("getapp-have").textContent,"I can not find the app");
  // The one the owner let in downloads in the browser, also when they had the app once.
  s=await screen({store:{"tbc-has-app":"1"},answer:()=>({ok:true,loggedIn:true,app:true,letIn:true})});assert.ok(!s.classes.has("need-app"));assert.strictEqual(s.st.getItem("tbc-let-in"),A);assert.strictEqual(s.window.__tbcAppFirst(),false);
  s=await screen({answer:()=>({ok:true,loggedIn:false})});assert.deepStrictEqual(s.went,["login"]);
  s=await screen({answer:()=>({error:"server error"})});assert.deepStrictEqual(s.went,[],"a busy server lets nobody in and puts nobody out");
  assert.match((await screen({ua:IPHONE+" Instagram 330"})).el("getapp-title").textContent,/Safari first/);
  // Android: the install box of the phone.
  for(const outcome of ["accepted","dismissed"]){
    s=await screen({ua:ANDROID});assert.strictEqual(s.el("getapp-install").hidden,false);assert.match(s.steps(),/Create shortcut/);
    s.on.beforeinstallprompt({preventDefault(){},prompt:async()=>{},userChoice:Promise.resolve({outcome})});
    await s.tap("getapp-install");
    if(outcome==="accepted"){assert.strictEqual(s.st.getItem("tbc-has-app"),"1");assert.match(s.el("getapp-title").textContent,/App added ✅/);assert.match(s.el("getapp-say").innerHTML,/download there/);
      assert.strictEqual(s.window.__tbcAppFirst(),true,"just added: still not here");assert.match(s.el("getapp-title").textContent,/App added ✅/);}
    else{assert.strictEqual(s.st.getItem("tbc-has-app"),null);assert.ok(s.classes.has("need-app"));assert.match(s.bad(),/not added yet/);}
  }
  s=await screen({ua:ANDROID});await s.tap("getapp-install");assert.match(s.bad(),/did not open the box/);
  // Download on Android opens the box of the phone in the same tap; without a box only the guide.
  s=await screen({ua:ANDROID});let boxes=0;s.window.__tbcAppFirst();await flush(40);assert.strictEqual(s.bad(),"","no box yet: no complaint");
  s.on.beforeinstallprompt({preventDefault(){},prompt:async()=>{boxes++;},userChoice:Promise.resolve({outcome:"accepted"})});
  assert.strictEqual(s.window.__tbcAppFirst(),true);await flush(40);assert.strictEqual(boxes,1);assert.match(s.el("getapp-title").textContent,/App added ✅/);
  s=await screen({ua:ANDROID,apps:[{platform:"webapp"}]});assert.ok(s.classes.has("need-app")&&s.classes.has("have-app"),"Android itself says that the app is there");
  s=await screen({ua:ANDROID,store:{"tbc-has-app":"1"}});assert.ok(s.classes.has("have-app"));s.on.beforeinstallprompt({preventDefault(){}});assert.ok(!s.classes.has("have-app"),"taken off the phone: the guide again");
  for(const ua of [ANDROID+" OPR/80",ANDROID.replace("14)","14; wv)"),ANDROID+" [FB_IAB/FB4A;FBAV/450]"]){
    s=await screen({ua});assert.strictEqual(s.el("getapp-chrome").hidden,false);assert.match(s.el("getapp-chrome").href,/^intent:\/\/site\.example\/#Intent;scheme=https;package=com\.android\.chrome;end$/);assert.strictEqual(s.el("getapp-install").hidden,true);}
  // In the app: told once.
  s=await screen({app:true,answer:()=>({ok:true,app:true})});assert.deepStrictEqual(s.sent.map(b=>b.action),["app"]);assert.deepStrictEqual(s.went,[]);
  assert.deepStrictEqual((await screen({app:true,store:{"tbc-app-told-2":A}})).sent,[]);
  assert.strictEqual((await screen({app:true,store:{"tbc-app-told":A}})).sent.length,1,"told before the count began again: tells it once more");
}
// ---- open because the owner let them in: asked again once a day ----
{
  const open=async(store,letIn)=>{const s=await screen({let:true,store,answer:()=>({ok:true,loggedIn:true,app:true,letIn})});return [s.sent.length,s.went.length,s.st.getItem("tbc-let-in")];};
  assert.deepStrictEqual(await open({"tbc-let-in":A},true),[1,0,A]);
  assert.deepStrictEqual(await open({"tbc-let-in":A,"tbc-app-asked":String(Date.now())},false),[0,0,A],"not on every open");
  assert.deepStrictEqual(await open({"tbc-let-in":A},false),[1,1,"0"],"taken back: downloads close again");
}
// ---- every way to a download asks first, and nothing else is held back ----
{
  assert.match(html,/async function openFile\(\) \{\n[^\n]*\n[^\n]*\n\s*if\(window\.__tbcAppFirst&&window\.__tbcAppFirst\(\)\)return;/,"before anything is loaded");
  assert.match(html,/b\.dataset\.go==="download"&&window\.__tbcAppFirst&&window\.__tbcAppFirst\(\)\)return;/);
  assert.match(html,/\$\("verified-download"\)\.addEventListener\([^\n]*__tbcAppFirst\(\)\)return;/);
  assert.strictEqual((html.match(/a\.download = /g)||[]).length,1);
  const code=scripts(html).filter(b=>!b.includes("(function getapp(){")&&!b.includes("__tbcIsApp=function")&&!b.includes("(function pages(){")).join("\n");
  assert.doesNotMatch(code,/need-app/,"the rest of the page does not know the lock");assert.doesNotMatch(html,/html\.need-app body\{overflow/);
  const part=html.slice(html.indexOf('<section id="app-guide">'),html.indexOf("(function getapp(){"));
  assert.match(part,/id="getapp"[\s\S]*id="app-iphone"[\s\S]*id="getapp-foot"/);assert.match(part,/Having problems adding it\?/);
  assert.match(readPage("_redirects"),/^\/app \/#app-guide 302$/m,"the short link to the guide");
  assert.match(html,/id="share-loved"[\s\S]{0,900}id="share-app-btn"/);assert.match(profile,/id="share-box"[^\n]*id="add-app" href="\/#app-guide"/);

  assert.match(part,/<li class="ios-new">Tap <b>•••<\/b>[\s\S]*<li class="ios-page">Tap <svg[\s\S]*<li>Tap <b>Share<\/b>[\s\S]*Add to Home Screen/,"the first tap by the kind of iPhone; the video shows it");
  {const code=readPage("index.html").match(/<script>(\(function\(\)\{var u=navigator\.userAgent,pad=[\s\S]*?)<\/script>/)[1];
    const kind=(userAgent,platform="iPhone",maxTouchPoints=5)=>{let v;new Function("navigator","document",code)({userAgent,platform,maxTouchPoints},{documentElement:{setAttribute:(_,x)=>{v=x;}}});return v;};
    const I="Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ";
    assert.deepStrictEqual([kind(I+"Version/27.2 Mobile/15E148 Safari/604.1"),kind(I+"Version/26.1 Mobile/15E148 Safari/604.1"),kind(I+"Version/18.5 Mobile/15E148 Safari/604.1"),kind(I+"CriOS/143.0 Mobile/15E148 Safari/604.1"),kind("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.0 Safari/605.1.15","MacIntel")],["page","new","old","top","top"]);}
}
{ // the short link to the guide; no word in the address and no browser name makes a browser the app
  const {onRequest:page}=await import("../functions/_middleware.js");
  for(const p of ["/app","/app/","/App"]){const q=await page({request:new Request("https://x"+p),env:{},next:async()=>new Response("PLAIN")});assert.strictEqual(q.status,302);assert.strictEqual(q.headers.get("location"),"/#app-guide");}
  const code=html.match(/window\.__tbcIsApp=(function\(\)\{[\s\S]*?\});window\.__tbcSetHasApp/)[1],AND="Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36";
  const isApp=({search="",mode="",standalone}={})=>new Function("navigator","location","window","return ("+code+")()")({userAgent:AND,standalone},{search},{matchMedia:q=>({matches:!!mode&&q.includes(mode)})});
  for(const search of ["","?app=apk","?x=1&app=apk"])assert.strictEqual(isApp({search}),false,search);
  assert.ok(isApp({mode:"standalone"})&&isApp({mode:"minimal-ui"})&&isApp({standalone:true}));
  // the old app file, kept by Cloudflare, is never given out again
  const routes=JSON.parse(readPage("_routes.json")).include;
  for(const p of ["/app/thebetceo.apk","/app-version.json","/.well-known/assetlinks.json"]){assert.ok(routes.includes(p),p);
    assert.strictEqual((await page({request:new Request("https://x"+p),env:{},next:async()=>new Response("OLD FILE")})).status,404,p);}
  // true words on the file page: nobody on Android is sent to Safari
  const words=html.match(/const onAndroid = [\s\S]*?const toSafari = [^\n]*/)[0];
  const says=(ua,nav={})=>new Function("navigator","shareFile",words+";return [fileWords(),toSafari()];")({userAgent:ua,...nav},{});
  assert.deepStrictEqual(says(AND),["It downloads to your phone. When it is finished, tap Open.",false]);
  assert.deepStrictEqual(says("iPhone",{canShare:()=>true}),["The share sheet opens right away.",false]);assert.strictEqual(says("iPhone")[1],true);
}
console.log("app-first.test.mjs OK");
