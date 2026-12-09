const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(),'nexus-server-test-'));
const SIGNAL_AUDIT_TEST_FILE = path.join(TEST_DATA_DIR,'nexus-signal-audit.jsonl');

const files = new Map();
const routes = new Map();
const app = {
  use(){},
  disable(){},
  get(p,...fns){routes.set('GET '+p,fns.at(-1))},
  post(p,...fns){routes.set('POST '+p,fns.at(-1))},
  patch(p,...fns){routes.set('PATCH '+p,fns.at(-1))},
  delete(p,...fns){routes.set('DELETE '+p,fns.at(-1))},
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
  appendFileSync:(p,v)=>files.set(p,(files.get(p)||"")+v),
  renameSync:(a,b)=>{files.set(b,files.get(a));files.delete(a)},
  readdirSync:()=>[],
  unlinkSync:p=>files.delete(p)
};
const context={
  assert,
  process:{env:{DATA_DIR:TEST_DATA_DIR},on(){},exit(){}},
  __dirname:'/test',realFs:fs,auditFile:SIGNAL_AUDIT_TEST_FILE,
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

  // Per-timeframe live timestamps must override stale persisted candle tails.
  market.TEST.lastCandleAtM1=testTime;
  candles.TEST=[{from:testTime-10*M1,to:testTime-9*M1,confirmed:true}];
  assert.equal(marketIsFresh('TEST'),true,'fresh M1 feed timestamp overrides stale candle cache tail');
  market.TEST.lastCandleAtM5=testTime;
  candlesM5.TEST=[{from:testTime-10*M5,to:testTime-9*M5,confirmed:true}];
  assert.equal(m5MarketIsFresh('TEST'),true,'fresh M5 feed timestamp overrides stale candle cache tail');

  // OTC catalog may omit a tradeable product while its native feed is fresh.
  enterEngine('M1:OTC');
  market['TEST-OTC'].products={};
  liveFeedHealth.M1.OTC.count=1;liveFeedHealth.M1.OTC.at=testTime;
  assert.equal(platformTradeableNow('TEST-OTC',{coverRecovery:true}),true,
    'fresh OTC live feed is eligible when no explicit market suspension/closure exists');
  market['TEST-OTC'].products={'turbo-option':{...liveProduct('turbo-option'),open:false,availabilitySource:{suspended:true}}};
  assert.equal(platformTradeableNow('TEST-OTC',{coverRecovery:true}),false,
    'explicit OTC suspension must still block entries');
  market['TEST-OTC'].products={};
  leaveEngine();

  // Empty native candle buffers must be visible as a waiting-history reason.
  enterEngine('M1:REGULAR');
  operation=null;queuedDirect=null;lastScanBoundary=0;
  scanEngineTick();
  assert.equal(latestScan.signalRejectedReason,'waiting_history');
  scan(testTime);
  assert.equal(latestScan.signalRejectedReason,'strategies_reset_waiting_new_rules');
  leaveEngine();
  enterEngine('M5:OTC');
  operation=null;queuedDirect=null;lastScanBoundary=0;
  m5FreshTick();
  assert.equal(latestScan.signalRejectedReason,'warming_m5_native_history');
  m5FreshScan(testTime);
  assert.equal(latestScan.signalRejectedReason,'strategies_reset_waiting_new_rules');
  leaveEngine();

  const candidate=asset=>({
    asset,isOtc:asset.endsWith('-OTC'),direction:'CALL',payout:90,
    confidence:99,edge:40,qualityScore:150,price:1,rsi:60,trendAligned:true,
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
  assert.equal(legacy.recovery,'G1','legacy G2 preference is capped at G1');
  const keys=requestedEngineKeys();
  assert(!keys.has('M1:BOTH')&&!keys.has('M5:BOTH'),'BOTH engines must not exist');
}`);
for(const tf of ['M1','M5']){
  for(const mode of ['OTC','REGULAR']){
    for(const viewRecovery of ['NONE','G1']){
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
        assert.equal(operation.recoveryMode,'G1','autonomous engine is capped at G1');
        assert.equal(operation.direct.timeframe,input.timeframe);
        const original=operation;

        // Recovery selector is view-only and cannot fork/replace the current sequence.
        const alt=input.recovery==='NONE'?'G1':'NONE';
        setUserPrefs('alice',{...input,recovery:alt});
        assert.equal(profileKey(getUserPrefs('alice')),input.timeframe+':'+input.marketMode);
        assert.equal(operation,original);
        assert.equal(recoveryMode(),'G1');

        // One active sequence per engine; a second DIRECT cannot overlap it.
        assert.equal(startDirect({generatedAt:testTime,entryAt:entryAt+strategyDuration(),timeframe:input.timeframe},candidate(allowed)),false);
        assert.equal(operation,original);

        if(input.marketMode!=='BOTH'){
          assert.equal(executionMarketAllowed(candidate(disallowed)),false,'market isolation');
        }

        // Legacy G2 stage data cannot override the supported G1 result.
        const row={
          id:'projection-'+caseIndex,profileKey:profileKey(input),timeframe:input.timeframe,
          asset:allowed,isOtc:allowed.endsWith('-OTC'),market:allowed.endsWith('-OTC')?'OTC':'REGULAR',
          result:'PENDING',direct:{result:'LOSS'},g1:{result:'LOSS'},g2:{result:'WIN'}
        };
        assert.equal(projectHistoryRow(row,'NONE').result,'LOSS');
        assert.equal(projectHistoryRow(row,'G1').result,'LOSS');
        assert.equal(projectHistoryRow(row,'G2').result,'LOSS');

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
  const at2=Math.max(Math.floor(testTime/M1)*M1+M1,at+SIGNAL_INTERVAL_MS);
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
  // Isolate this assertion from alternative products left by earlier fixture cases.
  market.TEST.products={};
  const binary=ensureProductState('TEST','binary-option');
  Object.assign(binary,{listedNow:true,open:true,payout:90,metaUpdatedAt:testTime,payoutUpdatedAt:testTime,schedule:[]});
  refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),true,'open binary regular pair allowed');

  binary.open=false;binary.availabilitySource={suspended:true};refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),false,'explicitly suspended regular product blocks native-feed fallback');

  const digital=ensureProductState('TEST','digital-option');
  Object.assign(digital,{listedNow:true,open:true,payout:88,metaUpdatedAt:testTime,payoutUpdatedAt:testTime,schedule:[]});
  refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),true,'digital keeps pair operable when binary is closed');
  assert.equal(market.TEST.preferredInstrumentType,'digital-option');

  digital.open=false;
  const blitz=ensureProductState('TEST','blitz-option');
  Object.assign(blitz,{listedNow:true,open:true,payout:86,metaUpdatedAt:testTime,payoutUpdatedAt:testTime,schedule:[]});
  refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),true,'regular native-feed fallback remains available when no supported catalog product is open');

  blitz.payout=MIN_PAYOUT-1;refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),true,'regular native-feed fallback does not depend on unsupported blitz payout');

  const closedWindow={open:Math.floor((testTime-10*M1)/1000),close:Math.floor((testTime-M1)/1000)};
  Object.assign(binary,{listedNow:true,open:true,payout:90,metaUpdatedAt:testTime,schedule:[closedWindow]});
  market.TEST.schedule=[closedWindow];
  refreshMarketAggregate('TEST');
  assert.equal(platformTradeableNow('TEST'),false,'explicitly closed regular schedule blocks native-feed fallback');

  Object.assign(binary,{listedNow:true,open:true,payout:90,metaUpdatedAt:testTime,schedule:[]});
  market.TEST.schedule=[];
  digital.listedNow=false;digital.open=false;
  blitz.listedNow=false;blitz.open=false;
  refreshMarketAggregate('TEST');
  leaveEngine();
}`);

run(`{
  assert.equal(iqCodeToAsset('EURTHBOTC'),null,'EUR/THB-OTC is outside PREFERRED_OTC_FX');
  assert.equal(iqCodeToAsset('USDZAR-OTC'),'USD/ZAR-OTC');
  assert.equal(iqCodeToAsset('USDSGD_OTC'),'USD/SGD-OTC');
  assert.equal(iqCodeToAsset('USDHKD-OTC'),'USD/HKD-OTC');
  assert.equal(iqCodeToAsset('USDPLN-OTC'),'USD/PLN-OTC');
  assert.equal(iqCodeToAsset('JPYTHB-OTC'),'JPY/THB-OTC');
  assert.equal(iqCodeToAsset('USDMXN-OTC'),null,'USD/MXN-OTC is outside PREFERRED_OTC_FX');
  assert.equal(iqCodeToAsset('PENUSDOTC'),null,'PEN/USD-OTC is outside PREFERRED_OTC_FX');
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

  for(const product of Object.values(market.TEST.products)) product.availabilitySource={suspended:true};
  market.TEST.products['binary-option'].metaUpdatedAt=testTime;
  assert.equal(platformTradeableNow('TEST'),false,'explicitly suspended current catalogue blocks regular native-feed fallback');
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


// Global silent post-LOSS validation for every standard engine profile.
// CI also runs the web history suite to verify public LOSS rows stay visible.
// Include OTC pending-row preservation in the web regression pass.
// The web test harness imports M1 and M5 grace windows together.
// M5 Mercado pending cleanup must not affect M1 or OTC history.
// M5 Mercado PENDING rows without timestamps are invalid and are filtered.
run(`
  const savedBotResult=botRelay.result;
  const savedPublishResult=publishRadarResult;
  let botResultCalls=0,radarResultCalls=0;
  botRelay.result=async()=>{botResultCalls++;return {ok:true}};
  publishRadarResult=async()=>{radarResultCalls++;return 0};
  for(const [tf,mode,asset] of [
    ['M1','REGULAR','TEST'],['M1','OTC','TEST-OTC'],
    ['M5','REGULAR','TEST'],['M5','OTC','TEST-OTC']
  ]){
    const key=tf+':'+mode;
    const interval=tf==='M5'?M5:4*M1;
    const botBefore=botResultCalls,radarBefore=radarResultCalls;
    setUserPrefs('silent-gate-test',{timeframe:tf,marketMode:mode,recovery:'G1'});
    enterEngine(key);
    operation=null;queuedDirect=null;repeatGuard=null;lastTimedEntryAt=0;
    recoveryPublicationBlocked=false;
    engines[key].recoveryPublicationBlocked=false;
    engines[key].postLossValidationPending=false;
    engines[key].qualityPaused=false;
    history=history.filter(row=>row.profileKey!==key);
    let entry=Math.ceil((testTime+M1)/(tf==='M5'?M5:M1))*(tf==='M5'?M5:M1);
    const start=(at)=>startDirect({generatedAt:testTime,entryAt:at,timeframe:tf},candidate(asset),{schedulerGenerated:true});

    assert.equal(start(entry),true,key+' public signal starts');
    assert.equal(operation.internalRecovery,false,key+' first signal is public');
    finalize('LOSS','test_public_loss');
    assert.equal(engines[key].recoveryPublicationBlocked,true,key+' public LOSS closes publication gate');
    assert.equal(engines[key].postLossValidationPending,true,key+' post-loss state is persisted');
    assert(history.some(row=>row.profileKey===key&&row.result==='LOSS'),key+' original public LOSS remains in history');
    assert.equal(botResultCalls,botBefore+1,key+' public LOSS is relayed to Nexus Bot');
    assert.equal(radarResultCalls,radarBefore+1,key+' public LOSS is published to radar');
    latestScan={event:'scan',best:candidate(asset),opportunities:[candidate(asset)],signalAccepted:true};

    entry+=interval;repeatGuard=null;lastTimedEntryAt=0;
    assert.equal(start(entry),true,key+' first internal validation starts');
    const firstInternalId=operation.id;
    assert.equal(operation.internalRecovery,true,key+' validation must be internal');
    assert.equal(history.some(row=>row.id===firstInternalId),false,key+' internal validation never enters history');
    finalize('LOSS','test_internal_loss');
    assert.equal(engines[key].recoveryPublicationBlocked,true,key+' internal LOSS keeps gate closed');
    assert.equal(history.some(row=>row.id===firstInternalId),false,key+' internal LOSS remains absent from history');
    assert.equal(botResultCalls,botBefore+1,key+' internal LOSS never reaches Nexus Bot');
    assert.equal(radarResultCalls,radarBefore+1,key+' internal LOSS never reaches radar');
    assert.equal(latestScan.signalRejectedReason,'recovery_signal_hidden',key+' internal LOSS clears radar opportunity');
    assert.equal(latestScan.best,null,key+' internal LOSS has no radar best');
    assert.equal(latestScan.opportunities.length,0,key+' internal LOSS has no radar opportunities');

    entry+=interval;repeatGuard=null;lastTimedEntryAt=0;
    assert.equal(start(entry),true,key+' next internal validation starts');
    const winId=operation.id;
    assert.equal(operation.internalRecovery,true,key+' recovery WIN remains internal');
    finalize('WIN_DIRECT','test_internal_win_1');
    assert.equal(history.some(row=>row.id===winId),false,key+' internal WIN remains absent from history');
    assert.equal(botResultCalls,botBefore+1,key+' internal WIN never reaches Nexus Bot');
    assert.equal(radarResultCalls,radarBefore+1,key+' internal WIN never reaches radar');
    assert.equal(engines[key].recoveryPublicationBlocked,true,key+' first internal WIN keeps protection active');
    assert.equal(engines[key].postLossValidationPending,true,key+' post-loss state remains after first WIN');

    entry+=interval;repeatGuard=null;lastTimedEntryAt=0;
    assert.equal(start(entry),true,key+' second internal validation starts');
    const secondWinId=operation.id;
    assert.equal(operation.internalRecovery,true,key+' second recovery WIN remains internal');
    finalize('WIN_G1','test_internal_win_2');
    assert.equal(history.some(row=>row.id===secondWinId),false,key+' second internal WIN remains absent from history');
    assert.equal(engines[key].recoveryPublicationBlocked,true,key+' second internal WIN keeps protection active');

    entry+=interval;repeatGuard=null;lastTimedEntryAt=0;
    assert.equal(start(entry),true,key+' third internal validation starts');
    const thirdWinId=operation.id;
    assert.equal(operation.internalRecovery,true,key+' third recovery WIN remains internal');
    finalize('WIN_DIRECT','test_internal_win_3');
    assert.equal(history.some(row=>row.id===thirdWinId),false,key+' third internal WIN remains absent from history');
    assert.equal(engines[key].recoveryPublicationBlocked,false,key+' third consecutive internal WIN releases publication');
    assert.equal(engines[key].postLossValidationPending,false,key+' post-loss state clears after third internal WIN');

    entry+=interval;repeatGuard=null;lastTimedEntryAt=0;
    assert.equal(start(entry),true,key+' next public signal starts after three internal WINs');
    assert.equal(operation.internalRecovery,false,key+' next signal is public');
    operation=null;queuedDirect=null;recoveryPublicationBlocked=false;
    engines[key].postLossValidationPending=false;
    syncActiveEngine();leaveEngine();
  }

  const internalAudit=realFs.readFileSync(auditFile,'utf8').split(/\\r?\\n/).filter(Boolean).map(line=>JSON.parse(line)).filter(row=>row.event==='SIGNAL_RESULT'&&row.internal===true);
  assert.equal(internalAudit.length,16,'four independent profiles persist one internal LOSS and three internal WINs each in audit');
  assert(internalAudit.every(row=>['M1:REGULAR','M1:OTC','M5:REGULAR','M5:OTC'].includes(row.profileKey)),'internal audit keeps profile identity');
  globalThis.protectionSimulationPassed=true;

  // Missing confirmed result: after 30s the operation is audited as RESULT_TIMEOUT,
  // excluded from public performance, and the profile resumes its next cadence slot.
  enterEngine('M1:OTC');
  operation=null;queuedDirect=null;
  const savedResolve=resolveOperation,savedRequestHistory=requestOperationHistory;
  const timeoutExpiry=testTime+10*M1,timeoutNow=timeoutExpiry+OPERATION_DATA_TIMEOUT_MS+1000;
  now=()=>timeoutNow;
  resolveOperation=()=>false;
  requestOperationHistory=()=>true;
  lastOperationHistoryRequestAt=timeoutNow;
  engines['M1:OTC'].schedulerNextEntryAt=0;
  operation={id:'timeout-scheduler-test',profileKey:'M1:OTC',asset:'TEST-OTC',direction:'CALL',
    schedulerGenerated:true,status:'DIRECT',createdAt:testTime,internalRecovery:false,
    direct:{asset:'TEST-OTC',direction:'CALL',timeframe:'M1',entryAt:timeoutExpiry-M1,expiryAt:timeoutExpiry,
      settlementDurationMs:M1,result:'PENDING'}};
  engines['M1:OTC'].operation=operation;
  assert.equal(recoverStuckOperation(),true,'missing scheduler result releases after bounded timeout');
  assert.equal(operation,null,'timed-out operation no longer blocks overlap');
  assert.equal(engines['M1:OTC'].operation,null,'timed-out operation is cleared from persisted profile');
  assert.equal(engines['M1:OTC'].schedulerNextEntryAt,timeoutExpiry+3*M1,'M1 resumes the four-minute entry cadence');
  assert.equal(history.some(row=>row.id==='timeout-scheduler-test'&&row.result==='WIN'),false,'timeout is never counted as WIN');
  assert.equal(history.find(row=>row.id==='timeout-scheduler-test')?.status,'RESULT_TIMEOUT','public signal remains explicitly unresolved');
  let timeoutAudit=realFs.readFileSync(auditFile,'utf8').split(/\\r?\\n/).filter(Boolean).map(line=>JSON.parse(line));
  assert(timeoutAudit.some(row=>row.event==='RESULT_TIMEOUT'&&row.operationId==='timeout-scheduler-test'&&row.counted===false&&row.result===null),
    'M1 timeout is written to private audit with no result');
  resolveOperation=savedResolve;requestOperationHistory=savedRequestHistory;
  leaveEngine();

  // The same timeout and release contract applies to M5 after its final stage expiry.
  enterEngine('M5:REGULAR');
  operation=null;queuedDirect=null;
  const savedM5Resolve=m5FreshResolveOperation;
  const m5TimeoutExpiry=testTime+20*M1,m5TimeoutNow=m5TimeoutExpiry+OPERATION_DATA_TIMEOUT_MS+1000;
  now=()=>m5TimeoutNow;
  m5FreshResolveOperation=()=>false;
  lastOperationHistoryRequestAt=m5TimeoutNow;
  engines['M5:REGULAR'].schedulerNextEntryAt=0;
  operation={id:'timeout-scheduler-m5-test',profileKey:'M5:REGULAR',asset:'TEST',direction:'PUT',
    schedulerGenerated:true,status:'DIRECT',createdAt:testTime,internalRecovery:true,
    direct:{asset:'TEST',direction:'PUT',timeframe:'M5',entryAt:m5TimeoutExpiry-5*M1,expiryAt:m5TimeoutExpiry,
      settlementDurationMs:5*M1,result:'PENDING'}};
  engines['M5:REGULAR'].operation=operation;
  assert.equal(recoverStuckOperation(),true,'M5 missing result releases after bounded timeout');
  assert.equal(operation,null,'M5 timeout clears active operation');
  assert.equal(engines['M5:REGULAR'].schedulerNextEntryAt,m5TimeoutExpiry+5*M1,'M5 resumes five minutes after unresolved final expiry');
  assert.equal(engines['M5:REGULAR'].recoveryPublicationBlocked,false,'timeout is not counted as a recovery WIN or LOSS');
  timeoutAudit=realFs.readFileSync(auditFile,'utf8').split(/\\r?\\n/).filter(Boolean).map(line=>JSON.parse(line));
  assert(timeoutAudit.some(row=>row.event==='RESULT_TIMEOUT'&&row.operationId==='timeout-scheduler-m5-test'&&row.internal===true),
    'M5 internal timeout is audited without a result');
  m5FreshResolveOperation=savedM5Resolve;
  now=()=>testTime;
  syncActiveEngine();leaveEngine();

  // The actual 500ms settlement timer must also run bounded recovery for both
  // M5 profiles; testing recoverStuckOperation alone missed this production path.
  const savedM5ResolverForTimer=m5FreshResolveOperation;
  const savedHistoryRequestForTimer=requestOperationHistory;
  m5FreshResolveOperation=()=>false;
  requestOperationHistory=()=>true;
  for (const key of ['M5:REGULAR','M5:OTC']) {
    enterEngine(key);
    operation=null;queuedDirect=null;
    const expiry=testTime+30*M1,timeoutAt=expiry+OPERATION_DATA_TIMEOUT_MS+1000;
    now=()=>timeoutAt;
    lastOperationHistoryRequestAt=timeoutAt;
    engines[key].schedulerNextEntryAt=0;
    operation={id:'timer-timeout-'+key,profileKey:key,asset:key.endsWith(':OTC')?'TEST-OTC':'TEST',
      direction:'CALL',schedulerGenerated:true,status:'DIRECT',createdAt:testTime,internalRecovery:true,
      direct:{asset:key.endsWith(':OTC')?'TEST-OTC':'TEST',direction:'CALL',timeframe:'M5',
        entryAt:expiry-5*M1,expiryAt:expiry,settlementDurationMs:5*M1,result:'PENDING'}};
    engines[key].operation=operation;
    tickConfirmedSettlement();
    assert.equal(engines[key].operation,null,key+' settlement timer releases missing M5 result after 30s');
    assert.equal(engines[key].schedulerNextEntryAt,expiry+5*M1,key+' resumes its own M5 cadence after timeout');
  }
  m5FreshResolveOperation=savedM5ResolverForTimer;
  requestOperationHistory=savedHistoryRequestForTimer;
  now=()=>testTime;
  leaveEngine();

  // A loss in one profile cannot block any of the other three profiles.
  for(const key of ['M1:REGULAR','M1:OTC','M5:REGULAR','M5:OTC']){
    engines[key].recoveryPublicationBlocked=false;
    engines[key].postLossValidationPending=false;
    engines[key].operation=null;
    engines[key].queuedDirect=null;
  }
  history=history.filter(row=>!['M1:REGULAR','M1:OTC'].includes(row.profileKey));
  enterEngine('M1:REGULAR');
  operation=null;queuedDirect=null;repeatGuard=null;lastTimedEntryAt=0;
  engines['M1:REGULAR'].qualityPaused=false;
  engines['M1:REGULAR'].postLossValidationPending=false;
  const isolatedEntry=Math.ceil((testTime+M1)/M1)*M1+5*M1;
  assert.equal(startDirect({generatedAt:testTime,entryAt:isolatedEntry,timeframe:'M1'},candidate('TEST')),true);
  finalize('LOSS','test_market_gate_isolation');
  assert.equal(engines['M1:REGULAR'].recoveryPublicationBlocked,true);
  for(const other of ['M1:OTC','M5:REGULAR','M5:OTC']){
    assert.equal(engines[other].recoveryPublicationBlocked,false,'M1 REGULAR LOSS must not block '+other);
  }
  leaveEngine();
  enterEngine('M1:OTC');
  operation=null;queuedDirect=null;repeatGuard=null;lastTimedEntryAt=0;
  assert.equal(startDirect({generatedAt:testTime,entryAt:isolatedEntry+4*M1,timeframe:'M1'},candidate('TEST-OTC')),true,
    'M1 OTC must remain publishable after M1 REGULAR LOSS');
  assert.equal(operation.internalRecovery,false);
  operation=null;queuedDirect=null;recoveryPublicationBlocked=false;syncActiveEngine();leaveEngine();
  for(const key of ['M1:REGULAR','M1:OTC','M5:REGULAR','M5:OTC']){
    engines[key].recoveryPublicationBlocked=false;
    engines[key].postLossValidationPending=false;
    engines[key].operation=null;
    engines[key].queuedDirect=null;
  }
  // A queued M5 operation is discarded if its scheduled entry is already stale.
  enterEngine('M5:OTC');
  operation=null;queuedDirect=null;lastTimedEntryAt=0;
  const staleQueuedAt=testTime-20000;
  queuedDirect=buildDirectOperation({generatedAt:testTime,entryAt:staleQueuedAt,timeframe:'M5'},
    {...candidate('TEST-OTC'),timeframe:'M5',isOtc:true});
  recordOperationObject(queuedDirect);
  const staleQueuedId=queuedDirect.id;
  assert.equal(activateQueuedDirectIfFree(),false,'late queued M5 direct must not be promoted');
  assert.equal(queuedDirect,null,'late queued operation is cleared');
  assert.equal(operation,null,'late queued operation never becomes active');
  assert.equal(history.some(row=>row.id===staleQueuedId),false,'late queued operation is removed from public history');
  leaveEngine();

  botRelay.result=savedBotResult;
  publishRadarResult=savedPublishResult;
`);


run(`
  let schedulerNow=Date.parse('2026-12-07T12:00:00-03:00');
  now=()=>schedulerNow;
  connected=true;
  botRelay.result=async()=>({ok:true});
  publishRadarResult=async()=>0;
  history=history.filter(row=>row.profileKey!=='M1:OTC');
  engines['M1:OTC'].operation=null;engines['M1:OTC'].queuedDirect=null;
  enterEngine('M1:OTC');
  const schedulerState=engines['M1:OTC'];
  operation=null;queuedDirect=null;
  schedulerState.operation=null;schedulerState.queuedDirect=null;
  schedulerState.schedulerEntryAt=0;schedulerState.schedulerNextEntryAt=0;
  schedulerState.schedulerLastEntryAt=0;schedulerState.rotationIndex=0;
  runSignalSchedulerTick();
  const scheduledEntry=schedulerState.schedulerEntryAt;
  assert.ok(scheduledEntry>schedulerNow,'M1 scheduler reserves a future grid entry');
  schedulerNow=scheduledEntry-45_000; // inside the 40s minimum-lead publication window
  runSignalSchedulerTick();
  assert.equal(operation.schedulerGenerated,true,'scheduler creates an operation marked for scheduler lifecycle; debug='+JSON.stringify({activeEngineKey,operation:operation&&{id:operation.id,schedulerGenerated:operation.schedulerGenerated,internalRecovery:operation.internalRecovery},scan:latestScan&&{reason:latestScan.signalRejectedReason,entryAt:latestScan.entryAt,accepted:latestScan.signalAccepted},target:scheduledEntry,now:schedulerNow,state:{entry:schedulerState.schedulerEntryAt,next:schedulerState.schedulerNextEntryAt,blocked:schedulerState.recoveryPublicationBlocked},history:history.filter(row=>row.profileKey==='M1:OTC').map(row=>({id:row.id,result:row.result,createdAt:row.createdAt}))}));
  assert.equal(operation.direct.entryAt,scheduledEntry,'scheduler preserves the reserved M1 entry');
  const scheduledId=operation.id;
  assert.equal(history.find(row=>row.id===scheduledId)?.schedulerGenerated,true,'public history persists scheduler origin');
  syncActiveEngine();
  schedulerState.operation=null;operation=null;
  enterEngine('M1:OTC');
  assert.equal(restorePendingOperationForActiveProfile(),true,'pending scheduler operation restores from history');
  assert.equal(operation.schedulerGenerated,true,'restored operation retains scheduler origin');
  finalize('WIN_DIRECT','scheduler_persistence_test');
  assert.equal(schedulerState.schedulerNextEntryAt,scheduledEntry+4*M1,'M1 next entry remains on four-minute cadence');
  const auditText=realFs.readFileSync(auditFile,'utf8');
  assert.match(auditText,/SIGNAL_CREATED/,'persistent audit records signal creation');
  assert.match(auditText,/SIGNAL_RESULT/,'persistent audit records final result');
  leaveEngine();
`);

fs.rmSync(TEST_DATA_DIR,{recursive:true,force:true});
if(context.protectionSimulationPassed) console.log('PASS: four-profile LOSS protection; internal signals excluded from radar/history/Bot; all internal results audited; publication released after 3 consecutive WINs; 30s RESULT_TIMEOUT audit releases M1/M5 cadence without fabricated result');
console.log('PASS: '+cases+' M1/M5 x market x history-recovery combinations; fixed-G1 execution; no overlap; confirmed results; stale release; timeframe clear; parallel engine status; Web device proof; strict origins; legacy API closed by default; public legacy update discovery; batched startup history migration');


