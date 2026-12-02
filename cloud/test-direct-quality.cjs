const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');

const app={use(){},disable(){},get(){},post(){},patch(){},delete(){},listen(){}};
const express=()=>app;express.json=()=>()=>{};
class WebSocket {static OPEN=1;}
const fakeFs={existsSync:()=>false,mkdirSync(){},readFileSync(){throw Error('ENOENT')},writeFileSync(){},renameSync(){},readdirSync:()=>[],unlinkSync(){}};
const context={assert,process:{env:{DATA_DIR:'/test'},on(){},exit(){}},__dirname:'/test',Buffer,URL,URLSearchParams,
  setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},console:{log(){},warn(){},error(){}},
  require:n=>n==='express'?express:n==='ws'?WebSocket:n==='fs'?fakeFs:require(n)};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname,'server.js'),'utf8'),context);

vm.runInContext(`
let clock=1800000000000;
now=()=>clock;
connected=true;
sendNexusPush=async()=>false;
sendNexusWebPush=async()=>false;

// The public DIRECT floor is 85 for all four independent profiles.
assert.equal(MIN_SCORE_REAL,85);
assert.equal(MIN_SCORE_OTC,85);
assert.equal(G1_SCORE_REAL,85);
assert.equal(G1_SCORE_OTC,85);
assert.equal(TIMED_DIRECT_SCORE_REGULAR,85);
assert.equal(TIMED_DIRECT_SCORE_OTC,85);
assert.equal(M5_MIN_SCORE_REGULAR,85);
assert.equal(M5_MIN_SCORE_OTC,85);

// Keep the requested M1/M5 cadence unchanged.
assert.equal(SIGNAL_INTERVAL_MS,3*M1);
assert.equal(M5_SIGNAL_INTERVAL_MS,5*M1);

// Four permanent engines remain available and distinct.
setUserPrefs('confidence-test',{timeframe:'M1',marketMode:'OTC',recovery:'G1'});
assert.deepEqual([...requestedEngineKeys()].sort(),['M1:OTC','M1:REGULAR','M5:OTC','M5:REGULAR'].sort());

// M1 strict and bounded fallback paths must both reject scores below 85.
for(const otc of [false,true]){
  const strict=timedDirectThresholds(otc);
  const fallback=timedDirectThresholds(otc,true);
  assert.equal(strict.score,85);
  assert.equal(fallback.score,85);
  const asset=otc?'TEST-OTC':'TEST';
  const candidate=(confidence,edge)=>({asset,isOtc:otc,direction:'CALL',trendAligned:true,
    dataFresh:true,regimeOk:true,volatilityOk:true,confidence,edge});
  assert.equal(selectTimedDirectCandidates([candidate(84,100)],clock,0,otc).candidates.length,0);
  assert.equal(selectTimedDirectCandidates([candidate(85,strict.edge)],clock,0,otc).candidates.length,1);
  const fallbackMin=selectTimedDirectCandidates([candidate(85,fallback.edge)],clock+M15,clock,otc);
  assert.equal(fallbackMin.fallbackUsed,true,'85-point candidate may use bounded fallback after its wait');
  assert.equal(fallbackMin.candidates[0].confidence,85);
  assert.equal(selectTimedDirectCandidates([candidate(84,fallback.edge)],clock+M15,clock,otc).candidates.length,0);
}

// Exercise the real M5 candidate scorer in both markets, including its relaxed
// anti-silence path: an 86-point setup passes; a 78-point setup never passes.
const realM5Candidate=m5FreshCandidate;
emaLast=(closes,period)=>period===9?101:period===21?100:99;
rsiLast=()=>60;
macdHistLast=()=>0.5;
atrSeries=()=>Array(40).fill(10);
aggregateCandles=rows=>rows;
otcModeEnabled=()=>true;
regularModeEnabled=()=>true;
market.TEST={asset:'TEST',isOtc:false,payout:90};
market['TEST-OTC']={asset:'TEST-OTC',isOtc:true,payout:90};
for(const mode of ['REGULAR','OTC']){
  const asset=mode==='OTC'?'TEST-OTC':'TEST';
  ensureProfileEngine({timeframe:'M5',marketMode:mode});
  enterEngine('M5:'+mode);
  operation=null;queuedDirect=null;lastTimedEntryAt=0;lastSequenceEndAt=0;
  const boundary=Math.ceil(clock/M5)*M5;
  const rows=Array.from({length:90},(_,i)=>({from:boundary-(90-i)*M5,to:boundary-(89-i)*M5,
    open:100,close:100,high:103,low:98,confirmed:true}));
  rows.at(-1).close=102;
  rows.at(-1).high=104;
  candlesM5[asset]=rows;
  assert.equal(realM5Candidate(asset,boundary)?.confidence,86,mode+' valid M5 setup');
  rows.at(-1).open=102; // Removes the 8-point candle-direction contribution (86 -> 78).
  assert.equal(realM5Candidate(asset,boundary),null,mode+' strict M5 rejects 78');
  assert.equal(realM5Candidate(asset,boundary,{relaxed:true}),null,mode+' fallback M5 rejects 78');
}
`,context);

console.log('PASS: 85-point floor on M1/M5 Mercado/OTC strict and fallback paths; 3-minute M1 and native 5-minute M5 cadence; four isolated engine profiles; real M5 scorer rejects sub-85 fallback candidates.');
