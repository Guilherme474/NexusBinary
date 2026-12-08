"use strict";
const assert = require("node:assert/strict");
const { updateLearningState, seedLearningState, evaluateSignalRisk } = require("./engine-intelligence");

const seededLearning = seedLearningState([{result:"WIN_DIRECT"},{result:"LOSS"},{result:"WIN_G1"}]);
assert.deepEqual(seededLearning.outcomes,["WIN","LOSS","WIN"]);

let learning = {};
for (const result of ["WIN","WIN","LOSS","WIN","LOSS","WIN"]) learning = updateLearningState(learning,result);
assert.equal(learning.outcomes.length,6);
assert.equal(learning.lossStreak,0);
assert.ok(Math.abs(learning.winRate-(4/6)) < 0.0001);

const aligned = Array.from({length:30},(_,i)=>{
  const open=100+i*0.1, close=open+0.08;
  return {open,close,high:close+0.02,low:open-0.02};
});
const favorable = evaluateSignalRisk({candles:aligned,direction:"CALL",learning:{outcomes:["WIN","WIN","WIN","WIN","WIN","WIN"],winRate:1,lossStreak:0},timeframe:"M1"});
assert.equal(favorable.ready,true);
assert.equal(favorable.blocked,false);

const choppy = Array.from({length:30},(_,i)=>{
  const open=100+(i%2)*0.03, close=open+(i%5===0?0.02:-0.02);
  return {open,close,high:100.08,low:99.92};
});
const adverse = evaluateSignalRisk({candles:choppy,direction:"CALL",learning:{outcomes:["LOSS","LOSS","LOSS","LOSS","LOSS","LOSS"],winRate:0,lossStreak:6},timeframe:"M1"});
assert.equal(adverse.blocked,true);
assert.ok(adverse.score>=72);
assert.ok(adverse.reasons.includes("loss_streak"));

const insufficient = evaluateSignalRisk({candles:aligned.slice(0,8),direction:"CALL",timeframe:"M1"});
assert.equal(insufficient.ready,false);
assert.equal(insufficient.blocked,false);
console.log("PASS: adaptive intelligence learns per-engine outcomes and blocks high-risk market/performance conditions without blocking insufficient samples");
