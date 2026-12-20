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
assert.deepEqual(S.applyRecoveryResult(m5Recovery,"LOSS"),{released:false,streak:0,requiredWins:1,mode:"ONE_INTERNAL_WIN"});
assert.equal(m5Recovery.recoveryPublicationBlocked,true);
assert.equal(m5Recovery.postLossValidationPending,true);
assert.deepEqual(S.applyRecoveryResult(m5Recovery,"WIN_G1"),{released:true,streak:1,requiredWins:1,mode:"ONE_INTERNAL_WIN"});
assert.equal(m5Recovery.recoveryPublicationBlocked,false);
assert.equal(m5Recovery.postLossValidationPending,false);
assert.equal(m5Recovery.internalWinStreak,0);
const m5DirectWin = { prefs:{timeframe:"M5"}, recoveryPublicationBlocked:true, postLossValidationPending:true };
assert.deepEqual(S.applyRecoveryResult(m5DirectWin,"WIN_DIRECT"),{released:true,streak:1,requiredWins:1,mode:"ONE_INTERNAL_WIN"});
assert.equal(m5DirectWin.recoveryPublicationBlocked,false);

const globalPostLoss={};
assert.equal(S.updatePostLossMode(globalPostLoss,"LOSS").active,true);
assert.equal(globalPostLoss.postLossWins,0);
assert.equal(S.updatePostLossMode(globalPostLoss,"WIN_DIRECT").wins,1);
assert.equal(S.updatePostLossMode(globalPostLoss,"WIN_G1").wins,2);
assert.equal(S.updatePostLossMode(globalPostLoss,"WIN_DIRECT").released,true);
assert.equal(globalPostLoss.postLossMode,false,"three public wins release global strict mode");
S.updatePostLossMode(globalPostLoss,"LOSS");
S.updatePostLossMode(globalPostLoss,"WIN_DIRECT");
S.updatePostLossMode(globalPostLoss,"WIN_G1");
assert.equal(S.updatePostLossMode(globalPostLoss,"LOSS").wins,0,"a new loss resets consecutive public wins");
assert.equal(S.updatePostLossMode(globalPostLoss,"WIN_DIRECT",{internal:true}).wins,0,"hidden internal results do not count");
assert.equal(S.updatePostLossMode(globalPostLoss,"DRAW").wins,0,"draw interrupts consecutive wins");
assert.equal(globalPostLoss.postLossMode,true,"draw does not disable protection");

function trendCandles(direction,count=100,interval=300000){
  const out=[];let price=150;
  for(let i=0;i<count;i++){
    const step=i===count-1?(direction==="CALL"?1.5:-1.5):(direction==="CALL"?(i%3===2?-1.2:1):(i%3===2?1.2:-1));
    const open=price,close=price+step;
    out.push({from:i*interval,to:(i+1)*interval,open,close,
      high:Math.max(open,close)+.1,low:Math.min(open,close)-.1,confirmed:true});
    price=close;
  }
  return out;
}
const rising=trendCandles("CALL"),falling=trendCandles("PUT");
const m1Window= S.analyzeSignalWindow(rising,100*300000,{timeframe:"M1"});
const m5Window= S.analyzeSignalWindow(rising,100*300000,{timeframe:"M5"});
assert.equal(m1Window.candidate?.direction,"CALL");
assert.equal(m5Window.candidate?.direction,"CALL");
assert.equal(m1Window.sample,30);
assert.equal(m5Window.sample,20);
const sameDirectionPostLoss = S.analyzeSignalWindow(rising,100*300000,{
  timeframe:"M1",postLossDirections:["CALL"]
});
assert.equal(sameDirectionPostLoss.candidate,null,
  "M1 OTC post-loss protection must reject a merely normal-quality same-direction setup");
assert.equal(sameDirectionPostLoss.postLossProtection,true);
assert.equal(sameDirectionPostLoss.minimumScore,92);
assert.equal(sameDirectionPostLoss.minimumAlignment,5/6);
assert.equal(sameDirectionPostLoss.minimumImpulse,.28);
const oppositeDirectionUnaffected = S.analyzeSignalWindow(rising,100*300000,{
  timeframe:"M1",postLossDirections:["PUT"]
});
assert.equal(oppositeDirectionUnaffected.candidate?.direction,"CALL",
  "a loss on PUT must not tighten the CALL setup for the same pair");

const qualityState = {};
assert.deepEqual(S.updatePostLossQuality(qualityState,"EUR/USD|CALL","LOSS",100),{
  active:true,wins:0,requiredWins:3,released:false
});
assert.deepEqual(S.updatePostLossQuality(qualityState,"EUR/USD|CALL","WIN_G1",200),{
  active:true,wins:1,requiredWins:3,released:false
});
assert.deepEqual(S.updatePostLossQuality(qualityState,"EUR/USD|CALL","WIN_DIRECT",300),{
  active:true,wins:2,requiredWins:3,released:false
});
assert.deepEqual(S.updatePostLossQuality(qualityState,"EUR/USD|CALL","WIN",400),{
  active:false,wins:3,requiredWins:3,released:true
});
assert.equal(qualityState.postLossQuality["EUR/USD|CALL"],undefined,
  "protection clears only after three consecutive wins");
S.updatePostLossQuality(qualityState,"GBP/USD|PUT","LOSS",500);
S.updatePostLossQuality(qualityState,"GBP/USD|PUT","WIN",600);
assert.deepEqual(S.updatePostLossQuality(qualityState,"GBP/USD|PUT","LOSS",700),{
  active:true,wins:0,requiredWins:3,released:false
});
assert.equal(qualityState.postLossQuality["GBP/USD|PUT"].wins,0,
  "a new loss resets the consecutive-win count");
S.updatePostLossQuality(qualityState,"USD/JPY|CALL","LOSS",800);
S.updatePostLossQuality(qualityState,"USD/JPY|CALL","WIN",900);
assert.deepEqual(S.updatePostLossQuality(qualityState,"USD/JPY|CALL","DRAW",1000),{
  active:true,wins:0,requiredWins:3,released:false
});

assert.ok(m1Window.score>=85&&m5Window.score>=85,"public M1/M5 candidates require score >=85");
assert.equal(S.analyzeSignalWindow(rising,100*300000,{timeframe:"M1",postLossProtection:true}).postLossProtection,true);
assert.equal(S.analyzeM5Candles(rising,100*300000,{confirmationRows:rising,postLossProtection:true}).postLossProtection,true);
assert.equal(S.analyzeSignalWindow(rising.slice(0,29),100*300000,{timeframe:"M1"}).reason,"insufficient_confirmed_candles");
assert.equal(S.analyzeSignalWindow(rising.slice(0,19),100*300000,{timeframe:"M5"}).reason,"insufficient_confirmed_candles");
assert.equal(S.analyzeSignalWindow(falling,100*300000,{timeframe:"M1"}).candidate?.direction,"PUT");
assert.equal(S.analyzeSignalWindow(falling,100*300000,{timeframe:"M5"}).candidate?.direction,"PUT");
assert.equal(S.analyzeM1Candles(rising,100*300000,{confirmationRows:rising}).candidate?.direction,"CALL");
assert.equal(S.analyzeM5Candles(rising,100*300000,{confirmationRows:rising}).candidate?.direction,"CALL");
const m1OtcPostLoss=S.analyzeM1Candles(rising,100*300000,{
  confirmationRows:rising,isOtc:true,postLossProtection:true
});
assert.equal(m1OtcPostLoss.postLossProtection,true,
  "M1 OTC post-loss protection must remain active");
assert.equal(m1OtcPostLoss.candidate?.direction,"CALL",
  "M1 post-loss validation must use M1 structure instead of the impossible M5-only gate");
assert.ok(m1OtcPostLoss.score>=90&&m1OtcPostLoss.edge>=26,
  "M1 OTC post-loss candidates must clear the stricter score and edge floors");
const m1OtcPairDirectionGate=S.analyzeM1Candles(rising,100*300000,{
  confirmationRows:rising,isOtc:true,postLossDirections:["CALL"]
});
assert.equal(m1OtcPairDirectionGate.m1OtcPostLossProtection,true,
  "M1 OTC post-loss quality applies only to the affected pair and direction");
assert.equal(m1OtcPairDirectionGate.m1OtcPostLossQualityOk,false,
  "M1 OTC post-loss must reject weak recent alignment/impulse");
assert.equal(m1OtcPairDirectionGate.candidate,null,
  "M1 OTC same-direction setup must not bypass the pair-direction recovery filter");
const m1OtcOtherDirection=S.analyzeM1Candles(rising,100*300000,{
  confirmationRows:rising,isOtc:true,postLossDirections:["PUT"]
});
assert.equal(m1OtcOtherDirection.m1OtcPostLossProtection,false,
  "a loss on PUT must not tighten CALL on the same M1 OTC pair");
assert.equal(m1OtcOtherDirection.candidate?.direction,"CALL");

const m5OtcNormal=S.analyzeM5Candles(rising,100*300000,{confirmationRows:rising,isOtc:true});
assert.equal(m5OtcNormal.m5OtcNormal,true,"normal M5 OTC must activate its dedicated quality gate");
assert.equal(m5OtcNormal.m5OtcQualityOk,true,"a clean M5 OTC trend must pass the normal quality gate");
const m5OtcRelaxedClean=S.analyzeM5Candles(rising,100*300000,{
  confirmationRows:rising,isOtc:true,relaxed:true
});
assert.equal(m5OtcRelaxedClean.m5OtcQualityOk,true,
  "M5 OTC fallback must preserve clean setups while relaxing only the entry-quality thresholds");
const weakOtcLast=rising.map((c,i)=>i===rising.length-1
  ? {...c,close:c.open+.04,high:c.open+.1,low:c.open-.1} : c);
const weakM5Otc=S.analyzeM5Candles(weakOtcLast,100*300000,{
  confirmationRows:rising,isOtc:true
});
assert.equal(weakM5Otc.candidate,null,"M5 OTC must reject a weak final confirmation candle");
assert.equal(weakM5Otc.reason,"m5_otc_entry_quality");
const weakM5OtcRelaxed=S.analyzeM5Candles(weakOtcLast,100*300000,{
  confirmationRows:rising,isOtc:true,relaxed:true
});
assert.equal(weakM5OtcRelaxed.reason,"m5_otc_entry_quality",
  "M5 OTC fallback must retain its structural entry-quality gate");
const m5RegularUnchanged=S.analyzeM5Candles(weakOtcLast,100*300000,{
  confirmationRows:rising,isOtc:false
});
assert.notEqual(m5RegularUnchanged.reason,"m5_otc_entry_quality",
  "M5 Mercado must not inherit the OTC-only gate");
assert.equal(S.isRestorableOperation({status:"DIRECT"}),true);
assert.equal(S.isRestorableOperation({status:"MG1"}),true);
assert.equal(S.isRestorableOperation({status:"RESULT_TIMEOUT",awaitingData:true}),false,
  "timed-out unresolved history must not be restored as an active engine operation");
assert.equal(S.isRestorableOperation({status:"FINALIZED"}),false);
assert.equal(S.isRestorableOperation({status:"CANCELLED"}),false);
assert.equal(S.analyzeM5Candles(rising,100*300000,{confirmationRows:[]}).reason,"higher_timeframe_confirmation",
  "M5 must reject entries without independent M15 confirmation");
assert.equal(S.analyzeM5Candles(rising.slice(0,79),100*300000,{confirmationRows:rising}).reason,"insufficient_confirmed_candles");
const futureOnly=rising.map(c=>({...c,to:110*300000}));
assert.equal(S.analyzeM5Candles(futureOnly,100*300000,{confirmationRows:rising}).reason,"insufficient_confirmed_candles");
assert.equal(S.analyzeM1Candles(falling,100*300000,{confirmationRows:falling}).candidate?.direction,"PUT");
assert.equal(S.analyzeM5Candles(falling,100*300000,{confirmationRows:falling}).candidate?.direction,"PUT");
const lowScore=rising.map((c,i)=>i===rising.length-1?{...c,close:c.open+.05,high:c.open+.1,low:c.open-.1}:c);
assert.equal(S.analyzeM1Candles(lowScore,100*300000,{confirmationRows:lowScore}).candidate,null,
  "public M1 signal must retain the historical score/entry-quality floor");
assert.equal(S.analyzeM1Candles(lowScore,100*300000,{confirmationRows:lowScore,recoveryValidation:true}).candidate?.direction,"CALL",
  "hidden M1 recovery validation uses historical trend/regime gates, not public score floor");
const overbought=rising.map((c,i)=>{
  if(i<rising.length-20)return c;
  const previous=rising[i-1].close;
  const open=previous+.1,close=previous+.8;
  return {...c,open,close,high:close+.1,low:open-.1};
});
assert.equal(S.analyzeM5Candles(overbought,100*300000,{confirmationRows:overbought}).candidate,null,
  "strict M5 keeps its historical RSI band");
assert.notEqual(S.analyzeM5Candles(overbought,100*300000,{confirmationRows:overbought,relaxed:true}).reason,"rsi_out_of_direction_band",
  "M5 fallback removes only the strict RSI band after the scheduler's quality-wait window");
const conflict=falling.map(c=>({...c,open:c.close-.1,close:c.open+.1,
  high:Math.max(c.close-.1,c.open+.1)+.1,low:Math.min(c.close-.1,c.open+.1)-.1}));
assert.notEqual(S.analyzeM5Candles(conflict,100*300000,{confirmationRows:falling}).candidate?.direction,"CALL",
  "M5 counter-direction candles cannot override the M15 trend");
console.log("PASS: scheduler cadence, recovery, M1 30-candle and M5 20-candle analysis with >=85 score gate");
