const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const app={use(){},disable(){},get(){},post(){},listen(){}};
const express=()=>app;express.json=()=>()=>{};
class WebSocket {static OPEN=1;}
const fakeFs={existsSync:()=>false,mkdirSync(){},readFileSync(){throw Error('ENOENT')},writeFileSync(){},renameSync(){},readdirSync:()=>[],unlinkSync(){}};
const context={assert,process:{env:{DATA_DIR:'/test'},on(){},exit(){}},__dirname:'/test',Buffer,URL,URLSearchParams,
  setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},console:{log(){},warn(){},error(){}},
  require:n=>n==='express'?express:n==='ws'?WebSocket:n==='fs'?fakeFs:require(n)};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname,'server.js'),'utf8'),context);

vm.runInContext(`
(()=>{
 const old={A:{blocked:true,winStreak:2,pending:{direction:'CALL'},lastTestEntryAt:123}};
 assert.equal(migratePairRecoveryQuality(old,'M1'),true);
 assert.equal(old.A.blocked,true);assert.equal(old.A.winStreak,0);assert.equal(old.A.pending,null);
 assert.equal(old.A.lastTestEntryAt,123);
 old.A.winStreak=1;assert.equal(migratePairRecoveryQuality(old,'M1'),false);assert.equal(old.A.winStreak,1);
 const m5={A:{blocked:true,winStreak:2,pending:{direction:'CALL'}}};
 assert.equal(migratePairRecoveryQuality(m5,'M5'),false);assert.equal(m5.A.winStreak,2);
 for(const [direct,opposite] of [['WIN','LOSS'],['LOSS','WIN'],['DRAW','DRAW'],['PENDING',null]]){
   const report=qualityOutcome({id:'paper',market:'OTC',direct:{result:direct,timeframe:'M1'},finalResult:'WIN_G1'});
   assert.equal(report.oppositeDirectResult,opposite);assert.equal(report.cycleResult,'WIN_G1');
 }
 const scoreBefore=scoreAsset;
 try{scoreAsset=()=>({direction:'WAIT'});assert.equal(timedCandidate('TEST',1800000000000),null);}
 finally{scoreAsset=scoreBefore;}
 const recoveryBefore={pairRecovery,virtualResultForEntry,saveState};
 try{
   pairRecovery={T:{blocked:true,qualityVersion:2,winStreak:2,pending:{stage:'DIRECT',direction:'PUT',entryAt:1}}};
   virtualResultForEntry=()=> 'LOSS';saveState=()=>{};
   resolveRecoveryTests();
   assert.equal(pairRecovery.T.winStreak,0);assert.equal(pairRecovery.T.pending,null,'a virtual Gale cannot qualify a weak direct entry');
 }finally{pairRecovery=recoveryBefore.pairRecovery;virtualResultForEntry=recoveryBefore.virtualResultForEntry;saveState=recoveryBefore.saveState;}
 const strong={asset:'TEST-OTC',isOtc:true,direction:'CALL',confidence:95,edge:40,dataFresh:true,regimeOk:true,volatilityOk:true,reversalBlocked:false};
 for(const patch of [{dataFresh:false},{regimeOk:false},{volatilityOk:false},{reversalBlocked:true},{reversalGuard:{blocked:true}},{confidence:null}]){
  assert.equal(selectTimedDirectCandidates([{...strong,...patch}],1800001000000,1800000000000,true).candidates.length,0);
 }
 const inverse=directInverseCandidate({...strong,trendAligned:true,reversalRisk:3,reversalGuard:{riskScore:3}});
 assert.equal(inverse.direction,'PUT');assert.equal(inverse.trendAligned,false);
 assert.equal(inverse.reversalRisk,3);assert.equal(inverse.confidenceAppliesTo,'ORIGINAL_SETUP');
 const saved={timedCandidate,marketUsable,saveState,pairRecovery,market,activeEngineTf};
 try{
  activeEngineTf='M1';pairRecovery={'TEST-OTC':{blocked:true}};market['TEST-OTC']={isOtc:true};
  timedCandidate=()=>strong;marketUsable=()=>true;saveState=()=>{};
  scheduleRecoveryTests(1800000000000,1800000060000);
  assert.equal(pairRecovery['TEST-OTC'].pending.direction,'PUT','quarantine must test published side');
 }finally{timedCandidate=saved.timedCandidate;marketUsable=saved.marketUsable;saveState=saved.saveState;pairRecovery=saved.pairRecovery;delete market['TEST-OTC'];activeEngineTf=saved.activeEngineTf;}
})();
`,context);

vm.runInContext(`
let clock=1800000000000;
now=()=>clock;connected=true;
sendNexusPush=async()=>false;sendNexusWebPush=async()=>false;
engineAcceptsNewSignals=()=>true;
entryMarketAvailable=()=>true;
scheduleRecoveryTests=()=>{};resolveRecoveryTests=()=>{};resolveOperation=()=>{};
pairIsQuarantined=()=>false;
const realM5Candidate=m5FreshCandidate;
const makeCandidate=(asset,confidence=99,edge=40)=>({asset,isOtc:asset.endsWith('-OTC'),direction:'CALL',confidence,edge,qualityScore:150,price:1,rsi:60,payout:90,dataFresh:true,regimeOk:true,volatilityOk:true,reversalBlocked:false});
function seedEvidence(tf,asset){
  const candidate={...makeCandidate(asset),timeframe:tf,direction:'PUT'};
  delete pairValidation.records[tf+':'+(candidate.isOtc?'OTC':'REGULAR')+':'+asset];
  for(let i=0;i<80;i++){
    const entry=clock-(80-i)*1200000;
    pairValidation.schedule(candidate,entry,entry-30000);
    pairValidation.settle(entry+(tf==='M5'?M5:M1),()=>({entry:1,exit:i%5?0.9:1.1}));
  }
}
function resetProfile(tf,mode){
  ensureProfileEngine({timeframe:tf,marketMode:mode});enterEngine(tf+':'+mode);
  operation=null;queuedDirect=null;latestScan=null;lastTimedEntryAt=0;lastSequenceEndAt=0;lastFinalizedAt=0;repeatGuard=null;pairRecovery={};history=[];
}
ACTIVES.clear();ACTIVES.set(1,'TEST');ACTIVES.set(2,'TEST-OTC');
market.TEST={asset:'TEST',isOtc:false,payout:90};market['TEST-OTC']={asset:'TEST-OTC',isOtc:true,payout:90};
eligibleAssets=()=>['TEST','TEST-OTC'].filter(asset=>executionMarketAllowed(makeCandidate(asset)));

for(const mode of ['REGULAR','OTC']){
  const otc=mode==='OTC',asset=otc?'TEST-OTC':'TEST';
  const limits=timedDirectThresholds(otc);
  const strong=makeCandidate(asset,limits.score,limits.edge);
  assert.equal(selectTimedDirectCandidates([strong],clock,0,otc).candidates.length,1);
  assert.equal(selectTimedDirectCandidates([{...strong,confidence:limits.score-1}],clock,0,otc).candidates.length,0);
  assert.equal(selectTimedDirectCandidates([{...strong,edge:limits.edge-1}],clock,0,otc).candidates.length,0);
  for(const bad of [{...strong,dataFresh:false},{...strong,confidence:NaN},{...strong,edge:0},{...strong,direction:'WAIT'}]){
    assert.equal(selectTimedDirectCandidates([bad],clock+M15,clock,otc).candidates.length,0,'unsafe candidate cannot use fallback');
  }
  const relaxed=timedDirectThresholds(otc,true);
  const moderate=makeCandidate(asset,relaxed.score,relaxed.edge);
  assert.equal(selectTimedDirectCandidates([moderate],clock+M15-1,clock,otc).candidates.length,0);
  assert.equal(selectTimedDirectCandidates([moderate],clock+M15,clock,otc).candidates.length,0);
  assert.equal(selectTimedDirectCandidates([moderate,strong],clock+M15,clock,otc).fallbackUsed,false,'strong setup always wins over fallback');
  assert.equal(selectTimedDirectCandidates([moderate],clock,clock+M15,otc).candidates.length,0,'future wait marker resets');

  resetProfile('M1',mode);
  timedCandidate=a=>makeCandidate(a,limits.score-1,limits.edge);
  let boundary=Math.ceil((clock+M1)/ (3*M1))*(3*M1)-M1;
  clock=boundary;scan(boundary);
  assert.equal(operation,null,'weak M1 slot is skipped');assert.equal(lastTimedEntryAt,0,'rejection never reserves the slot');
  assert.equal(latestScan.signalRejectedReason,'below_direct_quality_floor');
  const marker=latestScan.qualityWaitSince;
  scan(boundary+M1,{allowEntry:false});assert.equal(latestScan.qualityWaitSince,marker,'passive refresh preserves wait');
  timedCandidate=a=>makeCandidate(a,limits.score,limits.edge);
  clock=boundary+3*M1;scan(clock);
  assert(operation,'strict technical M1 signal starts during evidence warmup');
  assert.equal(operation.direct.qualityAudit.pairValidation.qualified,false);
  assert.equal(operation.direct.qualityAudit.pairValidation.entryAllowed,true);
  seedEvidence('M1',asset);
  scan(clock);
  assert(operation,'next acceptable M1 slot starts normally');assert.equal(operation.asset,asset,'markets stay separate');
  assert.equal(latestScan.qualityWaitSince,0);
  const active=operation;clock+=3*M1;scan(clock);assert.equal(operation,active,'quality filter cannot replace active operation');

  resetProfile('M1',mode);timedCandidate=a=>makeCandidate(a,relaxed.score,relaxed.edge);
  boundary=Math.ceil((clock+M1)/(3*M1))*(3*M1)-M1;clock=boundary;
  scan(clock);assert.equal(operation,null);
  clock=boundary+M15;scan(clock);assert.equal(operation,null,'M1 does not lower quality after waiting');assert.equal(latestScan.qualityFallbackUsed,false);

  resetProfile('M5',mode);
  m5FreshCandidate=(a,b,options={})=>options.relaxed?makeCandidate(a):null;
  boundary=Math.ceil(clock/M5)*M5;clock=boundary;
  m5FreshScan(clock);assert.equal(operation,null,'new M5 profile waits before fallback');assert.equal(lastTimedEntryAt,0);
  clock=boundary+M15-M5;m5FreshScan(clock);assert.equal(operation,null,'M5 fallback is not early');
  clock=boundary+M15;m5FreshScan(clock);
  assert.equal(operation,null,'waiting cannot enable relaxed M5 signals');
  m5FreshCandidate=a=>makeCandidate(a);m5FreshScan(clock);
  assert(operation,'strict M5 signal starts during evidence warmup');
  assert.equal(operation.direct.qualityAudit.pairValidation.qualified,false);
  seedEvidence('M5',asset);m5FreshScan(clock);
  assert(operation,'qualified strict M5 candidate starts');assert.equal(operation.asset,asset);
  assert.equal(operation.direction,'PUT','existing M5 inversion is preserved');assert.equal(latestScan.qualityFallbackUsed,false);
  assert.equal(latestScan.qualityWaitSince,0);
  const m5Active=operation;clock+=M5;m5FreshScan(clock);assert.equal(operation,m5Active,'M5 does not overlap operations');

  resetProfile('M5',mode);entryMarketAvailable=()=>false;m5FreshCandidate=()=>makeCandidate(asset);
  clock+=M5;m5FreshScan(clock);clock+=M15;m5FreshScan(clock);assert.equal(operation,null,'fallback never bypasses market availability');
  entryMarketAvailable=()=>true;
}

// Exercise the actual M5 score/filter with deterministic indicator inputs.
m5FreshCandidate=realM5Candidate;
emaLast=(closes,period)=>period===9?101:period===21?100:99;
rsiLast=()=>60;macdHistLast=()=>0.5;atrSeries=()=>Array(40).fill(10);
aggregateCandles=rows=>rows;otcModeEnabled=()=>true;regularModeEnabled=()=>true;
for(const mode of ['REGULAR','OTC']){
  resetProfile('M5',mode);const asset=mode==='OTC'?'TEST-OTC':'TEST';
  const boundary=Math.ceil(clock/M5)*M5;
  const rows=Array.from({length:90},(_,i)=>({from:boundary-(90-i)*M5,to:boundary-(89-i)*M5,open:100,close:100,high:103,low:98,confirmed:true}));
  rows.at(-1).close=102;rows.at(-1).high=104; // 86 points: trend/RSI/MACD/M15/body, no breakout.
  candlesM5[asset]=rows;
  assert.equal(realM5Candidate(asset,boundary)?.confidence,86,'good setup still passes stricter score');
  emaLast=(closes,period)=>period===9?100.9:period===21?100:99;
  assert.equal(realM5Candidate(asset,boundary),null,'marginal trend strength is now rejected');
  assert(realM5Candidate(asset,boundary,{relaxed:true}),'bounded fallback retains a moderate aligned trend');
  emaLast=(closes,period)=>period===9?101:period===21?100:99;
  rows.at(-1).open=102; // Removes 8 candle points, leaving 78.
  assert.equal(realM5Candidate(asset,boundary),null,'78-point setup is rejected in strict mode');
  assert.equal(realM5Candidate(asset,boundary,{relaxed:true})?.confidence,78,'bounded fallback still needs a real scored setup');
  assert.equal(realM5Candidate(asset,boundary+2*M5,{relaxed:true}),null,'stale M5 feed cannot use fallback');
}

// M1 is evaluated each minute after minimum spacing, without a wall-clock slot.
resetProfile('M1','OTC');
clock=Math.ceil(clock/(3*M1))*(3*M1);
const cadenceStart=clock;
lastTimedEntryAt=cadenceStart;
timedCandidate=a=>({...makeCandidate(a),dataFresh:false});
assert.equal(nextTimedEntryAt(cadenceStart),cadenceStart+3*M1);
clock=cadenceStart+2*M1;scan(clock);assert.equal(operation,null);
clock=cadenceStart+5*M1;scan(clock);assert.equal(operation,null,'no forced signal at minute six');
assert.equal(lastTimedEntryAt,cadenceStart,'rejected minute cannot reserve a slot');
timedCandidate=a=>makeCandidate(a);
clock=cadenceStart+6*M1;scan(clock);
assert(operation,'good candidate at minute seven does not wait until minute nine');
assert.equal(operation.direct.entryAt,cadenceStart+7*M1);
const sequence=operation;
clock+=M1;scan(clock);assert.equal(operation,sequence,'dynamic scanning preserves an active sequence');
assert.equal(nextTimedEntryAt(cadenceStart+7*M1),cadenceStart+10*M1);

// Evidence storage failure does not stop technical signals across all pairs.
resetProfile('M1','REGULAR');seedEvidence('M1','TEST');
assert.equal(pairValidationAllows(makeCandidate('TEST')),true);
pairValidationStorageOk=false;
assert.equal(pairValidationAllows(makeCandidate('TEST')),true);
assert.equal(pairValidationReport(makeCandidate('TEST')).qualified,false);
pairValidationStorageOk=true;
// Known poor evidence still blocks both central entry paths and preserves profile isolation.
const candidateForBlock={...makeCandidate('TEST'),timeframe:'M1',direction:'PUT'};
pairValidation.records['M1:REGULAR:TEST'].slice(-3).forEach(row=>row.result='LOSS');
assert.equal(pairValidationAllows(candidateForBlock),false);
assert.equal(startDirect({entryAt:clock+M1,generatedAt:clock},candidateForBlock),false);
assert.equal(operation,null);
// Paper collection runs independently of a live sequence and tests the inverse side.
pairValidation.records=Object.create(null);
timedCandidate=a=>makeCandidate(a);m5FreshCandidate=a=>makeCandidate(a);
entryMarketAvailable=()=>true;
for(const tf of ['M1','M5']) for(const mode of ['REGULAR','OTC']){
 resetProfile(tf,mode);const asset=mode==='OTC'?'TEST-OTC':'TEST';
 clock=Math.ceil((clock+M1)/(3*M1))*(3*M1)-M1;
 operation={id:'active',status:'DIRECT'};
 pairValidationTick();pairValidationTick();
 const rs=pairValidation.records[tf+':'+mode+':'+asset];
 assert.equal(rs.length,1,'no duplicate paper forecast per tick');
 assert.equal(rs[0].direction,'PUT');assert.equal(rs[0].result,'PENDING');
 assert(rs[0].createdAt<rs[0].entryAt);assert.equal(operation.id,'active');
}

// Availability refresh: false closure updates, accurate freshness and partial responses.
const catalogue={name:'front.EURUSD-OTC',enabled:true,is_suspended:true,option:{profit:{commission:15}},schedule:[]};
emitInitialization({turbo:{actives:{76:catalogue}}});
let availability=market['EUR/USD-OTC'].products['turbo-option'];
assert.equal(availability.open,false);
let diagnostic=productTradeabilityDiagnostic(availability);
assert.equal(diagnostic.metaFresh,true,'fresh broker closure is not stale metadata');
assert.equal(diagnostic.brokerSuspended,true);
assert.equal(diagnostic.payoutOk,true);
clock+=20000;
emitInitialization({turbo:{actives:{76:{...catalogue,is_suspended:false}}}});
availability=market['EUR/USD-OTC'].products['turbo-option'];
assert.equal(availability.open,true,'new authoritative snapshot reopens the asset');
assert.equal(availability.metaUpdatedAt,clock);
emitInitialization({binary:{actives:{}}});
assert.equal(availability.listedNow,true,'partial binary snapshot cannot erase turbo');
emitDigitalUnderlyings({underlying:[{active_id:76,is_enabled:false,schedule:[]}]});
const digitalProduct=market['EUR/USD-OTC'].products['digital-option'];
assert.equal(digitalProduct.open,false,'is_enabled=false must be honored');
emitDigitalUnderlyings({error:'temporarily unavailable'});
assert.equal(digitalProduct.listedNow,true,'error response must not reset valid catalogue');
emitDigitalUnderlyings({underlying:[]});
assert.equal(digitalProduct.listedNow,false,'authoritative empty catalogue removes product');
clock+=MARKET_META_MAX_AGE_MS+1;
assert.equal(productTradeabilityDiagnostic(availability).metaFresh,false,'actual age still expires');

// Published DIRECT losses count even when the cycle is recovered at G1/G2.
const realQuarantineCheck=pairIsQuarantined;
for(const tf of ['M1','M5']) for(const mode of ['REGULAR','OTC']) {
 resetProfile(tf,mode);
 const asset=mode==='OTC'?'TEST-OTC':'TEST';
 function row(i,directResult,cycleResult='WIN_G2'){
   return {id:'published-'+tf+mode+i,asset,profileKey:activeEngineKey,timeframe:tf,market:mode,
     result:cycleResult,status:'FINALIZED',direct:{timeframe:tf,entryAt:clock-(10-i)*M5,result:directResult}};
 }
 history=[row(1,'LOSS'),row(2,'WIN','WIN_DIRECT'),row(3,'LOSS'),row(4,'WIN','WIN_DIRECT')];
 assert.equal(publishedDirectPerformance(asset).quarantine,false);
 operation=buildDirectOperation({generatedAt:clock-M5,entryAt:clock-M5}, {...makeCandidate(asset),direction:'PUT'});
 operation.direct.result='LOSS';
 const before=operation;
 assert.equal(pairRecovery[asset],undefined,'no quarantine interrupts an active sequence');
 finalize('WIN_G2');
 assert.equal(operation,null,'sequence finishes before block');
 assert.equal(pairRecovery[asset].blocked,true,'recovered cycle must not hide repeated direct loss');
 assert.equal(pairRecovery[asset].reason,'three_of_five_published_direct_losses');
 assert.equal(pairRecovery[asset].publishedDirectPerformance.samples,5);
 assert.equal(history.find(r=>r.id===before.id).result,'WIN_G2','actual cycle result remains unchanged');
 assert.equal(pairRecovery[mode==='OTC'?'TEST':'TEST-OTC'],undefined,'other pair not blocked');
 const otherMode=mode==='OTC'?'REGULAR':'OTC';
 ensureProfileEngine({timeframe:tf,marketMode:otherMode});enterEngine(tf+':'+otherMode);
 assert.equal(publishedDirectPerformance(asset).samples,0,'other market excluded');
 enterEngine(tf+':'+mode);
 history=[row(1,'LOSS'),row(2,'LOSS'),row(3,'LOSS')];
 assert.equal(publishedDirectPerformance(asset).reason,'three_published_direct_losses');
 history.push({...history[2]});assert.equal(publishedDirectPerformance(asset).samples,3,'duplicate id excluded');
 history=[row(1,'LOSS'),row(2,'DRAW','DRAW'),row(3,'LOSS')];
 assert.equal(publishedDirectPerformance(asset).quarantine,false,'draw is neither WIN nor consecutive LOSS');
 history=[row(1,'LOSS'),row(2,'LOSS'),row(3,'LOSS')].map(r=>({...r,direct:{...r.direct,entryAt:clock-7*60*60*1000}}));
 assert.equal(publishedDirectPerformance(asset).samples,0,'old regimes age out');
}

// Post-LOSS protection follows the profile across pairs and survives history reload.
for(const tf of ['M1','M5']) for(const mode of ['REGULAR','OTC']) {
 resetProfile(tf,mode);
 const d=tf==='M5'?M5:M1,asset=mode==='OTC'?'TEST-OTC':'TEST';
 const end=Math.floor(clock/d)*d,lossAt=end-2*d;
 const loss={id:'loss',asset:'DIFFERENT',profileKey:activeEngineKey,timeframe:tf,market:mode,result:'LOSS',finalizedAt:lossAt};
 history=JSON.parse(JSON.stringify([loss]));
 const c=makeCandidate(asset,99,50), book=tf==='M5'?candlesM5:candles;
 book[asset]=[];
 assert.equal(postLossState().active,true);
 assert.equal(postLossAllows(c),false,'elapsed time without confirmed candles cannot release');
 book[asset]=[1,2].map(i=>({from:end-i*d,to:end-(i-1)*d,close:1,confirmed:true}));
 assert.equal(postLossAllows(c),true,'two new complete candles and stronger quality permit another pair');
 assert.equal(postLossAllows(directInverseCandidate(c)),true,'same gate before and after inversion');
 assert.equal(postLossAllows({...c,confidence:79}),false);
 assert.equal(postLossAllows({...c,edge:19}),false);
 assert.equal(postLossAllows({...c,dataFresh:false}),false);
 book[asset][0].confirmed=false;assert.equal(postLossAllows(c),false);book[asset][0].confirmed=true;
 history[0].finalizedAt=end-d;assert.equal(postLossAllows(c),false,'no candle starting before loss counts');
 history[0].finalizedAt=lossAt;
 history.push({...loss,id:'g2',result:'WIN_G2',finalizedAt:end-1});assert.equal(postLossState().active,true);
 history.push({...loss,id:'direct',result:'WIN_DIRECT',finalizedAt:end});assert.equal(postLossState().active,false);
 history=[{...loss,market:mode==='OTC'?'REGULAR':'OTC'}];assert.equal(postLossState().active,false);
 history=[{...loss,profileKey:(tf==='M1'?'M5':'M1')+':'+mode}];assert.equal(postLossState().active,false);
 history=[{...loss,finalizedAt:clock-(tf==='M5'?90:30)*M1}];assert.equal(postLossState().active,false);
 history=[{...loss,finalizedAt:clock+1}];assert.equal(postLossState().active,false);
 history=[loss];operation=null;queuedDirect=null;
 assert.equal(startDirect({generatedAt:clock,entryAt:clock+d},{...c,confidence:79}),false,'central publish gate cannot bypass policy');
}

`,context);
console.log('PASS: real M1 slot rejection/resumption; M1/M5 fixed floors and empirical gate; strict preference; separate markets; no reserved rejected slot; no operation overlap; actual M5 scoring; stale/invalid/unavailable candidates stay blocked.');

