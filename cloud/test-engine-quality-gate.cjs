const assert=require("node:assert/strict");
const {updateQualityGate,seedQualityWindow,detectRepeatedPattern}=require("./engine-quality-gate");

const seeded=seedQualityWindow([
  {result:"LOSS"},{result:"WIN_DIRECT"},{result:"WIN_G1"},{result:"LOSS"},{result:"WIN"},{result:"LOSS"},{result:"WIN"}
]);
assert.deepEqual(seeded,["WIN","LOSS","WIN","LOSS","WIN","LOSS"],"seed keeps the six most recent outcomes for pattern detection");

const state={qualityWindow:["WIN","WIN","WIN","LOSS"],qualityPaused:false};
let q=updateQualityGate(state,"LOSS");
assert.deepEqual(q.window,["WIN","WIN","WIN","LOSS","LOSS"]);
assert.equal(q.paused,true,"2x2 tie pauses an active motor");
q=updateQualityGate(state,"LOSS");
assert.deepEqual(q.window,["WIN","WIN","LOSS","LOSS","LOSS"]);
assert.equal(q.paused,true,"three LOSS among the latest four keep publication paused");

// A repeated alternating cycle is detected even when a simple count could look acceptable.
const alternating=["WIN","LOSS","WIN","LOSS"];
assert.equal(detectRepeatedPattern(alternating).detected,true,"alternating WIN/LOSS pattern is detected");
const repeatedTwoWinsLoss=["WIN","WIN","LOSS","WIN","WIN","LOSS"];
assert.equal(detectRepeatedPattern(repeatedTwoWinsLoss).detected,true,"WIN, WIN, LOSS repeated twice is detected");

const patternState={qualityWindow:["WIN","WIN","LOSS","WIN","WIN"],qualityPaused:false};
q=updateQualityGate(patternState,"LOSS");
assert.equal(q.paused,true,"repeated WIN, WIN, LOSS cycle pauses publication");
assert.equal(q.repeatedPattern.detected,true);

// While paused, internal results keep updating the rolling window.
// A WIN that creates a 2x2 tie cannot unlock; unlock requires WIN majority and no repeated loss cycle.
const recovery={qualityWindow:["LOSS","LOSS","LOSS","WIN"],qualityPaused:true};
q=updateQualityGate(recovery,"WIN");
assert.equal(q.paused,true,"tie cannot unlock a paused motor");
q=updateQualityGate(recovery,"WIN");
assert.equal(q.paused,false,"publication resumes when latest four are WIN majority and no repeated cycle remains");

const independentA={qualityWindow:["LOSS","LOSS","LOSS","LOSS"],qualityPaused:true};
const independentB={qualityWindow:["WIN","WIN","WIN","WIN"],qualityPaused:false};
updateQualityGate(independentA,"LOSS");
assert.equal(independentA.qualityPaused,true);
assert.equal(independentB.qualityPaused,false,"profiles are isolated");
console.log("PASS: adaptive gate pauses on LOSS majority, tie, alternating/repeated loss-bearing cycles, and resumes only when latest-four WIN majority returns without a repeated cycle");
