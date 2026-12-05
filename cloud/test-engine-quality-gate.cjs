const assert=require("node:assert/strict");
const {updateQualityGate,seedQualityWindow}=require("./engine-quality-gate");

const seeded=seedQualityWindow([
  {result:"LOSS"},{result:"WIN_DIRECT"},{result:"WIN_G1"},{result:"LOSS"},{result:"WIN"}
]);
assert.deepEqual(seeded,["LOSS","WIN","WIN","LOSS"],"seed keeps the four most recent outcomes in chronological order");

const state={qualityWindow:["WIN","WIN","WIN","LOSS"],qualityPaused:false};
let q=updateQualityGate(state,"LOSS");
assert.deepEqual(q.window,["WIN","WIN","LOSS","LOSS"]);
assert.equal(q.paused,false,"2x2 tie does not pause an active motor");
q=updateQualityGate(state,"LOSS");
assert.deepEqual(q.window,["WIN","LOSS","LOSS","LOSS"]);
assert.equal(q.paused,true,"three LOSS among the latest four pause publication");

// While paused, internal candidates update the same rolling window.
// The first WIN and a 2x2 tie do not unlock; the next WIN makes wins exceed losses.
q=updateQualityGate(state,"WIN");
assert.equal(q.paused,true);
q=updateQualityGate(state,"WIN");
assert.equal(q.paused,true,"tie cannot unlock a paused motor");
q=updateQualityGate(state,"WIN");
assert.deepEqual(q.window,["LOSS","WIN","WIN","WIN"]);
assert.equal(q.paused,false,"publication resumes when WIN exceeds LOSS in the latest four");

const independentA={qualityWindow:["LOSS","LOSS","LOSS","LOSS"],qualityPaused:true};
const independentB={qualityWindow:["WIN","WIN","WIN","WIN"],qualityPaused:false};
updateQualityGate(independentA,"LOSS");
assert.equal(independentA.qualityPaused,true);
assert.equal(independentB.qualityPaused,false,"profiles are isolated");
console.log("PASS: adaptive quality gate uses exactly four most recent completed signals, pauses on LOSS majority and resumes on WIN majority");
