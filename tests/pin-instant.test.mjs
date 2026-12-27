// Proves VCF admin PIN auto-submit: sent on the last digit of the length the
// server gives (6, or 8 before the owner chose the new PIN), never earlier,
// and the top Close button is half its old size (10px/18px/16px -> 5/9/8).
// Issue 149: the harness is strict — a wrong element id or storage key
// in production code throws here instead of silently passing.
import assert from "node:assert/strict";
import {readPage} from "./helpers.test.mjs";

const admin=readPage("admin-panel.html");
const index=readPage("index.html");

// Extract the real scheduler code from the page and run it with stubs.
// Owner 2026-12-27: the PIN is 6 digits; 8 only until the owner has chosen it.
// The SERVER says which; the phone keeps no length.
const chunk=admin.match(/\/\/ PIN-AUTO-BEGIN([\s\S]*?)\/\/ PIN-AUTO-END/)[1];
function harness(length){
  let logins=0;const el={value:"",maxLength:8};
  const {schedule,set}=new Function("$","doLogin","localStorage","setTimeout",
    chunk+"\nreturn {schedule:schedulePinAutoSubmit,set:setPinLength};")(
    id=>{if(id!=="owner-code")throw new Error("unexpected selector: "+id);return el;},
    ()=>{logins++;},null,()=>{throw new Error("no typing pause may ever submit");});
  if(length)set(length);
  return {schedule,el,get logins(){return logins;}};
}
for(const length of [0,6,8]){
  const h=harness(length);
  assert.strictEqual(h.el.maxLength,length||8,"box takes exactly the PIN length");
  for(let n=1;n<=8;n++){h.el.value="98765432".slice(0,n);h.schedule();
    if(length&&n===length){assert.strictEqual(h.logins,1,"sent on the last digit");break;}
    assert.strictEqual(h.logins,0,`${n} digits with length ${length} must wait`);}
}
assert.doesNotMatch(chunk,/localStorage|setTimeout/,"no saved length, no timer");
assert.match(admin,/api\(\{action:"pin-length"\}\)\.then\(j=>\{setPinLength\(j\.length\);\}\)/);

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

// The change form: exactly 6 digits, typed twice, sent once.
{
  const changeSrc=admin.match(
    /\$\("change-code"\)\.onclick=guard\(\$\("change-code"\),async\(\)=>[\s\S]*?\n\}\);/);
  assert.ok(changeSrc,"change-code handler extractable");
  const run=async(a,b=a)=>{
    const els={"new-owner-code":{value:a},"new-owner-code-confirm":{value:b},"change-code":{}},calls=[];let length=8;
    new Function("$","guard","api","alert","localStorage","confirm","lockPanel","setPinLength",changeSrc[0])(
      id=>{assert.ok(els[id],"unexpected id "+id);return els[id];},(el,fn)=>fn,
      async body=>{calls.push(body);return {ok:true};},()=>{},{getItem:()=>null,setItem(){}},()=>true,()=>{},n=>{length=n;});
    let error="";try{await els["change-code"].onclick();}catch(e){error=e.message;}
    return {calls,error,length};
  };
  let c=await run("482913");
  assert.deepStrictEqual(c.calls,[{action:"change-code",newCode:"482913"}]);assert.strictEqual(c.length,6);
  for(const [a,b] of [["48291"],["4829137"],["48291370"],["abcdef"],["482913","482914"]]){
    c=await run(a,b);assert.deepStrictEqual(c.calls,[],a+" must not be sent");assert.ok(c.error);}
}

// Close button halved, moved down from the top edge (safe-area + 24px), easy tap target.
assert.match(index,/padding:calc\(max\(12px,env\(safe-area-inset-top\)\) \+ 24px\) 16px 12px/);
assert.match(index,/id="admin-close"[^>]*padding:5px 9px;font-weight:800;font-size:8px;min-width:64px;min-height:32px">Close ✕/);
assert.doesNotMatch(index,/padding:10px 18px;font-weight:800;font-size:16px">Close/);

console.log("pin-instant.test.mjs: all assertions passed");
