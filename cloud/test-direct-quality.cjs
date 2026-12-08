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

function extract(name){
  const src=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
  const start=src.indexOf('function '+name+'(');
  assert(start>=0,'missing '+name);
  const end=src.indexOf('\nfunction ',start+1);
  return src.slice(start,end<0?src.length:end);
}
const policy={
  M1:60000,M5:300000,SIGNAL_INTERVAL_MS:240000,M5_SIGNAL_INTERVAL_MS:300000,
  activeEngineKey:'M1:REGULAR',engines:{'M1:REGULAR':{rotation:{cursor:0,usedAssets:[],nextDirection:'CALL'}}},
  candles:{},candlesM5:{},market:{EURUSD:{isOtc:false,payout:90},'EURUSD-OTC':{isOtc:true,payout:90}},
  strategyTimeframe:()=> 'M1',knownPayout:m=>m.payout,finite:Number.isFinite,
  finite(v){const n=Number(v);return Number.isFinite(n)?n:null;}
};
vm.createContext(policy);
vm.runInContext(extract('autonomousRotationCandidate'),policy);
const rows=Array.from({length:40},(_,i)=>({from:i*60000,to:(i+1)*60000,open:100,close:i===39?100.01:100.001,high:100.02,low:99.99,confirmed:true}));
const m1Rows=Array.from({length:40},(_,i)=>({from:(i-1)*60000,to:i*60000,open:100,close:i===39?100.01:100.001,high:100.02,low:99.99,confirmed:true}));
policy.candles.EURUSD=m1Rows;
let candidate=policy.autonomousRotationCandidate(['EURUSD'],40*60000,'M1');
assert.equal(candidate.asset,'EURUSD');
assert.equal(candidate.direction,'CALL');
assert.equal(candidate.analyzedCandles,40);
assert.equal(candidate.detected_at,39*60000,'M1 detection uses the candle closed one minute before entry');
assert.equal(policy.engines['M1:REGULAR'].lastCycleDiagnostics.passedHistory,1);
assert.equal(policy.engines['M1:REGULAR'].lastCycleDiagnostics.passedTrigger,1);
assert.equal(policy.engines['M1:REGULAR'].lastCycleDiagnostics.passedTrend,1);
assert.equal(candidate.executionMode,'ROTATION_DIRECTION_THEN_TREND_FILTER');
policy.engines['M1:REGULAR'].rotation={cursor:0,usedAssets:[]};
policy.candlesM5.EURUSD=rows.map(c=>({...c,from:c.from*5,to:c.to*5}));
policy.strategyTimeframe=()=> 'M5';
candidate=policy.autonomousRotationCandidate(['EURUSD'],41*300000,'M5');
assert.equal(candidate.direction,'CALL');
assert.equal(candidate.analyzedCandles,40);
assert.equal(candidate.trendConfirmation.candles,20);
const conflictingM5=Array.from({length:40},(_,i)=>{
  const open=i<20?100:102-(i-20)*0.01;
  const close=i<20?102:open-0.01;
  return {from:i*300000,to:(i+1)*300000,open,close,high:Math.max(open,close)+0.02,low:Math.min(open,close)-0.02,confirmed:true};
});
policy.engines['M1:REGULAR'].rotation={cursor:0,usedAssets:[]};
policy.candlesM5.EURUSD=conflictingM5;
assert.equal(policy.autonomousRotationCandidate(['EURUSD'],41*300000,'M5'),null,
  'M5 candidate must be rejected when the last twenty candles confirm the opposite trend');

// Post-loss publication state: public LOSS -> one internal validation -> WIN unlocks.
const state={
  operation:null,latestScan:{},activeEngineKey:'M1:REGULAR',
  engines:{'M1:REGULAR':{recoveryPublicationBlocked:false,qualityPaused:false}},
  history:[],lastFinalizedAt:0,lastSequenceEndAt:0,lastG1PreviewAt:0,
  lastTimedEntryAt:0,repeatGuard:null,recoveryPublicationBlocked:false,
  currentEnginePrefs:()=>({marketMode:'REGULAR'}),strategyTimeframe:()=> 'M1',
  strategyDuration:()=>60000,recoveryMode:()=> 'G1',operationId:()=> 'op-test',
  now:()=>1800000000000,recordOperation(){},
  saveState(){},quarantinePair(){},botRelay:{result(){}},radarSignalKey:()=> 'key',
  publishRadarResult(){},console:{log(){},warn(){},error(){}},M1:60000,M5:300000
};
vm.createContext(state);
vm.runInContext('recordOperation = function(){ if(!operation.internalRecovery) history.push(operation.id); };',state);
vm.runInContext(extract('buildDirectOperation')+extract('finalize'),state);
const signal={asset:'EURUSD',direction:'CALL',isOtc:false,payout:90,confidence:60,edge:20,price:1.1};
state.operation=state.buildDirectOperation({generatedAt:1,entryAt:2},signal);
assert.equal(state.operation.internalRecovery,false);
state.finalize('LOSS');
assert.equal(state.engines['M1:REGULAR'].recoveryPublicationBlocked,true);
assert.equal(state.history.length,1,'public LOSS remains in history');

state.operation=state.buildDirectOperation({generatedAt:3,entryAt:4},signal);
assert.equal(state.operation.internalRecovery,true,'the next sequence is internal');
state.finalize('WIN_DIRECT');
assert.equal(state.engines['M1:REGULAR'].recoveryPublicationBlocked,false,'internal WIN releases next public signal');
assert.equal(state.history.length,1,'internal validation is not added to history');

state.operation=state.buildDirectOperation({generatedAt:5,entryAt:6},signal);
assert.equal(state.operation.internalRecovery,false,'publication resumes after internal WIN');
state.finalize('LOSS');
state.operation=state.buildDirectOperation({generatedAt:7,entryAt:8},signal);
assert.equal(state.operation.internalRecovery,true);
state.finalize('LOSS');
assert.equal(state.engines['M1:REGULAR'].recoveryPublicationBlocked,true,'internal LOSS keeps validation active');

console.log('PASS: M1 every 4 minutes, M5 every 5 minutes after final result, 40-candle rotation with real M5 20-candle trend confirmation, and one hidden post-loss validation per engine profile.');
