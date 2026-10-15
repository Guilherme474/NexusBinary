const assert=require('node:assert/strict');
const {PairValidation,POLICY,VERSION,keyFor}=require('./pair-validation');
const c={asset:'EURUSD',timeframe:'M1',isOtc:false,direction:'PUT',payout:90};
const start=1800000000000;
const at=start+80*POLICY.sampleSpacingMs+120000;
function evidence(pattern=i=>i%5!==0, candidate=c) {
  const p=new PairValidation();
  for(let i=0;i<80;i++) {
    const entry=start+i*POLICY.sampleSpacingMs;
    assert(p.schedule(candidate,entry,entry-30000));
    p.settle(entry+(candidate.timeframe==='M5'?300000:60000),()=>({entry:1,exit:pattern(i)?0.9:1.1}));
  }
  return p;
}
assert.equal(new PairValidation().assess(c,at).qualified,false);
let p=evidence();
assert.equal(p.assess(c,at).qualified,true);
assert.equal(new PairValidation(JSON.parse(JSON.stringify(p.snapshot()))).assess(c,at).qualified,true);
assert.equal(new PairValidation({...p.snapshot(),version:'old'}).assess(c,at).qualified,false);
for(const variant of [{...c,timeframe:'M5'},{...c,isOtc:true},{...c,asset:'GBPUSD'}]) assert.equal(p.assess(variant,at).qualified,false);
assert.equal(p.assess(c,at+2*86400000).reason,'stale_evidence');
assert.equal(p.assess({...c,payout:10},at).reason,'insufficient_payout_margin');
assert.equal(evidence(i=>i<40 || i%2===0).assess(c,at).reason,'weak_direct_results','strong early results cannot mask weak holdout');
assert.equal(evidence(i=>i<77).assess(c,at).reason,'consecutive_direct_losses');
assert.equal(evidence(i=>i<60 || i%2===0).assess(c,at).reason,'weak_direct_results');
const rows=p.records[keyFor(c)]; rows.at(-1).result='DRAW';
assert.equal(p.assess(c,at).directRate,63/80,'draw is not counted as win');
rows.at(-1).result='UNKNOWN';assert.equal(p.assess(c,at).reason,'missing_results');
p=evidence();
assert.equal(p.schedule(c,start,start-30000),false,'duplicate cannot overwrite original forecast');
assert.equal(p.schedule(c,at,at),false,'no hindsight registration');
assert.equal(p.schedule(c,at,at-30000),true);
assert.equal(p.schedule(c,at+60000,at+10000),false,'spacing reduces adjacent correlated observations');
assert.equal(p.assess(c,at+100000).reason,'unresolved_evidence');
p.settle(at+POLICY.missingAfterMs+60000,()=>null);
assert.equal(p.records[keyFor(c)].at(-1).result,'UNKNOWN');
assert.equal(p.assess(c,at+POLICY.missingAfterMs+60000).reason,'missing_results');
// Actual paper direction and exact tie behavior, with no Gale fields.
p=new PairValidation();p.schedule(c,start,start-1);p.settle(start+60000,()=>({entry:1,exit:2}));
assert.equal(p.records[keyFor(c)][0].result,'LOSS');
assert.equal(p.records[keyFor(c)][0].direction,'PUT');
console.log('PASS: prospective evidence, chronological holdout, isolation, payout margin, stale/missing results, recent loss blocks, persistence/version invalidation, no duplicate/hindsight/Gale credit');

const warming=new PairValidation();
assert.equal(warming.entryDecision(c,at).entryAllowed,true);
assert.equal(warming.entryDecision(c,at).qualified,false);
assert.equal(evidence(i=>i<77).entryDecision(c,at).entryAllowed,false);
assert.equal(evidence(i=>i<60 || i%2===0).entryDecision(c,at).entryAllowed,true,'M1 qualification target does not become admission gate');
assert.equal(evidence().entryDecision(c,at).qualified,true);
for(let i=0;i<3;i++){
 const entry=start+i*POLICY.sampleSpacingMs;
 warming.schedule(c,entry,entry-1);warming.settle(entry+60000,()=>({entry:1,exit:2}));
}
assert.equal(warming.entryDecision(c,start+3*POLICY.sampleSpacingMs).entryAllowed,false);
assert.equal(warming.entryDecision({...c,isOtc:true},at).entryAllowed,true);
console.log('PASS: warmup permits technical signals without claiming qualification; observed losses block only the affected pair/profile');

const balanced=evidence(i=>i%2===0);
assert.equal(balanced.entryDecision(c,at).qualified,false);
assert.equal(balanced.entryDecision(c,at).entryAllowed,true);
assert.equal(evidence(i=>i%5===0).entryDecision(c,at).entryAllowed,false);
assert(evidence().selectionEvidence(c,at).rank>balanced.selectionEvidence(c,at).rank);
assert.equal(new PairValidation().selectionEvidence(c,at).rank,0.5);
assert.equal(evidence().selectionEvidence({...c,isOtc:true},at).samples,0);
assert.equal(evidence().selectionEvidence(c,at+2*86400000).samples,0);
const m5={...c,timeframe:'M5'};
assert.equal(evidence(i=>i%2===0,m5).entryDecision(m5,at+300000).entryAllowed,false,'M5 admission unchanged');
console.log('PASS: M1 qualification separate from admission; evidence rank isolated and fresh; weak evidence still blocks; M5 unchanged');
