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
assert.deepEqual(S.applyRecoveryResult(recovery,"WIN"),{released:false,streak:1,requiredWins:3});
assert.deepEqual(S.applyRecoveryResult(recovery,"WIN_G1"),{released:false,streak:2,requiredWins:3});
assert.deepEqual(S.applyRecoveryResult(recovery,"WIN_DIRECT"),{released:true,streak:3,requiredWins:3});
assert.equal(recovery.recoveryPublicationBlocked,false);
assert.equal(recovery.postLossValidationPending,false);
assert.equal(recovery.internalWinStreak,0);
const reset = { recoveryPublicationBlocked:true, postLossValidationPending:true, internalWinStreak:2 };
assert.deepEqual(S.applyRecoveryResult(reset,"LOSS"),{released:false,streak:0,requiredWins:3});
assert.equal(reset.recoveryPublicationBlocked,true);
assert.equal(reset.postLossValidationPending,true);
const draw = { recoveryPublicationBlocked:true, postLossValidationPending:true, internalWinStreak:2 };
assert.deepEqual(S.applyRecoveryResult(draw,"DRAW"),{released:false,streak:0,requiredWins:3});
assert.equal(draw.recoveryPublicationBlocked,true);

const m5Recovery = { prefs:{timeframe:"M5"}, recoveryPublicationBlocked:true, postLossValidationPending:true };
assert.deepEqual(S.applyRecoveryResult(m5Recovery,"WIN"),{released:true,streak:1,requiredWins:1});
assert.equal(m5Recovery.recoveryPublicationBlocked,false);
assert.equal(m5Recovery.postLossValidationPending,false);
assert.equal(m5Recovery.internalWinStreak,0);
const m5Loss = { prefs:{timeframe:"M5"}, recoveryPublicationBlocked:true, postLossValidationPending:true, internalWinStreak:0 };
assert.deepEqual(S.applyRecoveryResult(m5Loss,"LOSS"),{released:false,streak:0,requiredWins:1});
assert.equal(m5Loss.recoveryPublicationBlocked,true);

const candles = [];
for (let i=0;i<30;i++) {
  const open=100+i, close=open+0.8;
  candles.push({from:i*300000,to:(i+1)*300000,open,close,high:close+0.2,low:open-0.2,confirmed:true});
}
assert.equal(S.analyzeM1Candles(candles,30*300000).candidate.direction,"CALL");
assert.equal(S.analyzeM5Candles(candles,30*300000).candidate.direction,"CALL");
assert.equal(S.analyzeM5Candles(candles.slice(0,29),30*300000).reason,"insufficient_confirmed_candles");
const futureOnly = candles.map(c=>({...c,to:40*300000}));
assert.equal(S.analyzeM5Candles(futureOnly,30*300000).reason,"insufficient_confirmed_candles");
const falling = [];
for(let i=0;i<30;i++){const open=130-i,close=open-0.8;falling.push({from:i*300000,to:(i+1)*300000,open,close,high:open+0.2,low:close-0.2,confirmed:true});}
assert.equal(S.analyzeM1Candles(falling,30*300000).candidate.direction,"PUT");
const conflicting = candles.map((c,i)=>({...c,open:130-i-0.8,close:130-i,high:130-i+0.2,low:130-i-1}));
assert.equal(S.analyzeM5Candles(conflicting,30*300000).candidate,null,
  "downtrend with bullish counter-candles must fail confirmation");

console.log("PASS: scheduler cadence, one-WIN M5 recovery, three-WIN non-M5 recovery and 30-candle M1/M5 price-action analysis");
