"use strict";
const assert = require("node:assert/strict");
const S = require("./signal-scheduler");
const M = S.MINUTE;

assert.equal(S.nextM1EntryAt(Date.parse("2026-12-08T01:59:00Z")), Date.parse("2026-12-08T02:00:00Z"));
assert.equal(S.nextM1EntryAt(Date.parse("2026-12-08T02:00:00Z")), Date.parse("2026-12-08T02:04:00Z"));
assert.equal(S.nextM1EntryAt(Date.parse("2026-12-08T02:03:20Z")), Date.parse("2026-12-08T02:04:00Z")); // exactly 40s remains
assert.equal(S.nextM1EntryAt(Date.parse("2026-12-08T02:03:21Z")), Date.parse("2026-12-08T02:08:00Z")); // under 40s: skip slot
assert.equal(S.minimumPublicationLeadMs("M1"), 40_000);
assert.equal(S.minimumPublicationLeadMs("M5"), 3*M);
assert.equal(S.nextM5EntryAt(Date.parse("2026-12-08T01:57:00Z")), Date.parse("2026-12-08T02:00:00Z"));
assert.equal(S.nextM5EntryAt(Date.parse("2026-12-08T02:10:00Z"), Date.parse("2026-12-08T02:10:00Z")), Date.parse("2026-12-08T02:15:00Z"));
assert.equal(S.cadenceStep("M1"), 4*M);
assert.equal(S.cadenceStep("M5"), 5*M);


const at = value => Date.parse(value);
assert.equal(S.marketWindow(at("2026-12-07T16:59:00-03:00"), 0), true); // Monday before close
assert.equal(S.marketWindow(at("2026-12-07T17:00:00-03:00"), 0), false);
assert.equal(S.marketWindow(at("2026-12-07T22:00:00-03:00"), 0), true);
assert.equal(S.marketWindow(at("2026-12-11T16:55:00-03:00"), 10*M), false); // Friday cycle crosses 17:00
assert.equal(S.marketWindow(at("2026-12-07T16:59:00-03:00"), 2*M), false); // M1 direct + G1 may not cross 17:00
assert.equal(S.marketWindow(at("2026-12-07T16:50:00-03:00"), 10*M), true); // M5 cycle ends exactly at 17:00
assert.equal(S.marketWindow(at("2026-12-07T16:55:00-03:00"), 10*M), false); // M5 cycle would cross 17:00
assert.equal(S.marketWindow(at("2026-12-11T16:50:00-03:00"), 10*M), true); // Friday cycle can finish exactly at close
assert.equal(S.marketWindow(at("2026-12-11T16:55:00-03:00"), 10*M), false); // Friday cycle may not cross close
assert.equal(S.marketWindow(at("2026-12-11T17:00:00-03:00"), 0), false);
assert.equal(S.marketWindow(at("2026-12-11T22:00:00-03:00"), 0), false); // Friday stays closed
assert.equal(S.marketWindow(at("2026-12-12T12:00:00-03:00"), 0), false);
assert.equal(S.marketWindow(at("2026-12-13T21:59:00-03:00"), 0), false);
assert.equal(S.marketWindow(at("2026-12-13T22:00:00-03:00"), 0), true);

assert.equal(S.shouldPublish({timeframe:"M1",marketMode:"OTC",nowMs:21_000,entryAt:61_000,cycleDurationMs:2*M}), true); // exactly 40s
assert.equal(S.shouldPublish({timeframe:"M1",marketMode:"OTC",nowMs:21_001,entryAt:61_000,cycleDurationMs:2*M}), false); // 39.999s
assert.equal(S.hasMinimumPublicationLead({timeframe:"M5",nowMs:120_000,entryAt:300_000}), true);
assert.equal(S.hasMinimumPublicationLead({timeframe:"M5",nowMs:120_001,entryAt:300_000}), false);
assert.equal(S.shouldPublish({timeframe:"M1",marketMode:"OTC",nowMs:61_000,entryAt:61_000,cycleDurationMs:2*M}), false);
assert.equal(S.shouldPublish({timeframe:"M5",marketMode:"OTC",nowMs:120_000,entryAt:300_000,cycleDurationMs:10*M}), true);
assert.equal(S.shouldPublish({timeframe:"M5",marketMode:"OTC",nowMs:60_000,entryAt:300_000,cycleDurationMs:10*M}), true); // 4min ahead also satisfies minimum

const state = {};
assert.equal(S.selectRotatingPair(state,["EUR/USD","GBP/USD"]), "EUR/USD");
assert.equal(S.selectRotatingPair(state,["EUR/USD","GBP/USD"]), "GBP/USD");
assert.equal(S.selectRotatingPair(state,["EUR/USD","GBP/USD"]), "EUR/USD");
assert.equal(S.selectRotatingPair(state,["USD/JPY"]), "USD/JPY"); // changed existing list resets rotation
assert.equal(S.randomDirection(() => 0), "CALL");
assert.equal(S.randomDirection(() => 1), "PUT");

const recovery = { recoveryPublicationBlocked:true, postLossValidationPending:true };
assert.deepEqual(S.applyRecoveryResult(recovery,"WIN"),{released:true,streak:1});
assert.equal(recovery.recoveryPublicationBlocked,false);
assert.equal(recovery.postLossValidationPending,false);
assert.equal(recovery.internalWinStreak,0);
const recoveryG1 = { recoveryPublicationBlocked:true, postLossValidationPending:true };
assert.deepEqual(S.applyRecoveryResult(recoveryG1,"WIN_G1"),{released:true,streak:1});
assert.equal(recoveryG1.recoveryPublicationBlocked,false);
const reset = { recoveryPublicationBlocked:true, postLossValidationPending:true, internalWinStreak:2 };
assert.deepEqual(S.applyRecoveryResult(reset,"LOSS"),{released:false,streak:0});
assert.equal(reset.recoveryPublicationBlocked,true);
assert.equal(reset.postLossValidationPending,true);
const draw = { recoveryPublicationBlocked:true, postLossValidationPending:true, internalWinStreak:1 };
assert.deepEqual(S.applyRecoveryResult(draw,"DRAW"),{released:false,streak:0});
assert.equal(draw.recoveryPublicationBlocked,true);

console.log("PASS: scheduler cadence, lead windows, Sao Paulo market hours, pair rotation, cryptographic direction contract and one-WIN recovery state");
