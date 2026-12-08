const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const strategy=require('./engine-strategy');
const source=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');

assert.equal(strategy.ENGINE_STRATEGY_STATUS,'WAITING_FOR_NEW_RULES');
assert.equal(strategy.analyzeCandidate({asset:'EURUSD',boundary:123}),null);
assert.equal(strategy.isEligible({direction:'CALL'}),false);
assert.deepEqual(strategy.selectCandidates([]),[]);

for(const legacy of [
  'function reversalGuard(',
  'function analyzeEntryStructure(',
  'function emaLast(',
  'function emaSeries(',
  'function rsiLast(',
  'function macdHistLast(',
  'function atrSeries(',
  'function autonomousRotationCandidate(pool',
  'function autonomousCandidateForEntry(entryAt)'
]){
  assert.equal(source.includes(legacy),false,'legacy engine logic removed: '+legacy);
}
assert(source.includes('function scoreAsset('),'stable strategy adapter retained');
assert(source.includes('function buildDirectOperation('),'operation creation preserved');
assert(source.includes('function finalize('),'operation settlement preserved');
assert(source.includes('function recordOperationObject('),'history persistence preserved');
assert(source.includes('strategies_reset_waiting_new_rules'),'M1/M5 scanners stay paused');
console.log('PASS: legacy analysis removed, clean strategy boundary disabled, operation lifecycle preserved');
