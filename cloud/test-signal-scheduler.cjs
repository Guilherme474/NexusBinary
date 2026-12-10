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
for(let i=0;i<100;i++){const open=100+i*.5,close=open+.4;candles.push({from:i*300000,to:(i+1)*300000,open,close,high:close+.05,low:open-.05,confirmed:true});}
const confirmM5=[];
for(let i=0;i<100;i++){const open=100+i*2,close=open+1.8;confirmM5.push({from:i*300000,to:(i+1)*300000,open,close,high:close+.1,low:open-.1,confirmed:true});}
const confirmM15=[];
for(let i=0;i<40;i++){const open=100+i*5,close=open+4.5;confirmM15.push({from:i*900000,to:(i+1)*900000,open,close,high:close+.1,low:open-.1,confirmed:true});}
assert.equal(S.analyzeM1Candles(candles,100*300000,{confirmationRows:confirmM5}).candidate?.direction,"CALL");
assert.equal(S.analyzeM5Candles(candles,100*300000,{confirmationRows:candles}).candidate?.direction,"CALL");
assert.equal(S.analyzeM5Candles(candles.slice(0,79),100*300000,{confirmationRows:candles}).reason,"insufficient_confirmed_candles");
const futureOnly=candles.map(c=>({...c,to:110*300000}));
assert.equal(S.analyzeM5Candles(futureOnly,100*300000,{confirmationRows:candles}).reason,"insufficient_confirmed_candles");
const falling=[];
for(let i=0;i<100;i++){const open=150-i*.5,close=open-.4;falling.push({from:i*300000,to:(i+1)*300000,open,close,high:open+.05,low:close-.05,confirmed:true});}
const fallingConfirm=[];
for(let i=0;i<100;i++){const open=150-i*2,close=open-1.8;fallingConfirm.push({from:i*300000,to:(i+1)*300000,open,close,high:open+.1,low:close-.1,confirmed:true});}
assert.equal(S.analyzeM1Candles(falling,100*300000,{confirmationRows:fallingConfirm}).candidate?.direction,"PUT");
assert.equal(S.analyzeM5Candles(falling,100*300000,{confirmationRows:falling}).candidate?.direction,"PUT");
const conflict=falling.map(c=>({...c,open:c.close-.1,close:c.open+.1,high:c.open+.2,low:c.close-.2}));
assert.notEqual(S.analyzeM5Candles(conflict,100*300000,{confirmationRows:falling}).candidate?.direction,"CALL",
  "M5 counter-direction candle cannot override the M15 trend");
console.log("PASS: scheduler cadence, one-WIN M5 recovery, three-WIN non-M5 recovery and 30-candle M1/M5 price-action analysis");
