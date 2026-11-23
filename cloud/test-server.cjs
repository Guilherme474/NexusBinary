const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const files = new Map();
const routes = new Map();
const app = {
  use(){},
  disable(){},
  get(p,...fns){routes.set('GET '+p,fns.at(-1))},
  post(p,...fns){routes.set('POST '+p,fns.at(-1))},
  listen(){}
};
const express=()=>app;
express.json=()=>()=>{};
class WebSocket { static OPEN=1; }
const fakeFs={
  existsSync:p=>files.has(p),
  mkdirSync(){},
  readFileSync:p=>{if(!files.has(p))throw Error('ENOENT');return files.get(p)},
  writeFileSync:(p,v)=>files.set(p,v),
  renameSync:(a,b)=>{files.set(b,files.get(a));files.delete(a)},
  readdirSync:()=>[],
  unlinkSync:p=>files.delete(p)
};
const context={
  assert,
  process:{env:{DATA_DIR:'/test'},on(){},exit(){}},
  __dirname:'/test',
  Buffer,URL,URLSearchParams,
  setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},
  console:{log(){},warn(){},error(){}},
  require:name=>name==='express'?express:name==='ws'?WebSocket:name==='fs'?fakeFs:require(name)
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname,'server.js'),'utf8'),context);
const run=code=>vm.runInContext(code,context);

run(`
  let testTime=1800000000000;
  now=()=>testTime;
  connected=true;
  sendNexusPush=async()=>false;
  sendNexusWebPush=async()=>false;
  marketIsFresh=()=>true;
  m5MarketIsFresh=()=>true;
  regularMarketUsable=()=>true;
  otcMarketUsable=()=>true;

  ACTIVES.clear();
  ACTIVES.set(1,'TEST');
  ACTIVES.set(2,'TEST-OTC');
  ASSET_TO_ID.clear();
  ASSET_TO_ID.set('TEST',1);
  ASSET_TO_ID.set('TEST-OTC',2);
  const liveProduct=(type)=>({instrumentType:type,listedNow:true,open:true,payout:90,metaUpdatedAt:testTime,payoutUpdatedAt:testTime,listedAt:testTime,schedule:[]});
  market.TEST={asset:'TEST',activeId:1,isOtc:false,open:true,payout:90,updatedAt:testTime,metaUpdatedAt:testTime,schedule:[],listedNow:true,listedAt:testTime,products:{'binary-option':liveProduct('binary-option')}};
  market['TEST-OTC']={asset:'TEST-OTC',activeId:2,isOtc:true,open:true,payout:90,updatedAt:testTime,metaUpdatedAt:testTime,schedule:[],listedNow:true,listedAt:testTime,products:{'turbo-option':liveProduct('turbo-option')}};
  candles.TEST=[];candles['TEST-OTC']=[];
  candlesM5.TEST=[];candlesM5['TEST-OTC']=[];

  const candidate=asset=>({
    asset,isOtc:asset.endsWith('-OTC'),direction:'CALL',payout:90,
    confidence:99,edge:40,qualityScore:150,price:1,rsi:60,
    trend:'Alta',momentum:'Forte',confirm:'OK',dataFresh:true,
    volatilityOk:true,regimeOk:true
  });

  timedCandidate=a=>candidate(a);
  m5FreshCandidate=a=>candidate(a);
  scheduleRecoveryTests=()=>{};
  resolveRecoveryTests=()=>{};
  pairIsQuarantined=()=>false;
`);

let cases=0;
run(`{
  const legacy=normalizeUserPrefs({timeframe:'M1',marketMode:'BOTH',recovery:'G2'});
  assert.equal(legacy.marketMode,'REGULAR','legacy BOTH migrates to REGULAR');
  const keys=requestedEngineKeys();
  assert(!keys.has('M1:BOTH')&&!keys.has('M5:BOTH'),'BOTH engines must not exist');
}`);
for(const tf of ['M1','M5']){
  for(const mode of ['OTC','REGULAR']){
    for(const viewRecovery of ['NONE','G1','G2']){
      context.input={timeframe:tf,marketMode:mode,recovery:viewRecovery};
      context.caseIndex=cases;
      run(`{
        const prefs=setUserPrefs('alice',input);
        assert.equal(prefs.recovery,input.recovery);
        assert.equal(profileKey(prefs), input.timeframe+':'+input.marketMode);

        const keys=requestedEngineKeys();
        assert(keys.has('M1:'+input.marketMode),'M1 permanent engine');
        assert(keys.has('M5:'+input.marketMode),'M5 permanent engine');

        enterEngine(profileKey(input));
        operation=null;queuedDirect=null;lastTimedEntryAt=0;lastSequenceEndAt=0;lastFinalizedAt=0;pairRecovery={};repeatGuard=null;
        history=history.filter(row=>String(row?.profileKey||'')!==String(activeEngineKey));
        const allowed=input.marketMode==='REGULAR'?'TEST':'TEST-OTC';
        const disallowed=input.marketMode==='REGULAR'?'TEST-OTC':'TEST';

        const entryAt=Math.floor(testTime/strategyDuration())*strategyDuration()+strategyDuration()+caseIndex*strategyDuration();
        const started=startDirect({generatedAt:testTime,entryAt,timeframe:input.timeframe},candidate(allowed));
        assert.equal(started,true,'start direct '+profileKey(input));
        assert(operation,'operation exists');
        assert.equal(operation.recoveryMode,'G2','engine always executes to G2');
        assert.equal(operation.direct.timeframe,input.timeframe);
        const original=operation;

        // Recovery selector is view-only and cannot fork/replace the current sequence.
        const alt=input.recovery==='NONE'?'G1':'NONE';
        setUserPrefs('alice',{...input,recovery:alt});
        assert.equal(profileKey(getUserPrefs('alice')),input.timeframe+':'+input.marketMode);
        assert.equal(operation,original);
        assert.equal(recoveryMode(),'G2');

        // One active sequence per engine; a second DIRECT cannot overlap it.
        assert.equal(startDirect({generatedAt:testTime,entryAt:entryAt+strategyDuration(),timeframe:input.timeframe},candidate(allowed)),false);
        assert.equal(operation,original);

        if(input.marketMode!=='BOTH'){
          assert.equal(executionMarketAllowed(candidate(disallowed)),false,'market isolation');
        }

        // Canonical G2 row projects correctly for NONE/G1/G2.
        const row={
          id:'projection-'+caseIndex,profileKey:profileKey(input),timeframe:input.timeframe,
          asset:allowed,isOtc:allowed.endsWith('-OTC'),market:allowed.endsWith('-OTC')?'OTC':'REGULAR',
          result:'WIN_G2',direct:{result:'LOSS'},g1:{result:'LOSS'},g2:{result:'WIN'}
        };
        assert.equal(projectHistoryRow(row,'NONE').result,'LOSS');
        assert.equal(projectHistoryRow(row,'G1').result,'LOSS');
        assert.equal(projectHistoryRow(row,'G2').result,'WIN_G2');

        operation=null;queuedDirect=null;
        leaveEngine();
      }`);
      cases++;
    }
  }
}

// Confirmed-result invariants and stale-release behavior.
run(`{
  const prefs={timeframe:'M1',marketMode:'OTC',recovery:'NONE'};
  setUserPrefs('proof',prefs);
  enterEngine(profileKey(prefs));
  operation=null;queuedDirect=null;repeatGuard=null;
  history=history.filter(row=>String(row?.profileKey||'')!==String(activeEngineKey));
  const at=Math.floor(testTime/M1)*M1+M1;
  assert(startDirect({generatedAt:testTime,entryAt:at,timeframe:'M1'},candidate('TEST-OTC')));
  const id=operation.id, stage=operation.direct;
  candles['TEST-OTC']=[
    {from:at-M1,to:at,close:7,confirmed:true},
    {from:at,to:at+M1,close:7,confirmed:false}
  ];
  testTime=stage.expiryAt+RESULT_SETTLE_DELAY_MS+1;
  assert.equal(resolveOperation(),false,'unconfirmed result must stay pending');
  assert(operation);
  candles['TEST-OTC'][1].confirmed=true;
  assert.equal(resolveOperation(),true);
  assert.equal(operation,null);
  assert.equal(history.find(x=>x.id===id).result,'DRAW');

  // Missing candle never becomes DRAW; stale lock is released as PENDING.
  testTime+=M1;
  candles['TEST-OTC'].push({from:stage.expiryAt,to:stage.expiryAt+M1,close:7,confirmed:true});
  const at2=Math.floor(testTime/M1)*M1+M1;
  assert(startDirect({generatedAt:testTime,entryAt:at2,timeframe:'M1'},candidate('TEST-OTC')));
  const staleId=operation.id;
  candles['TEST-OTC']=[];
  testTime=operation.direct.expiryAt+STALE_OPERATION_RELEASE_M1_MS+OPERATION_DATA_TIMEOUT_MS+1;
  recoverStuckOperation();
  assert.equal(operation,null,'stale operation lock released');
  const staleRow=history.find(x=>x.id===staleId);
  assert(staleRow);
  assert.equal(staleRow.result,'PENDING');
  assert.equal(staleRow.reason,'stale_operation_released_pending_reconciliation');
  leaveEngine();
}`);

// History clearing is timeframe scoped and preserves active IDs.
// Isolate the fake daily-history store from records produced by earlier engine cases.
run(`{
  const date=saoPauloDateKey(testTime-1000);
  const dailyFile=dailyHistoryFile(date);
  if(dailyFile&&fs.existsSync(dailyFile))fs.unlinkSync(dailyFile);
  history=[
    {id:'m1-old',timeframe:'M1',direct:{timeframe:'M1',entryAt:testTime-1000},result:'WIN_DIRECT',profileKey:'M1:OTC'},
    {id:'m5-old',timeframe:'M5',direct:{timeframe:'M5',entryAt:testTime-1000},result:'LOSS',profileKey:'M5:OTC'}
  ];
  const out=clearHistoryByTimeframe(date,'M1');
  assert.equal(out.removed,1);
  assert.equal(history.some(x=>x.id==='m1-old'),false);
  assert.equal(history.some(x=>x.id==='m5-old'),true);
}`);

// Exact history-slot cleanup removes only the requested M5 OTC minute.
run(`{
  for (const e of Object.values(engines)) { e.operation=null; e.queuedDirect=null; }
  const targetAt=Math.floor(testTime/M5)*M5;
  const keepAt=targetAt+M5;
  history=[
    {id:'drop-1450',timeframe:'M5',profileKey:'M5:OTC',asset:'TEST-OTC',isOtc:true,market:'OTC',result:'PENDING',direct:{timeframe:'M5',entryAt:targetAt,result:'PENDING'}},
    {id:'keep-next',timeframe:'M5',profileKey:'M5:OTC',asset:'TEST-OTC',isOtc:true,market:'OTC',result:'WIN_DIRECT',direct:{timeframe:'M5',entryAt:keepAt,result:'WIN'}},
    {id:'keep-regular',timeframe:'M5',profileKey:'M5:REGULAR',asset:'TEST',isOtc:false,market:'REGULAR',result:'WIN_DIRECT',direct:{timeframe:'M5',entryAt:targetAt,result:'WIN'}}
  ];
  const date=saoPauloDateKey(targetAt);
  const out=removeHistorySlot(date,'M5','OTC',targetAt);
  assert.equal(out.removed,1);
  assert.equal(history.some(x=>x.id==='drop-1450'),false);
  assert.equal(history.some(x=>x.id==='keep-next'),true);
  assert.equal(history.some(x=>x.id==='keep-regular'),true);
}`);

// Web history clear is private to one user and never deletes canonical history.
run(`{
  const date=saoPauloDateKey(testTime);
  history=[
    {id:'shared-m1',timeframe:'M1',profileKey:'M1:OTC',asset:'TEST-OTC',isOtc:true,result:'WIN_DIRECT',direct:{timeframe:'M1',entryAt:testTime-5000,result:'WIN'}},
    {id:'shared-m5',timeframe:'M5',profileKey:'M5:OTC',asset:'TEST-OTC',isOtc:true,result:'LOSS',direct:{timeframe:'M5',entryAt:testTime-5000,result:'LOSS'}}
  ];
  setUserHistoryClear('alice',date,'M1',[]);
  assert.equal(history.length,2,'canonical history preserved');
  assert.equal(applyUserHistoryClear(history,'alice',date,'M1').some(x=>x.id==='shared-m1'),false,'alice M1 hidden');
  assert.equal(applyUserHistoryClear(history,'bob',date,'M1').some(x=>x.id==='shared-m1'),true,'bob still sees M1');
  assert.equal(applyUserHistoryClear(history,'alice',date,'M5').some(x=>x.id==='shared-m5'),true,'alice M5 untouched');
}`);

// Legacy BOTH and specific market records for the same slot must collapse to one signal.
run(`{
  const at=testTime-9000;
  const rows=[
    {id:'legacy-both',timeframe:'M1',profileKey:'M1:BOTH',asset:'TEST-OTC',isOtc:true,market:'OTC',result:'WIN_DIRECT',direct:{timeframe:'M1',entryAt:at,result:'WIN'}},
    {id:'specific-otc',timeframe:'M1',profileKey:'M1:OTC',asset:'TEST-OTC',isOtc:true,market:'OTC',result:'WIN_DIRECT',direct:{timeframe:'M1',entryAt:at,result:'WIN'}}
  ];
  const scoped=historyForProfile(rows,{timeframe:'M1',marketMode:'OTC',recovery:'G2'});
  assert.equal(scoped.length,1,'one signal per timeframe/market slot');
  assert.equal(scoped[0].id,'specific-otc','specific market profile wins over legacy BOTH');
}`);

// History clear is isolated by selected market engine as well as timeframe.
run(`{
  const date=saoPauloDateKey(testTime);
  history=[
    {id:'reg-m1',timeframe:'M1',profileKey:'M1:REGULAR',asset:'TEST',isOtc:false,result:'WIN_DIRECT',direct:{timeframe:'M1',entryAt:testTime-5000,result:'WIN'}},
    {id:'otc-m1',timeframe:'M1',profileKey:'M1:OTC',asset:'TEST-OTC',isOtc:true,result:'WIN_DIRECT',direct:{timeframe:'M1',entryAt:testTime-5000,result:'WIN'}}
  ];
  setUserHistoryClear('profile-clear',date,'M1',[],'REGULAR');
  const reg=applyUserHistoryClear(historyForProfile(history,{timeframe:'M1',marketMode:'REGULAR',recovery:'G2'}),'profile-clear',date,'M1','REGULAR');
  const otc=applyUserHistoryClear(historyForProfile(history,{timeframe:'M1',marketMode:'OTC',recovery:'G2'}),'profile-clear',date,'M1','OTC');
  assert.equal(reg.length,0,'REGULAR clear hides only REGULAR profile');
  assert.equal(otc.some(x=>x.id==='otc-m1'),true,'OTC profile remains visible');
}`);

// Four execution profiles are permanent and independent of the UI selection.
run(`{
  setUserPrefs('four',{timeframe:'M1',marketMode:'OTC',recovery:'G2'});
  const expected=['M1:REGULAR','M5:REGULAR','M1:OTC','M5:OTC'].sort();
  assert.deepEqual([...requestedEngineKeys()].sort(),expected);
  setUserPrefs('four',{timeframe:'M5',marketMode:'REGULAR',recovery:'NONE'});
  assert.deepEqual([...requestedEngineKeys()].sort(),expected,'UI selection cannot stop engines');
}`);

// Repeat guard blocks only the same pair+direction until one new closed candle exists.
run(`{
  enterEngine('M1:OTC');
  operation=null;queuedDirect=null;
  const end=testTime-M1;
  repeatGuard={asset:'TEST-OTC',direction:'CALL',sequenceEndAt:end,finalizedAt:end,result:'WIN_DIRECT'};
  candles['TEST-OTC']=[{from:end-M1,to:end,close:1,confirmed:true}];
  assert.equal(repeatGuardAllows(candidate('TEST-OTC'),testTime),false,'stale same pair+direction blocked');
  assert.equal(repeatGuardAllows({...candidate('TEST-OTC'),direction:'PUT'},testTime),true,'opposite direction remains available');
  candles['TEST-OTC'].push({from:end,to:end+M1,close:1.01,confirmed:true});
  assert.equal(repeatGuardAllows(candidate('TEST-OTC'),testTime),true,'same pair+direction returns after new closed candle');
  repeatGuard=null;
  leaveEngine();
}`);

// Engine status remains independently available for both timeframes.
run(`{
  setUserPrefs('status',{timeframe:'M1',marketMode:'OTC',recovery:'G2'});
  requestedEngineKeys();
  const m1=ensureProfileEngine({timeframe:'M1',marketMode:'OTC',recovery:'G2'});
  const m5=ensureProfileEngine({timeframe:'M5',marketMode:'OTC',recovery:'G2'});
  m1.lastTickAt=testTime;m1.lastScanAt=testTime;
  m5.lastTickAt=testTime;m5.lastScanAt=testTime;
  const a=engineStatusForUser('M1',{timeframe:'M1',marketMode:'OTC',recovery:'NONE'});
  const b=engineStatusForUser('M5',{timeframe:'M1',marketMode:'OTC',recovery:'NONE'});
  assert.equal(a.active,true);assert.equal(b.active,true);
}`);

run(`{
  enterEngine('M1:OTC');

  const otc=ensureProductState('TEST-OTC','turbo-option');
  Object.assign(otc,{listedNow:true,open:true,payout:90,metaUpdatedAt:testTime,payoutUpdatedAt:testTime,schedule:[]});
  refreshMarketAggregate('TEST-OTC');
  assert.equal(platformTradeableNow('TEST-OTC'),true,'open IQ OTC pair allowed');

  otc.listedNow=false;refreshMarketAggregate('TEST-OTC');
  assert.equal(platformTradeableNow('TEST-OTC'),false,'OTC absent from all live products blocked');
  Object.assign(otc,{listedNow:true,open:false});refreshMarketAggregate('TEST-OTC');
  assert.equal(platformTradeableNow('TEST-OTC'),false,'closed OTC product blocked');
  Object.assign(otc,{open:true,metaUpdatedAt:testTime-MARKET_META_MAX_AGE_MS-1});refreshMarketAggregate('TEST-OTC');
  assert.equal(platformTradeableNow('TEST-OTC'),false,'stale OTC product blocked');
  Object.assign(otc,{metaUpdatedAt:testTime,payout:90});refreshMarketAggregate('TEST-OTC');

  enterEngine('M1:REGULAR');
  const binary=ensureProductState('TEST','binary-option');
  Object.assign(binary,{listedNow:true,open:true,payout:90,metaUpdatedAt:testTime,payoutUpdatedAt:testTime,schedule:[]});
  refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),true,'open binary regular pair allowed');

  binary.open=false;refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),false,'closed binary product blocks when no alternative exists');

  const digital=ensureProductState('TEST','digital-option');
  Object.assign(digital,{listedNow:true,open:true,payout:88,metaUpdatedAt:testTime,payoutUpdatedAt:testTime,schedule:[]});
  refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),true,'digital keeps pair operable when binary is closed');
  assert.equal(market.TEST.preferredInstrumentType,'digital-option');

  digital.open=false;
  const blitz=ensureProductState('TEST','blitz-option');
  Object.assign(blitz,{listedNow:true,open:true,payout:86,metaUpdatedAt:testTime,payoutUpdatedAt:testTime,schedule:[]});
  refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),true,'blitz keeps pair operable when binary and digital are closed');

  blitz.payout=MIN_PAYOUT-1;refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),false,'all open products below minimum or closed blocks pair');

  Object.assign(binary,{listedNow:true,open:true,payout:90,metaUpdatedAt:testTime,schedule:[{open:Math.floor((testTime-10*M1)/1000),close:Math.floor((testTime-M1)/1000)}]});
  refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),false,'closed schedule blocks product even when open flag is true');

  Object.assign(binary,{listedNow:true,open:true,payout:90,metaUpdatedAt:testTime,schedule:[]});
  digital.listedNow=false;digital.open=false;
  blitz.listedNow=false;blitz.open=false;
  refreshMarketAggregate('TEST');
  leaveEngine();
}`);

run(`{
  assert.equal(iqCodeToAsset('EURTHBOTC'),'EUR/THB-OTC');
  assert.equal(iqCodeToAsset('USDZAR-OTC'),'USD/ZAR-OTC');
  assert.equal(iqCodeToAsset('USDSGD_OTC'),'USD/SGD-OTC');
  assert.equal(iqCodeToAsset('USDMXN-OTC'),'USD/MXN-OTC');
  assert.equal(iqCodeToAsset('PENUSDOTC'),'PEN/USD-OTC');
  assert.equal(iqCodeToAsset('OPENAIOTC'),null,'non-FX OTC asset excluded from FX engine');
}`);

run(`{
  webPushTokens={
    regular:{tokens:['r']},
    otc:{tokens:['o']}
  };
  userPreferences.regular=normalizeUserPrefs({timeframe:'M1',marketMode:'REGULAR',recovery:'G2'});
  userPreferences.otc=normalizeUserPrefs({timeframe:'M1',marketMode:'OTC',recovery:'G2'});
  assert.deepEqual(webPushTargetsForSignal('TEST','M1','REGULAR').map(x=>x.uid),['regular']);
  assert.deepEqual(webPushTargetsForSignal('TEST-OTC','M1','OTC').map(x=>x.uid),['otc']);
}`);

run(`{
  const sent=[];
  const originalSend=send;
  send=(payload)=>sent.push(payload);
  subscribeCommission();
  send=originalSend;
  const types=sent.map(x=>x?.msg?.params?.routingFilters?.instrument_type).sort();
  assert.deepEqual(types,['binary-option','blitz-option','digital-option','turbo-option'],'all option commission feeds subscribed');
}`);

run(`{
  enterEngine('M1:REGULAR');
  const openFrom=Math.floor((testTime-M1)/1000),openTo=Math.floor((testTime+10*M1)/1000);

  market['EUR/USD']={...(market['EUR/USD']||{}),asset:'EUR/USD',activeId:1,isOtc:false,products:{}};
  emitDigitalUnderlyings({underlying:[{underlying:'EURUSD',schedule:[{open:openFrom,close:openTo}],payout:0.87}]});
  const digital=market['EUR/USD'].products['digital-option'];
  assert.equal(digital.listedNow,true);
  assert.equal(digital.open,true);
  assert.equal(digital.payout,87);

  emitBlitzInstruments({instruments:[{name:'EURUSD',active_id:1,schedule:[{open:openFrom,close:openTo}],payout:0.85,enabled:true}]});
  const blitz=market['EUR/USD'].products['blitz-option'];
  assert.equal(blitz.listedNow,true);
  assert.equal(blitz.open,true);
  assert.equal(blitz.payout,85);

  emitCommission({active_id:1,commission:{value:0.12}},'nexus-digital-option-commission');
  assert.equal(market['EUR/USD'].products['digital-option'].payout,88,'digital commission refreshes digital payout only');
  leaveEngine();
}`);

run(`{
  enterEngine('M1:REGULAR');
  const before=JSON.stringify(market.TEST);
  const d=assetTradeabilityDiagnostic('TEST','M1',{coverRecovery:true});
  assert.equal(typeof d.reason,'string');
  assert.equal(JSON.stringify(market.TEST),before,'diagnostic must not mutate market state');

  const snap=marketDiagnosticsSnapshot('M1','REGULAR');
  assert.equal(snap.timeframe,'M1');
  assert.equal(snap.marketMode,'REGULAR');
  assert.equal(typeof snap.reasons,'object');
  assert.equal(JSON.stringify(market.TEST),before,'diagnostic snapshot must stay read-only');
  leaveEngine();
}`);

run(`{
  const before=JSON.stringify(market.TEST);
  const raw={binary:{actives:{1:{name:'EURUSD',enabled:true}}},secret_token:'must-not-copy'};
  recordIqRawDiagnostic('initialization',raw,'nexus-market-meta');
  assert.equal(iqRawDiagnostics.initialization.requestId,'nexus-market-meta');
  assert.equal(iqRawDiagnostics.initialization.sample.secret_token,undefined,'sensitive diagnostic keys excluded');
  assert.equal(JSON.stringify(market.TEST),before,'raw diagnostics must not mutate market state');

  const root={name:'test-event',request_id:'diag-test',msg:{a:1}};
  recordIqMessageEnvelope(root);
  assert.equal(iqRawDiagnostics.lastMessages.at(-1).name,'test-event');
  assert.equal(JSON.stringify(market.TEST),before,'message envelope diagnostics must stay read-only');
}`);

run(`{
  const sent=[];
  const originalSend=send;
  const originalWs=ws;
  ws={readyState:WebSocket.OPEN};
  send=(payload)=>sent.push(payload);
  requestMarketMeta();
  send=originalSend;
  ws=originalWs;

  const digital=sent.find(x=>x?.request_id==='nexus-digital-underlyings');
  assert(digital,'digital catalogue request sent');
  assert.equal(digital.msg.name,'digital-option-instruments.get-underlying-list');
  assert.equal(digital.msg.version,'3.0');
  assert.equal(digital.msg.body.filter_suspended,true);

  const init=sent.find(x=>x?.request_id==='nexus-market-meta');
  assert.equal(init.msg.version,'4.0');

  const payoutReqs=sent.filter(x=>String(x?.request_id||'').startsWith('nexus-profit-'));
  assert.equal(payoutReqs.length,4,'all payout feeds requested');
}`);

run(`{
  testTime=1800000000000;
  now=()=>testTime;
  const openFrom=Math.floor((testTime-M1)/1000), openTo=Math.floor((testTime+10*M1)/1000);

  market.TEST={asset:'TEST',activeId:1,isOtc:false,open:false,payout:null,updatedAt:testTime,products:{}};
  ACTIVES.set(1,'TEST');

  emitInitialization({
    binary:{actives:{}},
    turbo:{actives:{}},
    blitz:{actives:{1:{name:'EURUSD',active_id:1,is_suspended:false,schedule:[[openFrom,openTo]]}}}
  });
  // TEST can be remapped by the real FX name; verify blitz parser on EUR/USD.
  assert(market['EUR/USD']?.products?.['blitz-option']?.listedNow===true,'blitz parsed from initialization');
  assert.equal(market['EUR/USD'].products['blitz-option'].open,true,'array schedule treated as open');

  emitTradingGroupParams({commissions:[{active_id:1,value:0.12}]},'nexus-profit-blitz-option');
  assert.equal(market['EUR/USD'].products['blitz-option'].payout,88,'blitz payout parsed');

  emitDigitalUnderlyings({underlying:[{active_id:1,underlying:'EURUSD',is_suspended:false,schedule:[[openFrom,openTo]]}]});
  assert.equal(market['EUR/USD'].products['digital-option'].listedNow,true);
  assert.equal(market['EUR/USD'].products['digital-option'].open,true);

  emitTradingGroupParams({spot_profits:[{active_id:1,profit:0.87}]},'nexus-profit-digital-option');
  assert.equal(market['EUR/USD'].products['digital-option'].payout,87,'digital payout parsed');
}`);

run(`{
  enterEngine('M1:REGULAR');
  testTime=1800000000000;
  now=()=>testTime;
  marketIsFresh=()=>true;
  m5MarketIsFresh=()=>true;

  market.TEST={asset:'TEST',activeId:1,isOtc:false,open:false,payout:null,products:{
    'binary-option':{instrumentType:'binary-option',listedNow:false,open:false,payout:null,metaUpdatedAt:0,listedAt:0,schedule:[]},
    'turbo-option':{instrumentType:'turbo-option',listedNow:false,open:false,payout:null,metaUpdatedAt:0,listedAt:0,schedule:[]},
    'digital-option':{instrumentType:'digital-option',listedNow:false,open:false,payout:null,metaUpdatedAt:0,listedAt:0,schedule:[]},
    'blitz-option':{instrumentType:'blitz-option',listedNow:false,open:false,payout:null,metaUpdatedAt:0,listedAt:0,schedule:[]}
  }};
  ACTIVES.set(1,'TEST');
  assert.equal(platformTradeableNow('TEST'),true,'regular live feed fallback allowed when IQ catalogue has no representation');
  const d=assetTradeabilityDiagnostic('TEST','M1',{coverRecovery:true});
  assert.equal(d.usable,true);
  assert.equal(d.reason,'regular_live_feed_fallback');

  market.TEST.products['binary-option'].metaUpdatedAt=testTime;
  assert.equal(platformTradeableNow('TEST'),false,'explicit current catalogue evidence still blocks closed regular product');
  leaveEngine();
}`);

const nodeCrypto=require('node:crypto');
const pair=nodeCrypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const challenge='nexus-web-device-proof-test';
const signer=nodeCrypto.createSign('SHA256');signer.update(challenge);signer.end();
const signature=signer.sign({key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
context.securityPublicKey=pair.publicKey.export({format:'der',type:'spki'}).toString('base64');
context.securityChallenge=challenge;
context.securitySignature=signature;
run(`{
  assert.equal(verifyDeviceSignature(securityPublicKey,securityChallenge,securitySignature),true,'WebCrypto P-256 proof accepted');
  assert.equal(verifyDeviceSignature(securityPublicKey,securityChallenge,Buffer.from('bad').toString('base64')),false,'invalid device proof rejected');
  assert.equal(allowedWebOrigin('https://nexusbinary.up.railway.app'),true);
  assert.equal(allowedWebOrigin('https://evil.example.com'),false);
}`);

const authReq={headers:{},query:{},socket:{remoteAddress:'127.0.0.1'},method:'GET',path:'/api/state'};
const authRes={statusCode:200,body:null,status(c){this.statusCode=c;return this},json(v){this.body=v;return this}};
context.authReq=authReq;context.authRes=authRes;
run(`{
  let passed=false;
  apiAuth(authReq,authRes,()=>{passed=true});
  assert.equal(passed,false);
  assert.equal(authRes.statusCode,503);
  assert.equal(authRes.body.error,'legacy_api_disabled');
}`);

const serverSource = fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
const updateRoutePos = serverSource.indexOf('app.get("/api/app-update"');
const apiAuthPos = serverSource.indexOf('app.use("/api", apiAuth);');
assert.ok(updateRoutePos >= 0, 'app-update route must exist');
assert.ok(apiAuthPos >= 0, 'apiAuth middleware must exist');
assert.ok(updateRoutePos < apiAuthPos, 'app-update must stay public so legacy APKs can discover secure updates');

run(`{
  const batchRows=[
    {id:'startup-batch-1',entryAt:Date.parse('2026-09-15T12:00:00-03:00'),result:'WIN_DIRECT'},
    {id:'startup-batch-2',entryAt:Date.parse('2026-09-15T12:01:00-03:00'),result:'LOSS'},
    {id:'startup-batch-3',entryAt:Date.parse('2026-09-16T12:00:00-03:00'),result:'WIN_DIRECT'}
  ];
  const migrated=archiveHistoryRecordsBatch(batchRows);
  assert.equal(migrated.archived,3);
  assert.equal(migrated.days,2);
  assert.equal(readDailyHistory('2026-09-15').filter(x=>String(x.id).startsWith('startup-batch-')).length,2);
  assert.equal(readDailyHistory('2026-09-16').filter(x=>String(x.id).startsWith('startup-batch-')).length,1);
}`);
assert.ok(!serverSource.includes('for (const row of history) archiveHistoryRecord(row)'), 'startup must not archive history one record at a time');


run(`{
  const at=1800000000000;
  const stale={id:'stale-m5-regular',timeframe:'M5',profileKey:'M5:REGULAR',asset:'TEST',isOtc:false,market:'REGULAR',result:'PENDING',
    direct:{timeframe:'M5',entryAt:at-12*M1,expiryAt:at-11*M1}};
  const recent={...stale,id:'recent-m5-regular',direct:{timeframe:'M5',entryAt:at-5*M1,expiryAt:at-4*M1}};
  const missing={...stale,id:'missing-m5-cloud',cloudRecordMissing:true,direct:{timeframe:'M5',entryAt:at-1*M1,expiryAt:at}};
  const otc={...stale,id:'m5-otc',profileKey:'M5:OTC',asset:'TEST-OTC',isOtc:true,market:'OTC'};
  const m1={...stale,id:'m1-regular',timeframe:'M1',profileKey:'M1:REGULAR',direct:{timeframe:'M1',entryAt:at-12*M1,expiryAt:at-11*M1}};
  const win={...stale,id:'valid-m5-win',result:'WIN_DIRECT'};
  assert.equal(isStaleM5RegularPendingHistoryRow(stale,at),true,'expired M5 Mercado pending is stale');
  assert.equal(isStaleM5RegularPendingHistoryRow(missing,at),true,'explicit missing-cloud marker is stale');
  assert.equal(isStaleM5RegularPendingHistoryRow(recent,at),false,'fresh M5 pending remains visible');
  assert.equal(isStaleM5RegularPendingHistoryRow(otc,at),false,'M5 OTC is never filtered');
  assert.equal(isStaleM5RegularPendingHistoryRow(m1,at),false,'M1 is never filtered');
  assert.equal(isStaleM5RegularPendingHistoryRow(win,at),false,'finalized M5 results remain visible');
  const filtered=filterStaleM5RegularPendingHistory([stale,recent,missing,otc,m1,win],{timeframe:'M5',marketMode:'REGULAR'});
  assert.deepEqual(filtered.map(x=>x.id),['recent-m5-regular','m5-otc','m1-regular','valid-m5-win']);
  assert.equal(filterStaleM5RegularPendingHistory([stale],{timeframe:'M5',marketMode:'OTC'}).length,1,'OTC view bypasses the regular-market filter');
}`);
console.log('PASS: '+cases+' M1/M5 x market x history-recovery combinations; fixed-G2 execution; no overlap; confirmed results; stale release; timeframe clear; parallel engine status; Web device proof; strict origins; legacy API closed by default; public legacy update discovery; batched startup history migration');

require('./test-direct-quality.cjs');


