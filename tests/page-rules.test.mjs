// The small rules of the main page and the profile page (owner's review, part 3).
import assert from "node:assert/strict";
import {readPage} from "./helpers.test.mjs";
import {readFileSync} from "node:fs";
import {onRequest as middleware} from "../functions/_middleware.js";
const page=f=>readFileSync(new URL("../"+f,import.meta.url),"utf8");
const html=page("index.html"),profile=page("profile.html");
const blocks=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
const head=blocks.find(b=>b.includes("window.__tbcFetch="));

// The shared helpers, run for real.
const world=(fetchImpl,timers={})=>{const w={};
  new Function("window","fetch","setTimeout","clearTimeout","AbortController","FormData","document","navigator",head)(
    w,fetchImpl,timers.set||setTimeout,timers.clear||clearTimeout,AbortController,FormData,{},{});return w;};
{
  const w=world();
  // 42: only Paystack's own https address is opened.
  for(const good of ["https://checkout.paystack.com/abc","https://paystack.com/pay/x"])assert.strictEqual(w.__tbcPayUrl(good),good);
  for(const bad of ["http://checkout.paystack.com/a","https://paystack.com.evil.example/a","https://evilpaystack.com/a","javascript:alert(1)","//x","",null,undefined,{}])
    assert.strictEqual(w.__tbcPayUrl(bad),"",String(bad));
  assert.doesNotMatch(html,/location\.href=j\.authorization_url/,"no page follows the raw address");
  assert.strictEqual((html.match(/location\.href=go;/g)||[]).length,2);
  // 14: the words about the drops follow Settings.
  const scripts=blocks.join("\n");
  for(const id of ["free-when","premium-free-drop","faq-when"])assert.ok(scripts.includes('setT("'+id+'"'),id+" follows Settings");
  assert.doesNotMatch(scripts,/Sunday 8pm|Launch Sunday/,"no fixed launch words in the code");
}
{ // 45: the limit holds until the body is read, and ends after it.
  let stopped=0;const timers={set:()=>7,clear:()=>{stopped++;}};
  const w=world(async()=>new Response('{"a":1}'),timers);
  const r=await w.__tbcFetch("/x");assert.strictEqual(stopped,0,"still running while the body is open");
  assert.deepStrictEqual(await r.json(),{a:1});assert.strictEqual(stopped,1);
  const slow=world(async(u,o)=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode("{"));
    o.signal.addEventListener("abort",()=>c.error(new Error("stopped")));}})));
  const half=await slow.__tbcFetch("/x",{},30);const keep=setTimeout(()=>{},2000);
  await assert.rejects(half.json(),"an answer that stops halfway is an error");clearTimeout(keep);
}
{ // 69: a double tap never leaves the button on "Copied".
  let later=[];const w=world(null,{set:f=>{later.push(f);return later.length;},clear:id=>{later[id-1]=()=>{};}});
  const b={dataset:{},textContent:"Copy"};
  w.__tbcFlash(b,"Copied ✅");w.__tbcFlash(b,"Copied ✅");later.forEach(f=>f());
  assert.strictEqual(b.textContent,"Copy");
}
// 38 + 69: the card, the last file and the history belong to a number; who was downloaded belongs to the phone.
assert.match(html,/"tbc-profile-cache-main-"\+myPhone\(\)/);assert.doesNotMatch(html,/store\.get\("tbc-profile-cache"\)/);
for(const k of ["bitplug-last","bitplug-last-name","tbc-download-history","tbc-seen-synced","tbc-seen-watermark","tbc-seen-unsent"]){
  assert.doesNotMatch(html,new RegExp('store\\.(get|set)\\("'+k+'"'),k+" only with its number");
  assert.ok(html.includes('perNumber("'+k+'"'),k);
}
assert.match(html,/store\.get\("bitplug-seen"\)/,"the phone's own memory stays one: no duplicates in the contact book");
// 40: only a clear answer counts.
assert.match(html,/if \(!Number\.isFinite\(j\.count\)\) throw/);
assert.match(html,/if \(typeof j\.premium === "boolean"\) applyPremiumFlag/);
assert.match(profile,/typeof j\.premium!=="boolean"\)throw/);
// 43: the reminder asks for a number, not the list, and says so when it could not.
assert.match(html,/action=count&state=all&gender=all&mode=new/);assert.match(html,/Could not check for new contacts/);
assert.doesNotMatch(html,/loadBatchAll/);
// 44: "tagged" only when the server said so.
assert.match(html,/if\(a\.tagged===true\)taggedPhone=ph/);
// 75: the dark choice stands before anything is drawn.
const themeFirst=html.match(/<body>\n<script>(try\{var bpT=localStorage\.getItem\("bitplug-theme"\);.*?)<\/script>/)[1];
for(const [saved,phoneDark,dark] of [["dark",false,true],["light",true,false],[null,true,false],["system",true,true],["system",false,false]]){
  let on=false;new Function("localStorage","matchMedia","document",themeFirst)({getItem:()=>saved},()=>({matches:phoneDark}),{body:{classList:{add:()=>{on=true;}}}});
  assert.strictEqual(on,dark,saved+" / phone dark "+phoneDark);}
assert.deepStrictEqual([...html.matchAll(/role="menuitemradio" data-theme="(\w+)"/g)].map(m=>m[1]),["light","dark","system"]);
// 80: nothing of the old Admin window or the unread notes is written.
assert.doesNotMatch(html,/admin-overlay|store\.set\("bitplug-(setup-pending|app-installed)"/);
// 73 + 74: a huge picture is refused before it is opened; Log out forgets the number.
assert.ok(profile.indexOf('"too-big"')<profile.indexOf("createImageBitmap(f"),"size first");
assert.match(profile,/Last known/);assert.match(profile,/"tbc-login","tbc-me","bitplug-my-phone"[^\]]*"tbc-device-token-"\+me/);
{ // 79: odd owner addresses.
  const go=p=>middleware({request:new Request("https://site.example"+p),env:{ASSETS:{fetch:async()=>new Response(html)}},next:async()=>new Response("next")});
  let r=await go("/Owner");assert.strictEqual(r.status,302);assert.strictEqual(r.headers.get("location"),"https://site.example/owner");
  r=await go("/OWNER/?install=1");assert.strictEqual(r.headers.get("location"),"https://site.example/owner?install=1");
  assert.strictEqual(await (await go("/owner?install=1")).text(),"next","the install page");
  assert.match(await (await go("/admin?install=1")).text(),/⭐ Admin/,"only /owner has an install page");
  assert.match(await (await go("/owner")).text(),/⭐ Admin/);
  assert.strictEqual(await (await go("/ownership")).text(),"next");
}
{ // No switch or button to turn notifications off, on any page a member sees.
  for(const [name,src] of [["index",html],["profile",profile]]){
    const controls=[...src.matchAll(/<(button|input|select|a)\b[^>]*>[^<]*/gi)].map(m=>m[0]);
    assert.ok(controls.length>5,name);
    for(const c of controls)assert.ok(!(/notif/i.test(c)&&/\boff\b|disable-|unsub|mute|turn[- ]?off/i.test(c)),name+": "+c);
    assert.doesNotMatch(src,/pushManager[\s\S]{0,40}unsubscribe|action:"unsubscribe"/);
  }
}
{ // Owner's list of 27 December: profile page.
  const card=profile.slice(profile.indexOf('<section class="card"'),profile.indexOf("</section>"));
  assert.ok(card.indexOf('id="share-box"')>card.indexOf('id="gender-settings"')&&card.indexOf('id="share-box"')>card.indexOf('id="task-link"'),"sharing is the last thing");
  assert.match(card,/<\/div>\s*<div class="share-box"[^\n]*\n\s*$/,"nothing stands behind it");
  assert.doesNotMatch(profile,/share-fixed|share-box\{position:fixed/);
  // Header and card are one screen together: nothing may give the card a height of its own.
  assert.doesNotMatch(profile,/\.card\{[^}]*min-height:calc\(/);
  assert.match(profile,/body\{display:flex;flex-direction:column;min-height:100vh;min-height:100dvh\}/);
  assert.match(profile,/\.card\{flex:1 0 auto;min-height:0;/);
  // The page stays on the part it was opened for while the rest loads.
  const land=blocks.find(b=>b.includes("landOnPart"));
  const guide={open:false};
  const run=(hash,touch)=>{let n=0;const timers=[],on={};
    new Function("location","document","window","setTimeout",land)({hash},{getElementById:i=>i==="download"?{scrollIntoView(){n++;}}:i==="app-guide"?{scrollIntoView(){}}:i==="app-details"?guide:null,addEventListener:(k,f)=>{on[k]=f;}},
      {addEventListener:(k,f)=>{on[k]=f;}},f=>timers.push(f));
    timers.forEach((f,i)=>{if(touch&&i===2)on.touchstart();f();});return n;};
  assert.strictEqual(run("#download"),7);assert.strictEqual(run("#download",true),2,"a touch ends it");
  for(const h of ["","#","#nothing","#%zz","#<img>"])assert.strictEqual(run(h),0,h);
  assert.strictEqual(guide.open,false);run("#app-guide");assert.strictEqual(guide.open,true,"who comes to the app guide sees the pictures at once");
  // Nobody is told how to have a number removed.
  assert.doesNotMatch(html+profile,/remove (my|your) number/i);
  // The number box of the complaint form is empty, only its example stands there.
  assert.match(html,/id="review-phone"[^>]*placeholder="e\.g\. /);
  assert.doesNotMatch(html,/getElementById\("review-phone"\)\.value=ph/);
  // Gender or state missing: the profile page at once. (No number cannot happen: the login comes first.)
  assert.match(html,/needProfile\)\{location\.href="\/profile\?complete=1";return;\}/);
}
{ // Task: posted, 10 minutes, then the proof. Drop notifications: Premium only, said honestly.
  const page=readPage("index.html"),adm=readPage("admin-panel.html");
  assert.match(page,/id="earn-posted"[^>]*>I have posted it in 2 groups ✅/);
  assert.match(page,/id="earn-upload" disabled>/,"closed until the server says it is open");
  assert.match(page,/isReminderTime\(\) && window\.__serverPremium && window\.__serverPremium\(\)\)/);
  assert.ok(!/periodicSync\.register|<li>Drop reminder<\/li>|never miss a drop/.test(page));
  assert.match(page,/Drop notification 🔔<\/span><b>❌<\/b><b>✅<\/b>[^\n]*Free: check the site by yourself\./);
  assert.match(page,/ownerApp:window\.__tbcOwner\?true:undefined/);
  assert.match(adm,/id="owner-alert-card" hidden/);assert.match(adm,/\n  ensureOwnerPush\(false\);/,"opening the Admin turns the alerts on");
}
{ // Free and Premium side by side: one short line for each thing, the full words one tap away.
  const page=readPage("index.html"),table=page.slice(page.indexOf('<div id="premium-compare">'),page.indexOf('id="premium-status"'));
  const rows=[...table.matchAll(/<details name="cmp"(?: class="ads-only")?><summary class="cmp-row"><span>([^<]+)<\/span><b>([^<]+)<\/b><b>([^<]+)<\/b><\/summary><p>(.{15,}?)<\/p><\/details>/g)];
  assert.strictEqual(rows.length,16);assert.strictEqual((table.match(/<details/g)||[]).length,16,"no line without its words");
  for(const r of rows){assert.ok(r[1].length<=24,"short: "+r[1]);assert.notStrictEqual(r[3],"❌",r[1]);}
  assert.deepStrictEqual(rows.find(r=>r[1]==="Name without .TBC").slice(2,4),["Ade.TBC","Ade ⭐️"],"Premium names have no .TBC (owner 2026-12-29)");
  for(const w of ["Your Premium page","New contacts","Your number goes out","Choose your file","See your views","Premium of the day","Drop notification","New-contacts count",
    "Premium-only file","Exact amount","Member search","History, no repeats","First in the file","Post Sponsored ads"])
    assert.ok(rows.some(r=>r[1].startsWith(w)),"nothing was dropped: "+w);
}
{ // The user view in the Admin covers the whole screen and has a Cancel button.
  const adm=readPage("admin-panel.html");
  assert.match(adm,/<div id="preview-full"[^>]*hidden>\s*<div class="pv-bar"><b>👁 User view<\/b><button id="preview-close" type="button">✕ Cancel<\/button>/);
  assert.match(adm,/#preview-full\{position:fixed;inset:0;/);
  const fn=adm.slice(adm.indexOf("function closePreview(){"),adm.indexOf('$("preview-close").onclick=closePreview;'));
  const el=()=>({hidden:true,kids:[],focus(){},appendChild(k){this.kids.push(k);k.remove=()=>{this.kids=[];};},querySelector(){return this.kids[0]||null;}});
  const els={"preview-full":el(),"preview-toggle":el(),"preview-close":el(),"look-login":el(),"look-guide":el()},flag={},document={documentElement:{style:{}},createElement:()=>({})};
  const close=new Function("$","document","sessionStorage",fn+";return closePreview;")(id=>els[id],document,{setItem:(k,v)=>{flag[k]=v;},removeItem:k=>{delete flag[k];}});
  const box=els["preview-full"],open=()=>els["preview-toggle"].onclick();
  open();open();assert.strictEqual(box.hidden,false);assert.strictEqual(box.kids.length,1,"two taps, one page");
  assert.strictEqual(box.kids[0].src,"/?preview=unverified");assert.strictEqual(flag["tbc-admin-preview"],"1");assert.strictEqual(document.documentElement.style.overflow,"hidden");
  close();assert.strictEqual(box.hidden,true);assert.strictEqual(box.kids.length,0);assert.deepStrictEqual(flag,{},"no preview left behind");
  // The look at what is not live yet: marked for this window only, and gone with it.
  for(const [b,src] of [["look-login","/?preview=unverified&show=login"],["look-guide","/?preview=unverified#help-top"]]){els[b].onclick();assert.strictEqual(box.kids[0].src,src);assert.strictEqual(flag["tbc-next"],"1");close();assert.deepStrictEqual(flag,{},b);}
  open();assert.ok(!("tbc-next" in flag),"the normal user view shows what members see");close();assert.strictEqual(document.documentElement.style.overflow,"");
}
{ // The four pages: for everybody, and no part of the page is lost in them.
  const html=readPage("index.html"),all=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
  const gate=all.find(b=>b.includes('classList.add("new-look")')),pages=all.find(b=>b.includes("(function pages(){"));
  const look=hash=>{const cls=new Set(),at={};new Function("location","document",gate)({hash},
    {documentElement:{classList:{add:c=>cls.add(c)},setAttribute:(k,v)=>{at[k]=v;}}});return cls.has("new-look")&&at["data-page"];};
  assert.strictEqual(look(""),"home");assert.strictEqual(look("#premium"),"premium");assert.strictEqual(look("#nothing"),"home");
  const holds=pages.slice(pages.indexOf("var HOLDS="),pages.indexOf("};",pages.indexOf("var HOLDS=")));
  for(const [,id] of html.matchAll(/<section id="([a-z-]+)"/g))if(!["app-guide","final-cta"].includes(id))assert.ok(new RegExp('[{,\\s"]'+id+'"?:"(home|download|premium|help)"').test(holds),"every part has a page: "+id);
  assert.strictEqual((html.match(/data-tab-page="/g)||[]).length,4);
  // Ads hidden by the owner: every word that sells ads outside the Sponsored section waits for the switch.
  assert.match(html,/html:not\(\.ads-on\) \.ads-only,html:not\(\.ads-room\) \.ads-room-only\{display:none!important\}/);
  assert.match(html,/data-tool="ad" class="ads-room-only"/);assert.match(html,/class="ads-only"><summary class="cmp-row"><span>Post Sponsored ads/);
  assert.match(html,/<span class="ads-only"> and Sponsored ⭐<\/span>/);assert.match(html,/classList\.toggle\("ads-on",sponsoredVisible\)/);
  // LOCKED (owner 2026-12-28): the member card says the gender, not "Yours forever".
  assert.doesNotMatch(html,/Yours forever/);assert.match(html,/"Premium since "\+since/);assert.match(html,/\{male:"Male",female:"Female"\}\[c\.gender\]/);assert.strictEqual((html.match(/gender:pr?\.gender\|\|""/g)||[]).length,2,"kept on the phone both times");
  // The page of a Premium member: only for them, every tool leads to a part that is really there.
  assert.match(html,/#premium-home\{display:none;/);assert.match(html,/html\.new-look\.verified-member\[data-page="premium"\] #premium-home\{display:block\}/);
  const hub=all.find(b=>b.includes("(function premiumHome(){")),tools=new Function("return "+hub.match(/var TOOLS=(\{[^}]+\})/)[1])();
  const shown=[...html.matchAll(/<button type="button" data-tool="([a-z]+)"/g)].map(m=>m[1]);assert.deepStrictEqual(shown.sort(),Object.keys(tools).sort());
  for(const id of Object.values(tools))assert.ok(html.includes('id="'+id+'"'),"the tool has its place: "+id);
}
console.log("page-rules.test.mjs: all assertions passed");
