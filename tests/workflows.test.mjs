// Workflow lint + repo-wide test guards.
// 139 CI runs tests · 141 strict asserts only · 162/163/164 workflow
// hardening · 166 success log only at true end · 167 no hardcoded
// production identifiers in tests.
import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {ownerPhone,ownerLocal,paymentAccount,siteDomain} from "./helpers.test.mjs";

const wf=name=>readFileSync(
  new URL("../.github/workflows/"+name,import.meta.url),"utf8");

// 139: CI on push to main + PRs runs every test file.
const ci=wf("tests.yml");
assert.match(ci,/^on:/m);
assert.match(ci,/push:\s*\n\s+branches: \[main\]/,"CI runs on push to main");
assert.match(ci,/pull_request:/,"CI runs on pull requests");
assert.match(ci,/tests\/\*\.test\.mjs/,"CI runs the whole test suite");
assert.match(ci,/actions\/checkout@/);
assert.match(ci,/node-version: (2[2-9]|[3-9]\d)/,"Node new enough for node:sqlite");
assert.match(ci,/permissions:\s*\n\s+contents: read/,"least-privilege token");
assert.match(ci,/timeout-minutes: \d+/,"CI job has a timeout");
assert.match(ci,/concurrency:/,"CI runs do not pile up");

// 162: notify tick hardening.
const notify=wf("notify-engine.yml");
assert.match(notify,/permissions: \{\}/,"notify needs no token permissions");
assert.match(notify,/concurrency:[\s\S]*?cancel-in-progress: false/,
  "notify ticks never overlap and are not cancelled mid-send");
assert.match(notify,/timeout-minutes: [1-9]\b/,"notify job timeout is minutes, not 6h");
assert.match(notify,/curl [^\n]*--max-time \d+/,"curl has a max time");
assert.match(notify,/--connect-timeout \d+/);
assert.match(notify,/--retry [1-9]/,"transient failure is retried");
assert.match(notify,/cron: "\*\/15 \* \* \* \*"/,"15-minute tick kept");

// 163+164: admin-key sync rotation, redeploy, preview isolation.
const sync=wf("sync-admin-key.yml");
assert.match(sync,/workflow_dispatch:/,"manual rotation trigger exists");
assert.match(sync,/ROTATION PROCEDURE/,"rotation procedure documented in workflow");
assert.match(sync,/permissions: \{\}/,"sync needs no token permissions");
assert.match(sync,/concurrency:[\s\S]*?cancel-in-progress: false/,
  "syncs queue instead of racing (older cannot overwrite newer)");
assert.match(sync,/timeout-minutes: \d+/,"sync job has a timeout");
assert.match(sync,/urlopen\(req,timeout=30\)/,"every API call has a timeout");
assert.match(sync,/preview_dummy="preview-disabled-"\+secrets\.token_hex/,
  "preview gets a random throwaway PIN, never the real one");
const previewBlock=sync.match(/"preview":\{"env_vars":\{"ADMIN_KEY":\s*\n?\s*\{"type":"secret_text","value":([^}]+)\}/);
assert.ok(previewBlock,"preview ADMIN_KEY block found");
assert.strictEqual(previewBlock[1].trim(),"preview_dummy",
  "preview value is the dummy, not the production secret");
assert.match(sync,/deployments\/\{latest\['id'\]\}\/retry/,
  "production is redeployed after sync so the new PIN goes live");
assert.match(sync,/Redeploy verified/,"redeploy success is verified, not assumed");
assert.match(sync,/env vars lost in sync/,"other env vars/bindings proven preserved");
assert.doesNotMatch(sync,/print\([^)]*environ/,
  "secret value is never printed");

// Guards over every test file.
const testFiles=readdirSync(new URL(".",import.meta.url))
  .filter(f=>f.endsWith(".test.mjs")).sort();
assert.ok(testFiles.length>=13,"test suite present: "+testFiles.join(","));
const bannedEqual=new RegExp("assert\\."+"(equal|deepEqual)\\(");
const bannedImport=new RegExp("from \"node:assert\"");
const secrets=[ownerPhone(),ownerPhone().slice(1),ownerLocal(),
  paymentAccount(),siteDomain()];
for(const f of testFiles){
  const src=readFileSync(new URL(f,import.meta.url),"utf8");
  // 141: strict assertions only.
  assert.doesNotMatch(src,bannedEqual,f+": coercive assert banned, use strictEqual");
  assert.doesNotMatch(src,bannedImport,f+": import node:assert/strict");
  // 167: no production identifier literals (derived at runtime instead).
  for(const secret of secrets)
    assert.ok(!src.includes(secret),
      f+": hardcoded production identifier found (derive it, issue 167)");
  // 166: exactly one success log, as the last non-empty line, so a
  // late failure can never print "all pass" first.
  const logs=[...src.matchAll(/console\.log\(/g)];
  assert.strictEqual(logs.length,1,f+": exactly one success log");
  const lines=src.trimEnd().split("\n");
  assert.match(lines[lines.length-1],/console\.log\(/,
    f+": success log is the final line");
}
console.log("workflows.test.mjs OK");
