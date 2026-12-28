// Diana 2026-12-28: free Mon & Thu 8pm-8am Lagos, legacy open before
// Mon 2026-12-28 20:00 Lagos, Premium never gated (gate is free-only).
import assert from "node:assert/strict";
import {freeDropState,SETTING_DEFAULTS,OPENED_AT} from "../functions/api/settings.js";
import {dropTimes} from "../functions/api/contacts.js";
let n=0; const ok=(c,m)=>{assert.ok(c,m);n++;};
ok(SETTING_DEFAULTS.dropDays==="1,4","default Mon/Thu");
ok(OPENED_AT instanceof Date,"live OPENED_AT preserved");
const S={dropDays:"1,4",dropHourLagos:20};
const at=s=>freeDropState(S,new Date(s)).open;
// Lagos = UTC+1: Mon 20:00 Lagos = 19:00Z
ok(at("2026-12-28T18:59:00Z"),"Mon 19:59 Lagos legacy open");
ok(at("2026-12-28T19:00:00Z"),"Mon 20:00 open");
ok(at("2026-12-28T23:30:00Z"),"Tue 00:30 Lagos open");
ok(at("2026-12-29T06:59:00Z"),"Tue 07:59 open");
ok(!at("2026-12-29T07:00:00Z"),"Tue 08:00 locked");
ok(!at("2026-12-30T19:00:00Z"),"Wed 20:00 locked");
ok(at("2026-12-31T19:00:00Z"),"Thu 20:00 open");
ok(at("2027-01-01T06:59:00Z"),"Fri 07:59 open");
ok(!at("2027-01-01T07:00:00Z"),"Fri 08:00 locked");
ok(!at("2027-01-02T19:00:00Z"),"Sat locked");
ok(!at("2027-01-03T19:00:00Z"),"Sun locked");
ok(at("2027-01-04T19:00:00Z"),"next Mon open");
const {next}=dropTimes(new Date("2026-12-29T12:00:00Z"));
ok(next.toISOString()==="2026-12-31T19:00:00.000Z","contacts dropTimes next Thu");
console.log("drop-schedule: "+n+" checks pass");
