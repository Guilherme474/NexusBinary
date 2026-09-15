const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const files = new Map();
const routes = new Map();
const app = {use(){},get(p,f){routes.set('GET '+p,f)},post(p,f){routes.set('POST '+p,f)},listen(){}};
const express=()=>app; express.json=()=>()=>{};
class WebSocket {static OPEN=1;}
const fakeFs={existsSync:p=>files.has(p),mkdirSync(){},readFileSync:p=>{if(!files.has(p))throw Error('ENOENT');return files.get(p)},writeFileSync:(p,v)=>files.set(p,v),renameSync:(a,b)=>{files.set(b,files.get(a));files.delete(a)},readdirSync:()=>[],unlinkSync:p=>files.delete(p)};
const context={assert,process:{env:{DATA_DIR:'/test'}},__dirname:'/test',Buffer,URL,URLSearchParams,
  setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},console:{log(){},warn(){},error(){}},
  require:name=>name==='express'?express:name==='ws'?WebSocket:name==='fs'?fakeFs:require(name)};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname,'server.js'),'utf8'),context);
const run=code=>vm.runInContext(code,context);
run(`
  let testTime=1800000000000;
  now=()=>testTime;
  connected=true;
  sendNexusPush=async()=>false;
  marketIsFresh=()=>true;m5MarketIsFresh=()=>true;
  ACTIVES.clear();ACTIVES.set(1,'TEST');ACTIVES.set(2,'TEST-OTC');
  market.TEST={isOtc:false,payout:90,updatedAt:testTime};
  market['TEST-OTC']={isOtc:true,payout:90,updatedAt:testTime};
  const candidate=asset=>({asset,isOtc:asset.endsWith('-OTC'),direction:'CALL',payout:90,confidence:99,edge:40,qualityScore:99,price:1});
  let analyzed=[];
  timedCandidate=(a)=>{analyzed.push(a);return candidate(a)};
  m5FreshCandidate=(a)=>{analyzed.push(a);return candidate(a)};
  nextTimedEntryAt=b=>b+strategyDuration();
  scheduleRecoveryTests=()=>{};resolveRecoveryTests=()=>{};
  selectImmediateG1Candidate=()=>({candidate:candidate(operation.asset)});
`);
let cases=0;
for(const tf of ['M1','M5'])for(const mode of ['OTC','REGULAR','BOTH'])for(const recovery of ['NONE','G1','G2']){
  context.input={timeframe:tf,marketMode:mode,recovery};
  run(`{
    setUserPrefs('alice',input);ensureProfileEngine(input);enterEngine(profileKey(input));
    operation=null;lastTimedEntryAt=0;lastSequenceEndAt=0;lastFinalizedAt=0;pairRecovery={};analyzed=[];
    const boundary=Math.floor(testTime/strategyDuration())*strategyDuration();
    if(input.timeframe==='M5')m5FreshScan(boundary);else scan(boundary);
    assert(operation,'accepted operation '+profileKey(input));
    assert.equal(operation.recoveryMode,input.recovery);
    assert.equal(operation.direct.timeframe,input.timeframe);
    assert.equal(analyzed.length,input.marketMode==='BOTH'?2:1);
    for(const asset of analyzed)assert(executionMarketAllowed(candidate(asset)),'pre-analysis market gate');
    for(const o of latestScan.opportunities)assert(executionMarketAllowed(o),'radar market');
    assert(executionMarketAllowed(operation),'active market');
    const original=operation;
    const oldPrefs=getUserPrefs('alice');
    setUserPrefs('bob',{timeframe:input.timeframe,marketMode:input.marketMode==='OTC'?'REGULAR':'OTC',recovery:input.recovery==='G2'?'NONE':'G2'});
    assert.deepEqual(getUserPrefs('alice'),oldPrefs);
    assert.equal(operation,original);
    assert.equal(recoveryMode(),input.recovery);
    const bad=candidate(input.marketMode==='OTC'?'TEST':'TEST-OTC');
    if(input.marketMode!=='BOTH'){assert.equal(startDirect({entryAt:testTime},bad),false);assert.equal(operation,original)}
    const duration=strategyDuration();
    const reference=operation.direct.entryAt-duration;
    const stageAsset=operation.asset;
    const store=input.timeframe==='M5'?candlesM5:candles;
    store[stageAsset]=[];
    testTime=operation.direct.expiryAt+OPERATION_DATA_TIMEOUT_MS+1;
    recoverStuckOperation();
    assert.equal(operation,original);assert.equal(operation.finalResult,null);assert.equal(operation.awaitingData,true);
    assert.equal(history.find(x=>x.id===original.id).result,'PENDING');
    finalize('DRAW','test_timeout');assert.equal(operation,original);
    const settle=()=>input.timeframe==='M5'?m5FreshResolveOperation():resolveOperation();
    const dir=operation.direction;
    let price=100;
    store[stageAsset]=[{from:reference,to:reference+duration,close:price,confirmed:true}];
    for(let stageIndex=0;stageIndex<3;stageIndex++){
      const stage=operation?.g2||operation?.g1||operation?.direct;
      if(!stage)break;
      const exit=dir==='CALL'?price-1:price+1;
      store[stageAsset].push({from:stage.entryAt,to:stage.expiryAt,close:exit,confirmed:false});
      testTime=stage.expiryAt+RESULT_SETTLE_DELAY_MS+1;
      assert.equal(settle(),false,'live/stale candle must wait');
      store[stageAsset].at(-1).confirmed=true;
      settle();price=exit;
      if(stageIndex===0){assert.equal(Boolean(operation),input.recovery!=='NONE');if(operation)assert.equal(operation.status,'MG1')}
      if(stageIndex===1){assert.equal(Boolean(operation),input.recovery==='G2');if(operation)assert.equal(operation.status,'MG2')}
    }
    assert.equal(operation,null);
    const final=history.find(x=>x.id===original.id);assert.equal(final.result,'LOSS');
    assert.equal(Boolean(final.g1),input.recovery!=='NONE');assert.equal(Boolean(final.g2),input.recovery==='G2');
    leaveEngine();
  }`);cases++;
}
run(`
  assert.equal(tradeResult('CALL',null,null),null);
  assert.equal(tradeResult('INVALID',1,1),null);
  assert.equal(tradeResult('CALL',NaN,NaN),null);
  assert.equal(tradeResult('PUT',1,1),'DRAW');
  for(const tf of ['M1','M5'])for(const terminal of [0,1,2])for(const outcome of ['WIN','DRAW']){
    const p={timeframe:tf,marketMode:'OTC',recovery:'G2'};
    setUserPrefs('terminal',p);ensureProfileEngine(p);enterEngine(profileKey(p));
    operation=null;startDirect({entryAt:Math.floor(testTime/strategyDuration())*strategyDuration()+strategyDuration()},candidate('TEST-OTC'));
    const id=operation.id,duration=strategyDuration(),store=tf==='M5'?candlesM5:candles;
    let close=10;store['TEST-OTC']=[{from:operation.direct.entryAt-duration,to:operation.direct.entryAt,close,confirmed:true}];
    for(let n=0;n<=terminal;n++){
      const stage=operation.g2||operation.g1||operation.direct;
      close=n===terminal?(outcome==='WIN'?close+1:close):close-1;
      store['TEST-OTC'].push({from:stage.entryAt,to:stage.expiryAt,close,confirmed:true});
      testTime=stage.expiryAt+RESULT_SETTLE_DELAY_MS+1;
      if(tf==='M5')m5FreshResolveOperation();else resolveOperation();
    }
    assert.equal(operation,null);
    assert.equal(history.find(x=>x.id===id).result,outcome==='DRAW'?'DRAW':['WIN_DIRECT','WIN_G1','WIN_G2'][terminal]);
    leaveEngine();
  }
  for(const tf of ['M1','M5']){
    const prefs={timeframe:tf,marketMode:'OTC',recovery:'NONE'};
    setUserPrefs('draw',prefs);ensureProfileEngine(prefs);enterEngine(profileKey(prefs));
    operation=null;startDirect({entryAt:Math.floor(testTime/strategyDuration())*strategyDuration()+strategyDuration()},candidate('TEST-OTC'));
    const op=operation,stage=op.direct,duration=strategyDuration(),store=tf==='M5'?candlesM5:candles;
    store[op.asset]=[{from:stage.entryAt-duration,to:stage.entryAt,close:7,confirmed:true},{from:stage.entryAt,to:stage.expiryAt,close:7,confirmed:true}];
    testTime=stage.expiryAt+RESULT_SETTLE_DELAY_MS;
    if(tf==='M5')m5FreshResolveOperation();else resolveOperation();
    assert.equal(operation,null);assert.equal(history.find(x=>x.id===op.id).result,'DRAW');
    leaveEngine();
  }
  const aliceBefore=JSON.stringify(getUserPrefs('alice'));
  saveState();loadState();assert.equal(JSON.stringify(getUserPrefs('alice')),aliceBefore);
  for(const [key,e] of Object.entries(engines))if(e.prefs)assert.equal(profileKey(e.prefs),key);
  assert.equal(sanitizeLegacyDraw({id:'fake',result:'DRAW',direct:{result:'PENDING'}}).result,'PENDING');
  assert.equal(sanitizeLegacyDraw({id:'real',result:'DRAW',direct:{result:'DRAW',entryPrice:2,exitPrice:2}}).result,'DRAW');
  const restartPrefs={timeframe:'M1',marketMode:'OTC',recovery:'NONE'};
  setUserPrefs('restart',restartPrefs);ensureProfileEngine(restartPrefs);enterEngine(profileKey(restartPrefs));
  operation=null;startDirect({entryAt:Math.floor(testTime/M1)*M1+M1},candidate('TEST-OTC'));
  const savedOp=operation,at=savedOp.direct.entryAt;
  candles['TEST-OTC']=Array.from({length:500},(_,i)=>({from:at+(i+10)*M1,to:at+(i+11)*M1,close:9,confirmed:true}));
  upsertCandle('TEST-OTC',{from:at-M1,to:at,close:4,confirmed:true});
  upsertCandle('TEST-OTC',{from:at,to:at+M1,close:5,confirmed:true});
  upsertCandle('TEST-OTC',{from:at,to:at+M1,close:4,confirmed:false});
  testTime=at+600*M1;
  assert.equal(confirmedStagePrices(savedOp.direct).exit,5,'retain old proof and reject stale live overwrite');
  let requested=null;ws={readyState:1,send:raw=>{requested=JSON.parse(raw)}};market['TEST-OTC'].activeId=2;
  requestOperationHistory('TEST-OTC');assert.equal(requested.msg.body.to,Math.floor((savedOp.direct.expiryAt+M1)/1000));
  candles['TEST-OTC']=[];recoverStuckOperation();assert.equal(savedOp.finalResult,null);
  saveState();leaveEngine();
  requireFirebaseUser=async req=>req.headers.authorization==='Bearer alice'?{uid:'alice'}:null;
`);
function response(){return{statusCode:200,status(c){this.statusCode=c;return this},set(){return this},json(v){this.body=v;return this}}}
(async()=>{
  for(const endpoint of ['/api/user-config','/web-api/config','/api/config']){
    const req={headers:{authorization:'Bearer alice'},body:{timeframe:'M5',marketMode:'OTC',recovery:'G1'}};
    const res=response();await routes.get('POST '+endpoint)(req,res);assert.equal(res.body.config.marketMode,'OTC');
  }
  for(const endpoint of ['/api/user-snapshot','/web-api/snapshot','/api/snapshot']){
    const res=response();await routes.get('GET '+endpoint)({headers:{authorization:'Bearer alice'}},res);
    assert.equal(res.body.config.marketMode,'OTC');assert.equal(res.body.config.timeframe,'M5');assert.equal(res.body.config.recovery,'G1');
  }
  const res=response();await routes.get('POST /api/user-config')({headers:{authorization:'Bearer alice'},body:{marketMode:'WRONG'}},res);assert.equal(res.statusCode,400);
  const restartContext={...context};vm.createContext(restartContext);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'server.js'),'utf8'),restartContext);
  vm.runInContext(`const prefs=getUserPrefs('restart');const op=engineData('M1',prefs).operation;assert(op);assert.equal(op.finalResult,null);assert.equal(op.awaitingData,true);assert.equal(prefs.marketMode,'OTC');`,restartContext);
  console.log('PASS: '+cases+' engine combinations; pre-analysis market gates; independent UIDs; NONE/G1/G2 transitions; missing/stale candles; real DRAW; restored state; shared Web/APK routes; invalid config');
})().catch(e=>{console.error(e);process.exitCode=1});
