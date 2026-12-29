// Workflow structure guards + repo-wide test guards.
// Round-2 issues 150/151: workflows are PARSED as YAML and exact
// values asserted (failure propagation, endpoint URL, secret header
// and sources, timeout ceilings, SHA-pinned actions, Node >=24);
// the suite guard pins the exact test-file list, bans coercive
// asserts in every spelling, scans for production-identifier
// fragments, and floors the total assertion count.
import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {ownerPhone,ownerLocal,ownerEmail,paymentAccount,siteDomain}
  from "./helpers.test.mjs";

// ---- Minimal YAML subset parser (maps, lists, block scalars) ----
function parseYaml(text){
  const lines=text.split("\n");
  let i=0;
  const indentOf=l=>l.match(/^ */)[0].length;
  function scalar(v){
    v=v.trim();
    if(v==="{}")return {};
    if(v==="[]")return [];
    if(v.startsWith("[")&&v.endsWith("]"))
      return v.slice(1,-1).split(",").map(x=>scalar(x)).filter(x=>x!=="");
    if(/^".*"$/.test(v)||/^'.*'$/.test(v)){
      try{return JSON.parse(v.replace(/^'/,'"').replace(/'$/,'"'));}
      catch{return v.slice(1,-1);}
    }
    if(v==="true")return true;
    if(v==="false")return false;
    if(/^-?\d+$/.test(v))return Number(v);
    return v;
  }
  function parseBlock(minIndent){
    // Skip blank/comment lines.
    while(i<lines.length&&(/^\s*$/.test(lines[i])
        ||/^\s*#/.test(lines[i])))i++;
    if(i>=lines.length)return null;
    const indent=indentOf(lines[i]);
    if(indent<minIndent)return null;
    if(lines[i].slice(indent).startsWith("- ")){
      const list=[];
      while(i<lines.length){
        while(i<lines.length&&(/^\s*$/.test(lines[i])
            ||/^\s*#/.test(lines[i])))i++;
        if(i>=lines.length||indentOf(lines[i])!==indent
            ||!lines[i].slice(indent).startsWith("- "))break;
        const rest=lines[i].slice(indent+2);
        if(rest.includes(": ")||rest.endsWith(":")){
          // Inline first key of a map item: rewrite as a map line.
          lines[i]=" ".repeat(indent+2)+rest;
          list.push(parseBlock(indent+2));
        }else{
          list.push(scalar(rest));i++;
        }
      }
      return list;
    }
    const map={};
    while(i<lines.length){
      while(i<lines.length&&(/^\s*$/.test(lines[i])
          ||/^\s*#/.test(lines[i])))i++;
      if(i>=lines.length||indentOf(lines[i])!==indent)break;
      const line=lines[i].slice(indent);
      const km=line.match(/^([^:]+):(?:\s+(.*))?$/);
      assert.ok(km,"YAML line parses: "+line);
      const key=km[1].trim(),rest=(km[2]||"").trim();
      i++;
      if(rest==="|"||rest==="|-"||rest===">"||rest===">-"){
        const block=[];
        let blockIndent=null;
        while(i<lines.length){
          if(/^\s*$/.test(lines[i])){block.push("");i++;continue;}
          const ind=indentOf(lines[i]);
          if(blockIndent===null)blockIndent=ind;
          if(ind<blockIndent)break;
          block.push(lines[i].slice(blockIndent));i++;
        }
        while(block.length&&block[block.length-1]==="")block.pop();
        map[key]=block.join("\n")+"\n";
      }else if(rest===""){
        map[key]=parseBlock(indent+1);
      }else{
        // Strip a trailing comment outside quotes/expressions.
        map[key]=scalar(rest.replace(/\s+#\s.*$/,""));
      }
    }
    return map;
  }
  return parseBlock(0);
}
const wf=name=>readFileSync(
  new URL("../.github/workflows/"+name,import.meta.url),"utf8");
const stepsOf=doc=>Object.values(doc.jobs).flatMap(j=>j.steps||[]);
const runOf=(doc,needle)=>{
  const step=stepsOf(doc).find(s=>s.run&&s.run.includes(needle));
  assert.ok(step,"workflow step containing "+needle);
  return step;
};

// ---- tests.yml (150 + 154) ----
{
  const raw=wf("tests.yml"),doc=parseYaml(raw);
  assert.deepStrictEqual(doc.on.push.branches,["main"],
    "CI runs on push to main exactly");
  assert.ok("pull_request" in doc.on,"CI runs on pull requests");
  assert.deepStrictEqual(doc.permissions,{contents:"read"},
    "least-privilege token exact");
  const job=doc.jobs.test;
  assert.strictEqual(job["runs-on"],"ubuntu-latest");
  assert.ok(job["timeout-minutes"]>=1&&job["timeout-minutes"]<=10,
    "CI timeout ceiling 10, got "+job["timeout-minutes"]);
  const uses=stepsOf(doc).filter(s=>s.uses).map(s=>s.uses);
  assert.strictEqual(uses.length,2,"exactly checkout + setup-node actions");
  for(const u of uses)
    assert.match(u,/^actions\/(checkout|setup-node)@[0-9a-f]{40}$/,
      "action pinned by full SHA, not a mutable tag: "+u);
  const checkout=stepsOf(doc).find(s=>s.uses?.startsWith("actions/checkout@"));
  assert.strictEqual(checkout.with["persist-credentials"],false,
    "checkout credentials are not persisted");
  const setupNode=stepsOf(doc).find(s=>s.uses?.startsWith("actions/setup-node@"));
  assert.ok(Number(setupNode.with["node-version"])>=24,
    "Node >=24 (node:sqlite unflagged), got "+setupNode.with["node-version"]);
  const syntax=runOf(doc,"node --check").run;
  assert.match(syntax,/functions\/api\/\*\.js/);
  assert.match(syntax,/sw\.js/);
  const inline=runOf(doc,"inline scripts syntax-checked").run;
  for(const page of ["index.html","profile.html","admin-panel.html",
      "owner.html","admin.html"])
    assert.ok(inline.includes('"'+page+'"'),
      "inline syntax check covers "+page);
  assert.match(inline,/vm\.Script/,"inline scripts are really parsed");
  assert.match(inline,/process\.exit\(1\)/,
    "inline syntax failure fails the job");
  const suite=runOf(doc,"tests/*.test.mjs").run;
  assert.match(suite,/fail=0/);
  assert.match(suite,/node "\$f" \|\| fail=1/,
    "test loop records failure per file");
  assert.match(suite,/exit \$fail/,"test loop propagates failure");
  assert.doesNotMatch(suite,/\|\|\s*true/,
    "test loop never swallows failure with || true");
  assert.match(raw,/DEPLOY GATE/,
    "deploy-gate settings documented in the workflow");
}

// ---- notify-engine.yml (150 + 153) ----
{
  const doc=parseYaml(wf("notify-engine.yml"));
  assert.deepStrictEqual(doc.permissions,{},"notify needs no token permissions");
  assert.strictEqual(doc.concurrency["cancel-in-progress"],false,
    "notify ticks never overlap and are not cancelled mid-send");
  assert.deepStrictEqual(doc.on.schedule,[{cron:"*/15 * * * *"}],
    "15-minute tick exact");
  const job=doc.jobs.tick;
  assert.ok(job["timeout-minutes"]>=1&&job["timeout-minutes"]<=5,
    "notify timeout ceiling 5, got "+job["timeout-minutes"]);
  const step=runOf(doc,"notify-cron");
  assert.strictEqual(step.env.SEND_SECRET,"${{ secrets.PUSH_SEND_SECRET }}",
    "notify secret source exact");
  const run=step.run;
  assert.ok(run.includes(
    "https://"+siteDomain()+"/api/notify-cron"),
    "notify endpoint URL exact on the site domain");
  assert.match(run,/-H "x-send-secret: \$SEND_SECRET"/,
    "notify secret header name exact");
  assert.match(run,/--connect-timeout 10/);
  assert.match(run,/--max-time 30/);
  assert.doesNotMatch(run,/--retry-all-errors/,
    "permanent errors are not retried");
  assert.match(run,/429\|5\*\|000\)/,
    "retries only transient statuses (429/5xx/network)");
  assert.match(run,/body\.get\("ok"\) is not True or errors/,
    "job fails when tick body reports ok!=true or errors non-empty");
  assert.match(run,/sys\.exit\(1\)/);
  const report=stepsOf(doc).find(s=>s.if==="failure()");
  assert.ok(report,"failure-report step exists");
}

// ---- sync-admin-key.yml (150 + 152) ----
{
  const doc=parseYaml(wf("sync-admin-key.yml"));
  assert.deepStrictEqual(doc.permissions,{},"sync needs no token permissions");
  assert.strictEqual(doc.concurrency["cancel-in-progress"],false,
    "syncs queue instead of racing");
  assert.ok("workflow_dispatch" in doc.on,"manual rotation trigger exists");
  assert.ok(!("push" in doc.on),"the PIN is only changed by hand");
  const job=doc.jobs.sync;
  assert.ok(job["timeout-minutes"]>=1&&job["timeout-minutes"]<=10,
    "sync timeout ceiling 10, got "+job["timeout-minutes"]);
  const step=runOf(doc,"deployment_configs");
  assert.strictEqual(step.env.CF_TOKEN,"${{ secrets.CLOUDFLARE_API_TOKEN }}");
  assert.strictEqual(step.env.CF_ACCOUNT,"${{ secrets.CLOUDFLARE_ACCOUNT_ID }}");
  assert.strictEqual(step.env.ADMIN_KEY,"${{ secrets.ADMIN_KEY }}",
    "sync secret source exact");
  assert.strictEqual(step.env.EXPECTED_SHA,"${{ github.sha }}",
    "sync verifies against the current main commit");
  const run=step.run;
  assert.match(run,/urlopen\(req,timeout=30\)/,"every API call has a timeout");
  assert.match(run,/"production":\{"env_vars":\{"ADMIN_KEY":\s*\n?\s*\{"type":"secret_text","value":os\.environ\["ADMIN_KEY"\]\}\}/,
    "production value is the real ADMIN_KEY secret");
  assert.match(run,/preview_dummy="preview-disabled-"\+secrets\.token_hex/,
    "preview gets a random throwaway PIN, never the real one");
  const previewBlock=run.match(
    /"preview":\{"env_vars":\{"ADMIN_KEY":\s*\n?\s*\{"type":"secret_text","value":([^}]+)\}/);
  assert.ok(previewBlock,"preview ADMIN_KEY block found");
  assert.strictEqual(previewBlock[1].trim(),"preview_dummy",
    "preview value is the dummy, not the production secret");
  assert.match(run,/configs_without_admin_key/,
    "full deployment_configs snapshot compared, not env names only");
  assert.match(run,/assert after==before/,
    "any binding/config change beyond ADMIN_KEY fails the sync");
  assert.match(run,/prod\.sort\(key=lambda d:d\.get\("created_on"\)/,
    "latest production deployment chosen by created_on, not list order");
  assert.match(run,/latest_stage.*deploy.*success|\(d\.get\("latest_stage"\) or \{\}\)\.get\("status"\)=="success"/,
    "only successful deployments are redeploy targets");
  assert.match(run,/commit_of\(latest\)!=expected_sha/,
    "redeploy target commit must match current main");
  assert.match(run,/deployments\/\{latest\['id'\]\}\/retry/,
    "production is redeployed after sync");
  assert.ok(run.includes("https://"+siteDomain()),
    "site probe targets the real site domain");
  assert.match(run,/PIN probe verified/,
    "new PIN acceptance is probed, not assumed");
  assert.doesNotMatch(run,/print\([^)]*environ/,
    "secret value is never printed");
}

// ---- Suite guard (151) ----
const EXPECTED_TEST_FILES=[
  "admin.test.mjs","after-me.test.mjs","android-app.test.mjs","app-first.test.mjs","audit.test.mjs","auto-messages.test.mjs","dark-mode.test.mjs","drop-schedule.test.mjs","helpers.test.mjs","lighter.test.mjs","login.test.mjs","member.test.mjs","names.test.mjs",
  "new-count.test.mjs","notifications-auto.test.mjs","notify.test.mjs","owner-link.test.mjs","owner-review.test.mjs",
  "page-rules.test.mjs","page-size.test.mjs","pin-instant.test.mjs","profile.test.mjs",
  "refresh-on-open.test.mjs","reject.test.mjs",
  "reviews.test.mjs","save-reminder.test.mjs","security.test.mjs","server-rules.test.mjs","sponsored.test.mjs",
  "task-check.test.mjs","task.test.mjs","two-at-once.test.mjs","verified.test.mjs","video.test.mjs","workflows.test.mjs"];
const testFiles=readdirSync(new URL(".",import.meta.url))
  .filter(f=>f.endsWith(".test.mjs")).sort();
assert.deepStrictEqual(testFiles,EXPECTED_TEST_FILES,
  "exact test-file list (deleting/renaming a test fails here)");
// Coercive asserts in every spelling: dot, bracket, spaced, aliased
// import of the non-strict module.
const bannedCoercive=new RegExp(
  "assert\\s*(?:\\.\\s*(?:equal|deepEqual)\\b"
  +"|\\[\\s*[\"'`]\\s*(?:equal|deepEqual)\\s*[\"'`]\\s*\\])\\s*\\(");
const bannedImport=/from\s+["']node:assert["']|require\(\s*["'](?:node:)?assert["']\s*\)/;
// Production identifiers, including split/concatenated/reformatted
// fragments: normalise away separators/quotes/plus signs, then search.
const identifiers=[ownerPhone(),ownerPhone().slice(1),ownerLocal(),
  paymentAccount(),siteDomain(),ownerEmail()];
const fragments=identifiers.map(id=>id.replace(/[^0-9a-z]/gi,"").toLowerCase());
let totalAsserts=0;
for(const f of testFiles){
  const src=readFileSync(new URL(f,import.meta.url),"utf8");
  assert.doesNotMatch(src,bannedCoercive,
    f+": coercive assert banned in every spelling, use strictEqual");
  assert.doesNotMatch(src,bannedImport,f+": import node:assert/strict");
  const normalised=src.replace(/[^0-9a-z]/gi,"").toLowerCase();
  for(let i=0;i<identifiers.length;i++){
    assert.ok(!src.includes(identifiers[i]),
      f+": hardcoded production identifier found (derive it)");
    assert.ok(!normalised.includes(fragments[i]),
      f+": production identifier fragment (split/reformatted) found");
  }
  totalAsserts+=(src.match(/assert\./g)||[]).length;
  const logs=[...src.matchAll(/console\.log\(/g)];
  assert.strictEqual(logs.length,1,f+": exactly one success log");
  const lines=src.trimEnd().split("\n");
  assert.match(lines[lines.length-1],/console\.log\(/,
    f+": success log is the final line");
}
// Assertion-count floor: coverage cannot silently shrink. Raise this
// deliberately when tests grow; never lower it to make a deletion pass.
const ASSERT_FLOOR=1000;
assert.ok(totalAsserts>=ASSERT_FLOOR,
  "total assertions "+totalAsserts+" below floor "+ASSERT_FLOOR);
console.log("workflows.test.mjs OK");
