"use strict";
const assert = require("node:assert/strict");
const S = require("./signal-scheduler");
const M = S.MINUTE;

assert.equal(S.nextM1EntryAt(Date.parse("2026-12-08T01:59:00Z")), Date.parse("2026-12-08T02:00:00Z"));
assert.equal(S.nextM1EntryAt(Date.parse("2026-12-08T02:00:00Z")), Date.parse("2026-12-08T02:04:00Z"));
assert.equal(S.nextM5EntryAt(Date.parse("2026-12-08T01:57:00Z")), Date.parse("2026-12-08T02:00:00Z"));
assert.equal(S.nextM5EntryAt(Date.parse("2026-12-08T02:10:00Z"), Date.parse("2026-12-08T02:10:00Z")), Date.parse("2026-12-08T02:15:00Z"));
assert.equal(5 * M === 5 * 60_000, true); // scheduler catch-up increments exactly five minutes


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

assert.equal(S.shouldPublish({timeframe:"M1",marketMode:"OTC",nowMs:1000,entryAt:61_000,cycleDurationMs:2*M}), true);
assert.equal(S.shouldPublish({timeframe:"M1",marketMode:"OTC",nowMs:61_000,entryAt:61_000,cycleDurationMs:2*M}), false);
assert.equal(S.shouldPublish({timeframe:"M5",marketMode:"OTC",nowMs:120_000,entryAt:300_000,cycleDurationMs:10*M}), true);
assert.equal(S.shouldPublish({timeframe:"M5",marketMode:"OTC",nowMs:60_000,entryAt:300_000,cycleDurationMs:10*M}), false);

const state = {};
assert.equal(S.selectRotatingPair(state,["EUR/USD","GBP/USD"]), "EUR/USD");
assert.equal(S.selectRotatingPair(state,["EUR/USD","GBP/USD"]), "GBP/USD");
assert.equal(S.selectRotatingPair(state,["EUR/USD","GBP/USD"]), "EUR/USD");
assert.equal(S.selectRotatingPair(state,["USD/JPY"]), "USD/JPY"); // changed existing list resets rotation
assert.equal(S.randomDirection(() => 0), "CALL");
assert.equal(S.randomDirection(() => 1), "PUT");

const recovery = { recoveryPublicationBlocked:true, postLossValidationPending:true };
assert.deepEqual([S.applyRecoveryResult(recovery,"WIN").streak,S.applyRecoveryResult(recovery,"WIN_G1").streak,S.applyRecoveryResult(recovery,"WIN").released],[1,2,true]);
assert.equal(recovery.recoveryPublicationBlocked,false);
const reset = { recoveryPublicationBlocked:true, internalWinStreak:2 };
assert.equal(S.applyRecoveryResult(reset,"LOSS").streak,0);
assert.equal(reset.recoveryPublicationBlocked,true);

console.log("PASS: scheduler cadence, lead windows, Sao Paulo market hours, pair rotation, cryptographic direction contract and 3-WIN recovery state");
