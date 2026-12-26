// Proves VCF admin PIN auto-submit: known length = instant on last digit,
// unknown length = auto-submit after a 300ms typing pause for any PIN >= 4,
// and the top Close button is half its old size (10px/18px/16px -> 5/9/8).
// Issue 149: the harness is strict — a wrong element id or storage key
// in production code throws here instead of silently passing, timers
// are really fired/cancelled, and shortening the PIN before the pause
// elapses must not submit.
import assert from "node:assert/strict";
import {readPage} from "./helpers.test.mjs";

const admin=readPage("admin-panel.html");
const index=readPage("index.html");

// Extract the real scheduler code from the page and run it with stubs.
const chunk=admin.match(/\/\/ PIN-AUTO-BEGIN([\s\S]*?)\/\/ PIN-AUTO-END/)[1];

function harness({value,knownLen}){
  let logins=0;
  const el={value};
  const timers=new Map();let nextId=1;
  const $=id=>{
    if(id!=="owner-code")throw new Error("unexpected selector: "+id);
    return el;
  };
  const localStorage={getItem:k=>{
    if(k!=="tbc-admin-code-len")throw new Error("unexpected storage key: "+k);
    return knownLen?String(knownLen):null;
  }};
  const doLogin=()=>{logins++;};
  const setTimeoutStub=(fn,ms)=>{const id=nextId++;timers.set(id,{fn,ms});return id;};
  const clearTimeoutStub=id=>{timers.delete(id);};
  const schedule=new Function("$","localStorage","doLogin","setTimeout","clearTimeout",
    chunk+"\nreturn schedulePinAutoSubmit;")($,localStorage,doLogin,setTimeoutStub,clearTimeoutStub);
  return {schedule,el,
    get logins(){return logins;},
    get pending(){return [...timers.values()];},
    fireTimers(){const due=[...timers.values()];timers.clear();
      for(const t of due)t.fn();}};
}

// Known length: instant on the last digit, no timer.
let h=harness({value:"1234",knownLen:4});
h.schedule();
assert.strictEqual(h.logins,1,"known length submits instantly");
assert.strictEqual(h.pending.length,0,"known length sets no pause timer");

// Known length not yet reached: no instant submit, pause fallback armed.
h=harness({value:"12345",knownLen:6});
h.schedule();
assert.strictEqual(h.logins,0);
assert.strictEqual(h.pending.length,1);
assert.strictEqual(h.pending[0].ms,300);
h.el.value="123456";h.schedule(); // last digit arrives
assert.strictEqual(h.logins,1,"reaching known length submits instantly");
assert.strictEqual(h.pending.length,0,"stale pause timer cancelled on instant submit");
h.fireTimers();
assert.strictEqual(h.logins,1,"exactly one login, timer cannot double-submit");

// Unknown length, 4 digits: auto-submit after exactly 300ms pause.
h=harness({value:"9876",knownLen:0});
h.schedule();
assert.strictEqual(h.logins,0,"does not submit before the pause");
assert.strictEqual(h.pending[0].ms,300,"pause is 300ms");
h.fireTimers();
assert.strictEqual(h.logins,1,"pause fires the login by itself");

// Unknown length, longer PIN (6 digits) also auto-submits on pause.
h=harness({value:"987654",knownLen:0});
h.schedule();
h.fireTimers();
assert.strictEqual(h.logins,1);

// Under 4 digits: never auto-submits.
h=harness({value:"987",knownLen:0});
h.schedule();
assert.strictEqual(h.logins,0);
assert.strictEqual(h.pending.length,0);

// Continued typing resets the pause: only the last timer survives,
// so exactly one login fires (149 double-login proof).
h=harness({value:"9876",knownLen:0});
h.schedule();h.el.value="98765";h.schedule();h.el.value="987654";h.schedule();
assert.strictEqual(h.pending.length,1,"each keystroke cancels the previous pause");
h.fireTimers();
assert.strictEqual(h.logins,1,"one login after typing stops");

// Stale shorter PIN: deleting below 4 digits before the pause elapses
// must NOT submit the shortened value.
h=harness({value:"9876",knownLen:0});
h.schedule();
h.el.value="98"; // user deletes two digits during the pause
h.fireTimers();
assert.strictEqual(h.logins,0,"shortened PIN does not auto-submit");
// Known length but value shrank below it before timer: no submit either.
h=harness({value:"12345",knownLen:6});
h.schedule();
h.el.value="123";
h.fireTimers();
assert.strictEqual(h.logins,0,"below known length after delete: no submit");

// Harness strictness self-check: wrong selector/key would throw.
assert.throws(()=>new Function("$","localStorage","doLogin","setTimeout","clearTimeout",
  chunk+"\nreturn schedulePinAutoSubmit;")(
  id=>{throw new Error("unexpected selector: "+id);},
  {getItem:()=>null},()=>{},()=>1,()=>{})(),
  /unexpected selector/);

// Wiring: execute the real input handler — non-digits stripped,
// scheduler invoked; numeric keyboard kept.
{
  const m=admin.match(/\$\("owner-code"\)\.addEventListener\("input",\(\)=>\{[\s\S]*?\}\);/);
  assert.ok(m,"owner-code input handler exists");
  const el={value:"12a3 456789",handlers:{},
    addEventListener:(ev,fn)=>{el.handlers[ev]=fn;}};
  let scheduled=0;
  new Function("$","schedulePinAutoSubmit",m[0])(
    id=>{assert.strictEqual(id,"owner-code");return el;},
    ()=>{scheduled++;});
  el.handlers.input();
  assert.strictEqual(el.value,"12345678","input sanitised to max 8 digits");
  assert.strictEqual(scheduled,1,"input handler calls the scheduler");
}
assert.match(admin,/id="owner-code"[^>]*inputmode="numeric"/);

// Round-2 issue 147: execute the real login success/failure and
// PIN-change writes of tbc-admin-code-len, assert the EXACT stored
// length, then feed that stored value back into the scheduler.
{
  const loginSrc=admin.match(/async function doLogin\([^)]*\)\{[\s\S]*?\n\}/);
  assert.ok(loginSrc,"doLogin extractable");
  async function runLogin({code,apiOk,preset,auto=false}){
    const store={...(preset?{"tbc-admin-code-len":preset}:{})};
    const el={value:code};
    const calls=[];
    const doLogin=new Function("$","api","deviceId","showPanel","msg",
      "localStorage","let loggingIn=false;"+loginSrc[0]+"\nreturn doLogin;")(
      id=>{assert.strictEqual(id,"owner-code");return el;},
      async body=>{calls.push(body);
        if(!apiOk)throw new Error("Wrong PIN");
        return {ok:true,token:"tok-test"};},
      "device-test",()=>{},()=>{},
      {getItem:k=>store[k]??null,setItem:(k,v)=>{store[k]=String(v);},
       removeItem:k=>{delete store[k];}});
    await doLogin(auto);
    return {store,calls,el};
  }
  const ok6=await runLogin({code:"123456",apiOk:true});
  assert.deepStrictEqual(ok6.calls,
    [{action:"login",code:"123456",deviceId:"device-test"}],
    "login sends the exact typed code");
  assert.strictEqual(ok6.store["tbc-admin-code-len"],"6",
    "successful 6-digit login stores length 6 exactly (not 5 or 7)");
  const ok8=await runLogin({code:"12345678",apiOk:true,preset:"6"});
  assert.strictEqual(ok8.store["tbc-admin-code-len"],"8",
    "successful 8-digit login overwrites stored length to 8");
  const bad=await runLogin({code:"7654321",apiOk:false,preset:"6"});
  assert.strictEqual(bad.store["tbc-admin-code-len"],"6",
    "wrong-PIN login does not overwrite the stored length");
  const badAuto=await runLogin({code:"123456",apiOk:false,preset:"6",auto:true});
  assert.strictEqual(badAuto.store["tbc-admin-code-len"],undefined,
    "failed auto-submit at stored length forgets the stale length");
  const badFresh=await runLogin({code:"7654321",apiOk:false});
  assert.strictEqual(badFresh.store["tbc-admin-code-len"],undefined,
    "wrong-PIN first login stores no length");
  // Feed the stored value back: instant at exactly that many digits,
  // pause-only one digit short.
  const storedLen=+ok6.store["tbc-admin-code-len"];
  let h2=harness({value:"12345",knownLen:storedLen});
  h2.schedule();
  assert.strictEqual(h2.logins,0,"one digit short of stored length: no instant");
  assert.strictEqual(h2.pending.length,1,"pause fallback armed");
  h2.el.value="123456";h2.schedule();
  assert.strictEqual(h2.logins,1,"stored length reached: instant submit");
  assert.strictEqual(h2.pending.length,0);
  // PIN-change write: same exact-length rule.
  const changeSrc=admin.match(
    /\$\("change-code"\)\.onclick=guard\(\$\("change-code"\),async\(\)=>[\s\S]*?\n\}\);/);
  assert.ok(changeSrc,"change-code handler extractable");
  const store2={"tbc-admin-code-len":"6"};
  const els={"new-owner-code":{value:"1234567"},
    "new-owner-code-confirm":{value:"1234567"},"change-code":{}};
  const apiCalls=[];
  new Function("$","guard","api","alert","localStorage","confirm","lockPanel",changeSrc[0])(
    id=>{assert.ok(els[id],"unexpected id "+id);return els[id];},
    (el,fn)=>fn,
    async body=>{apiCalls.push(body);return {ok:true};},
    ()=>{},
    {getItem:k=>store2[k]??null,setItem:(k,v)=>{store2[k]=String(v);}},()=>true,()=>{});
  await els["change-code"].onclick();
  assert.deepStrictEqual(apiCalls,[{action:"change-code",newCode:"1234567"}]);
  assert.strictEqual(store2["tbc-admin-code-len"],"7",
    "PIN change stores the new length 7 exactly");
}

// Close button halved, moved down from the top edge (safe-area + 24px), easy tap target.
assert.match(index,/padding:calc\(max\(12px,env\(safe-area-inset-top\)\) \+ 24px\) 16px 12px/);
assert.match(index,/id="admin-close"[^>]*padding:5px 9px;font-weight:800;font-size:8px;min-width:64px;min-height:32px">Close ✕/);
assert.doesNotMatch(index,/padding:10px 18px;font-weight:800;font-size:16px">Close/);

console.log("pin-instant.test.mjs: all assertions passed");
