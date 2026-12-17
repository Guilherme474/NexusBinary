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
  statSync:p=>{if(!files.has(p))throw Error('ENOENT');return {mtimeMs:1,size:Buffer.byteLength(String(files.get(p)))};},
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
  const ipReq={headers:{authorization:'Bearer per-user-token','x-forwarded-for':'203.0.113.10'},socket:{remoteAddress:'127.0.0.1'}};
  assert.match(requestRateSubject(ipReq,'firebase_auth'),/^tok:/,'Firebase auth quota is scoped to the bearer token, not shared IP');
  assert.equal(requestRateSubject({headers:{'x-forwarded-for':'203.0.113.10'},socket:{remoteAddress:'127.0.0.1'}},'firebase_auth'),'ip:203.0.113.10','missing-token abuse remains IP throttled');
  assert.equal(requestRateSubject(ipReq,'device_bind_ip'),'ip:203.0.113.10','explicit IP-only security scopes remain IP throttled');
  (async()=>{
    for(const email of ['eguedesdelatorre@gmail.com','guilhermeferreira2819@gmail.com']){
      const policy=await adminDevicePolicy({uid:'admin-'+email,decoded:{email}});
      assert.equal(policy.exemptDeviceLimit,true,email+' must have unlimited device binding');
      assert.equal(Object.prototype.hasOwnProperty.call(policy,'maxDevices'),false,email+' must not force a device cap');
    }
    const regularPolicy=await adminDevicePolicy({uid:'regular-user',decoded:{email:'regular@example.com'}});
    assert.equal(regularPolicy.exemptDeviceLimit,false,'regular users retain the configured device limit');
  })();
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


run(`
  const settlementEntryM1=testTime-2*M1,settlementExpiryM1=settlementEntryM1+M1;
  candles.TEST=[
    {asset:'TEST',from:settlementEntryM1,to:settlementExpiryM1,open:1.1000,close:1.0990,confirmed:true}
  ];
  const m1Stage={asset:'TEST',timeframe:'M1',settlementDurationMs:M1,
    entryAt:settlementEntryM1,expiryAt:settlementExpiryM1,direction:'CALL'};
  const m1Prices=confirmedStagePrices(m1Stage);
  assert.equal(m1Prices.entry,1.1000,'M1 uses the exact signal candle OPEN');
  assert.equal(m1Prices.exit,1.0990,'M1 uses the exact confirmed IQ signal candle CLOSE');
  assert.equal(m1Prices.resultFrom,settlementEntryM1,'M1 settles the exact signal candle without waiting for the next candle');

  const settlementEntryM5=testTime-2*M5,settlementExpiryM5=settlementEntryM5+M5;
  candlesM5.TEST=[
    {asset:'TEST',from:settlementEntryM5,to:settlementExpiryM5,open:1.2000,close:1.2010,confirmed:true}
  ];
  const m5Stage={asset:'TEST',timeframe:'M5',settlementDurationMs:M5,
    entryAt:settlementEntryM5,expiryAt:settlementExpiryM5,direction:'CALL'};
  const m5Prices=confirmedStagePrices(m5Stage);
  assert.equal(m5Prices.entry,1.2000,'M5 uses the exact signal candle OPEN');
  assert.equal(m5Prices.exit,1.2010,'M5 uses the exact confirmed IQ signal candle CLOSE');
  assert.equal(m5Prices.resultFrom,settlementEntryM5,'M5 settles the exact signal candle without waiting for the next candle');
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

// Startup history cleanup treats a confirmed-absent row as completed, but never masks ambiguity.
run(`{
  assert.equal(historyCleanupAlreadyAbsent({status:'already_removed'}),true);
  assert.equal(historyCleanupAlreadyAbsent({status:'not_found',targets:[{status:'absent',count:0}]}),true);
  assert.equal(historyCleanupAlreadyAbsent({status:'not_found',targets:[]}),false);
  assert.equal(historyCleanupAlreadyAbsent({status:'ambiguous',targets:[{status:'ambiguous',count:2}]}),false);
  assert.equal(historyCleanupAlreadyAbsent({status:'mismatch',targets:[{status:'mismatch',count:1}]}),false);
}`);

// M5 Mercado user History and Admin must resolve the same canonical row ID and entry timestamp.
run(`{
  const row={id:'m5-regular-admin-parity',timeframe:'M5',profileKey:'M5:REGULAR',
    asset:'TEST',isOtc:false,market:'REGULAR',result:'WIN_DIRECT',
    entryAt:testTime,direct:{timeframe:'M5',entryAt:testTime,result:'WIN'}};
  const scoped=historyForProfile([row],{timeframe:'M5',marketMode:'REGULAR',recovery:'NONE'});
  assert.equal(scoped.length,1,'M5 Mercado row is included in the user profile');
  assert.equal(scoped[0].id,'m5-regular-admin-parity','same canonical row ID is retained');
  assert.equal(historyRowEpoch(scoped[0]),historyRowEpoch(row),'user history uses the same canonical entry timestamp');
  const adminView=historyRowRemoval.describe(row);
  const expectedTime=new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(testTime));
  assert.equal(adminView.time,expectedTime,'Admin formats the same entry timestamp in Sao Paulo time');
  assert.equal(adminView.market,'REGULAR','M5 Mercado remains classified as REGULAR');
}`);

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
    {from:at-M1,to:at,open:7,close:7,confirmed:true},
    {from:at,to:at+M1,open:7,close:7,confirmed:false}
  ];
  testTime=stage.expiryAt+RESULT_SETTLE_DELAY_MS+1;
  assert.equal(resolveOperation(),false,'unconfirmed result must stay pending');
  assert(operation);
  candles['TEST-OTC'][1].confirmed=true;
  assert.equal(resolveOperation(),true,'confirmed IQ expiry candle settles without waiting for the next candle');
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

// Global clear tombstones accumulate across timeframes and survive archive rehydration.
run(`{
  for (const e of Object.values(engines)) { e.operation=null; e.queuedDirect=null; }
  operation=null;queuedDirect=null;
  const savedTestTime=testTime;
  const clearAt=testTime+2*24*60*60*1000;
  testTime=clearAt;
  const date=saoPauloDateKey(clearAt);
  const rows=[
    {id:'global-m1',timeframe:'M1',profileKey:'M1:REGULAR',asset:'TEST',market:'REGULAR',result:'WIN_DIRECT',direct:{timeframe:'M1',entryAt:clearAt-5000}},
    {id:'global-m5',timeframe:'M5',profileKey:'M5:OTC',asset:'TEST-OTC',market:'OTC',isOtc:true,result:'LOSS',direct:{timeframe:'M5',entryAt:clearAt-5000}},
    {id:'global-active',timeframe:'M1',profileKey:'M1:OTC',asset:'TEST-OTC',market:'OTC',isOtc:true,result:'PENDING',direct:{timeframe:'M1',entryAt:clearAt-1000}}
  ];
  history=rows.map(x=>({...x}));
  activeEngineKey='M1';
  operation={id:'global-active'};
  engines.M1.operation=operation;
  const first=clearHistoryByTimeframe(date,'M1');
  assert.equal(first.removed,1,'first timeframe clear removes only settled M1 history');
  assert.equal(history.some(x=>x.id==='global-active'),true,'active operation is preserved');
  const second=clearHistoryByTimeframe(date,'M5');
  assert.equal(second.removed,1,'second timeframe clear removes M5 history');
  assert.equal(globalHistoryClears[date].version,2,'versioned global tombstone is persisted');
  assert.ok(globalHistoryClears[date].clears.M1&&globalHistoryClears[date].clears.M5,'M1 and M5 tombstones accumulate');
  assert.equal(fs.existsSync(GLOBAL_HISTORY_CLEARS_FILE),true,'global clear registry is written to persistent storage');
  history=rows.map(x=>({...x}));
  writeDailyHistory(date,rows);
  const restored=rowsForDate(date);
  assert.deepEqual(restored.map(x=>x.id),['global-active'],'resurrected archive rows remain hidden while active operation survives');
  engines.M1.operation=null;
  operation=null;activeEngineKey=null;
  testTime=savedTestTime;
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
  assert.equal(applyUserHistoryClear(history,'alice',date,'M1','OTC',true).some(x=>x.id==='shared-m1'),true,'admin bypasses stale per-user history clear');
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
  writeDailyHistory('2026-09-17',[{id:'daily-cache-before',entryAt:Date.parse('2026-09-17T12:00:00-03:00'),result:'WIN_DIRECT'}]);
  assert.equal(readDailyHistory('2026-09-17').some(x=>x.id==='daily-cache-before'),true,'daily history cache reads newly written archive');
  writeDailyHistory('2026-09-17',[{id:'daily-cache-after',entryAt:Date.parse('2026-09-17T12:01:00-03:00'),result:'LOSS'}]);
  const refreshedDailyCache=readDailyHistory('2026-09-17');
  assert.equal(refreshedDailyCache.some(x=>x.id==='daily-cache-before'),false,'daily history cache invalidates after archive write');
  assert.equal(refreshedDailyCache.some(x=>x.id==='daily-cache-after'),true,'daily history cache returns updated archive');
}`);
assert.ok(!serverSource.includes('for (const row of history) archiveHistoryRecord(row)'), 'startup must not archive history one record at a time');


// Historical per-pair recovery: M1 requires three consecutive virtual wins;
// M5 blocks only the losing pair until one confirmed internal WIN. No profile-wide publication gate.
run(`
  const savedTime=now;
  for(const [tf,mode,asset] of [
    ['M1','REGULAR','TEST'],['M1','OTC','TEST-OTC'],
    ['M5','REGULAR','TEST'],['M5','OTC','TEST-OTC']
  ]){
    const key=tf+':'+mode;
    setUserPrefs('pair-recovery-test',{timeframe:tf,marketMode:mode,recovery:'G1'});
    enterEngine(key);
    activeEngineTf=tf;
    delete pairRecovery[asset];
    quarantinePair(asset,'test_loss');
    assert.equal(pairRecovery[asset]?.blocked,true,key+' stores quarantine on losing pair');
    assert.equal(engines[key].recoveryPublicationBlocked,false,key+' does not close the entire profile');
    assert.equal(pairRecovery[asset].blocked,true,key+' quarantines only the losing pair');
    if(tf==='M1'){
      assert.equal(pairRecovery[asset].winStreak,0,key+' starts virtual recovery at zero');
      finishRecoveryVirtualSignal(asset,'WIN');
      assert.equal(pairRecovery[asset].winStreak,1,key+' first virtual WIN');
      finishRecoveryVirtualSignal(asset,'LOSS');
      assert.equal(pairRecovery[asset].winStreak,0,key+' LOSS resets consecutive WINs');
      finishRecoveryVirtualSignal(asset,'WIN');
      finishRecoveryVirtualSignal(asset,'WIN');
      assert.equal(pairRecovery[asset].blocked,true,key+' two consecutive virtual WINs do not release');
      finishRecoveryVirtualSignal(asset,'WIN');
      assert.equal(pairRecovery[asset],undefined,key+' third consecutive virtual WIN releases pair');
    }else{
      assert.equal(pairRecovery[asset].blockedUntil,0,key+' has no time-based auto-release');
      finishRecoveryVirtualSignal(asset,'LOSS');
      assert.equal(pairRecovery[asset].blocked,true,key+' internal LOSS keeps the pair blocked');
      finishRecoveryVirtualSignal(asset,'WIN');
      assert.equal(pairRecovery[asset],undefined,key+' one internal WIN releases the pair');
    }
    delete pairRecovery[asset];
    syncActiveEngine();leaveEngine();
  }
  now=savedTime;
  globalThis.protectionSimulationPassed=true;
`);


run(`{
  const savedBotResult=botRelay.result;
  const savedPublishResult=publishRadarResult;
// Missing public result: after the 30s recovery window, release only the
  // scheduler lock while preserving the published history row as unresolved.
  // No WIN/LOSS is fabricated; late candle reconciliation can still update it.
  enterEngine('M1:OTC');
  operation=null;queuedDirect=null;
  const savedResolve=resolveOperation,savedRequestHistory=requestOperationHistory;
  const pendingExpiry=testTime+10*M1,pendingNow=pendingExpiry+OPERATION_DATA_TIMEOUT_MS+1000;
  now=()=>pendingNow;
  resolveOperation=()=>false;
  let m1HistoryRequests=0;
  requestOperationHistory=()=>{m1HistoryRequests++;return true;};
  lastOperationHistoryRequestAt=pendingNow-2000;
  engines['M1:OTC'].schedulerNextEntryAt=0;
  history.push({id:'pending-scheduler-test',profileKey:'M1:OTC',status:'DIRECT',result:'PENDING'});
  operation={id:'pending-scheduler-test',profileKey:'M1:OTC',asset:'TEST-OTC',direction:'CALL',
    schedulerGenerated:true,status:'DIRECT',createdAt:testTime,internalRecovery:false,
    direct:{asset:'TEST-OTC',direction:'CALL',timeframe:'M1',entryAt:pendingExpiry-M1,expiryAt:pendingExpiry,
      settlementDurationMs:M1,result:'PENDING'}};
  engines['M1:OTC'].operation=operation;
  assert.equal(recoverStuckOperation(),true,'missing public M1 result releases the scheduler lock after the recovery window');
  assert.equal(operation,null,'timed-out public M1 operation is released');
  assert.equal(engines['M1:OTC'].operation,null,'M1 profile is no longer held by an unresolved public operation');
  assert.equal(engines['M1:OTC'].schedulerNextEntryAt,pendingExpiry+3*M1,'M1 preserves its next four-minute cadence from the original entry');
  assert(m1HistoryRequests>0,'M1 keeps requesting the original IQ candle before timeout');
  assert.equal(history.some(row=>row.id==='pending-scheduler-test'&&row.result==='WIN'),false,'missing result is never fabricated');
  assert.equal(history.find(row=>row.id==='pending-scheduler-test')?.status,'RESULT_TIMEOUT','public M1 row remains explicitly unresolved');
  resolveOperation=savedResolve;requestOperationHistory=savedRequestHistory;
  operation=null;engines['M1:OTC'].operation=null;
  history=history.filter(row=>row.id!=='pending-scheduler-test');
  leaveEngine();

  // The same retry-until-confirmed rule applies to M5 and internal recovery.
  enterEngine('M5:REGULAR');
  operation=null;queuedDirect=null;
  const savedM5Resolve=m5FreshResolveOperation;
  const m5PendingExpiry=testTime+20*M1,m5PendingNow=m5PendingExpiry+OPERATION_DATA_TIMEOUT_MS+1000;
  now=()=>m5PendingNow;
  m5FreshResolveOperation=()=>false;
  recoveryPublicationBlocked=true;
  engines['M5:REGULAR'].recoveryPublicationBlocked=true;
  engines['M5:REGULAR'].postLossValidationPending=true;
  let m5HistoryRequests=0;
  requestOperationHistory=()=>{m5HistoryRequests++;return true;};
  lastOperationHistoryRequestAt=m5PendingNow-2000;
  engines['M5:REGULAR'].schedulerNextEntryAt=0;
  operation={id:'pending-scheduler-m5-test',profileKey:'M5:REGULAR',asset:'TEST',direction:'PUT',
    schedulerGenerated:true,status:'DIRECT',createdAt:testTime,internalRecovery:true,
    direct:{asset:'TEST',direction:'PUT',timeframe:'M5',entryAt:m5PendingExpiry-5*M1,expiryAt:m5PendingExpiry,
      settlementDurationMs:5*M1,result:'PENDING'}};
  engines['M5:REGULAR'].operation=operation;
  assert.equal(recoverStuckOperation(),false,'M5 missing result remains pending beyond 30s');
  assert.equal(operation.id,'pending-scheduler-m5-test','M5 operation is retained');
  assert.equal(engines['M5:REGULAR'].operation.id,'pending-scheduler-m5-test','M5 profile remains locked');
  assert.equal(engines['M5:REGULAR'].schedulerNextEntryAt,0,'M5 does not advance before result confirmation');
  assert(m5HistoryRequests>0,'M5 keeps requesting the original IQ candle');
  assert.equal(engines['M5:REGULAR'].recoveryPublicationBlocked,true,'internal recovery remains blocked until confirmed result');
  m5FreshResolveOperation=savedM5Resolve;
  operation=null;engines['M5:REGULAR'].operation=null;
  recoveryPublicationBlocked=false;
  engines['M5:REGULAR'].recoveryPublicationBlocked=false;
  engines['M5:REGULAR'].postLossValidationPending=false;
  now=()=>testTime;
  leaveEngine();

  // The real settlement timer must retain missing M5 results for both markets.
  const savedM5ResolverForTimer=m5FreshResolveOperation;
  const savedHistoryRequestForTimer=requestOperationHistory;
  m5FreshResolveOperation=()=>false;
  requestOperationHistory=()=>true;
  for (const key of ['M5:REGULAR','M5:OTC']) {
    enterEngine(key);
    operation=null;queuedDirect=null;
    const expiry=testTime+30*M1,pendingAt=expiry+OPERATION_DATA_TIMEOUT_MS+1000;
    now=()=>pendingAt;
    lastOperationHistoryRequestAt=pendingAt-2000;
    operation={id:'timer-pending-'+key,profileKey:key,asset:key.endsWith(':OTC')?'TEST-OTC':'TEST',
      direction:'CALL',schedulerGenerated:true,status:'DIRECT',createdAt:testTime,internalRecovery:true,
      direct:{asset:key.endsWith(':OTC')?'TEST-OTC':'TEST',direction:'CALL',timeframe:'M5',
        entryAt:expiry-5*M1,expiryAt:expiry,settlementDurationMs:5*M1,result:'PENDING'}};
    engines[key].operation=operation;
    tickConfirmedSettlement();
    assert.equal(engines[key].operation.id,'timer-pending-'+key,key+' timer retains missing M5 result');
    assert.equal(engines[key].schedulerNextEntryAt,0,key+' does not advance cadence before confirmed result');
    operation=null;engines[key].operation=null;
  }
  m5FreshResolveOperation=savedM5ResolverForTimer;
  requestOperationHistory=savedHistoryRequestForTimer;
  now=()=>testTime;
  leaveEngine();

  // A loss quarantines the asset, never the whole profile or another market.
  for(const key of ['M1:REGULAR','M1:OTC','M5:REGULAR','M5:OTC']){
    engines[key].recoveryPublicationBlocked=false;
    engines[key].postLossValidationPending=false;
    engines[key].operation=null;
    engines[key].queuedDirect=null;
  }
  history=history.filter(row=>!['M1:REGULAR','M1:OTC'].includes(row.profileKey));
  enterEngine('M1:REGULAR');
  operation=null;queuedDirect=null;repeatGuard=null;lastTimedEntryAt=0;
  const isolatedEntry=Math.ceil((testTime+M1)/M1)*M1+5*M1;
  quarantinePair('TEST','test_market_gate_isolation');
  assert.equal(pairRecovery.TEST?.blocked,true,'M1 Mercado losing pair is quarantined');
  assert.equal(engines['M1:REGULAR'].recoveryPublicationBlocked,false,'M1 Mercado loss does not close profile gate');
  for(const other of ['M1:OTC','M5:REGULAR','M5:OTC']){
    assert.equal(engines[other].recoveryPublicationBlocked,false,'M1 Mercado LOSS must not block '+other);
  }
  leaveEngine();
  enterEngine('M1:OTC');
  assert.equal(Boolean(pairRecovery['TEST-OTC']?.blocked),false,'M1 OTC pair remains available after M1 Mercado LOSS');
  leaveEngine();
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
}
`);


run(`
  const schedulerNow=Date.parse('2026-12-07T12:00:00-03:00');
  now=()=>schedulerNow;
  connected=true;
  enterEngine('M1:OTC');
  const schedulerState=engines['M1:OTC'];
  operation=null;queuedDirect=null;
  schedulerState.operation=null;schedulerState.queuedDirect=null;
  schedulerState.schedulerEntryAt=schedulerNow+SignalScheduler.minimumPublicationLeadMs('M1');
  schedulerState.schedulerNextEntryAt=0;
  schedulerState.schedulerQualityWaitSince=0;
  ACTIVES.set(2,'TEST-OTC');
  market['TEST-OTC']={...market['TEST-OTC'],asset:'TEST-OTC',isOtc:true,open:true,payout:90};
  candles['TEST-OTC']=[];
  runSignalSchedulerTick();
  assert.equal(operation,null,'scheduler must not publish without confirmed candle history');
  assert.equal(latestScan.signalAccepted,false,'empty candle feed is rejected');
  assert.equal(latestScan.signalRejectedReason,'warming_confirmed_candle_history','scheduler reports missing confirmed history');
  assert.equal(latestScan.best,null,'no synthetic direction is exposed without chart analysis');
  leaveEngine();
`);



run(`
  // M1 OTC must not be disabled just because IQ omits payout metadata.
  // The live OTC candle feed is already the market-availability authority;
  // a known payout below MIN_PAYOUT must still be rejected.
  const savedNowForOtcPayout=now;
  const savedMarketUsableForOtcPayout=marketUsable;
  const savedOtcCandlesForPayout=candles['TEST-OTC'];
  now=()=>Date.parse('2026-12-17T12:00:00-03:00');
  connected=true;
  enterEngine('M1:OTC');
  operation=null;queuedDirect=null;repeatGuard=null;
  const otcState=engines['M1:OTC'];
  otcState.operation=null;otcState.queuedDirect=null;
  otcState.schedulerEntryAt=now()+SignalScheduler.minimumPublicationLeadMs('M1');
  otcState.schedulerNextEntryAt=0;
  market['TEST-OTC']={asset:'TEST-OTC',isOtc:true,open:true,payout:null,activeId:2};
  marketUsable=()=>true;
  const boundary=Math.floor(now()/M1)*M1;
  candles['TEST-OTC']=Array.from({length:79},(_,i)=>({
    from:boundary-(79-i)*M1,to:boundary-(78-i)*M1,
    open:1,close:1.001,high:1.002,low:.999,confirmed:true
  }));
  ACTIVES.set(2,'TEST-OTC');
  runSignalSchedulerTick();
  assert.notEqual(latestScan.rejectionCounts?.payout_below_minimum,1,
    'M1 OTC with missing payout metadata must reach candle analysis');
  assert.equal(latestScan.rejectionCounts?.insufficient_confirmed_candles,1,
    'M1 OTC with missing payout metadata is evaluated by its candle analyzer');
  leaveEngine();
  marketUsable=savedMarketUsableForOtcPayout;
  candles['TEST-OTC']=savedOtcCandlesForPayout;
  now=savedNowForOtcPayout;
`);


run(`
  // RESULT_TIMEOUT is unresolved, not terminal: late confirmed IQ candles must
  // still finalize the exact original M1/M5 signal without inventing outcomes.
  const savedNowForLateRecovery=now;
  const savedHistoryForLateRecovery=history;
  const savedWsForLateRecovery=ws;
  const savedM1ForLateRecovery=candles.TEST;
  const savedM5ForLateRecovery=candlesM5['TEST-OTC'];
  const savedReconcileAt=lastHistoryReconcileAt;
  const lateRecoveryNow=Date.parse('2026-12-15T12:00:00Z');
  const m1Entry=lateRecoveryNow-10*M1;
  const m5Entry=lateRecoveryNow-10*M5;
  const lateM1={id:'late-timeout-m1',profileKey:'M1:REGULAR',asset:'TEST',direction:'CALL',
    timeframe:'M1',market:'REGULAR',recoveryMode:'NONE',result:'PENDING',
    status:'RESULT_TIMEOUT',awaitingData:true,reason:'RESULT_TIMEOUT',createdAt:m1Entry,
    direct:{asset:'TEST',direction:'CALL',timeframe:'M1',entryAt:m1Entry,expiryAt:m1Entry+M1,
      settlementDurationMs:M1,result:'PENDING'}};
  const lateM5={id:'late-timeout-m5',profileKey:'M5:OTC',asset:'TEST-OTC',direction:'PUT',
    timeframe:'M5',market:'OTC',isOtc:true,recoveryMode:'NONE',result:'PENDING',
    status:'RESULT_TIMEOUT',awaitingData:true,reason:'RESULT_TIMEOUT',createdAt:m5Entry,
    direct:{asset:'TEST-OTC',direction:'PUT',timeframe:'M5',entryAt:m5Entry,expiryAt:m5Entry+M5,
      settlementDurationMs:M5,result:'PENDING'}};
  const stillMissing={id:'late-timeout-no-candle',profileKey:'M1:REGULAR',asset:'NO-CANDLE',direction:'CALL',
    timeframe:'M1',market:'REGULAR',recoveryMode:'NONE',result:'PENDING',
    status:'RESULT_TIMEOUT',awaitingData:true,reason:'RESULT_TIMEOUT',createdAt:m1Entry,
    direct:{asset:'NO-CANDLE',direction:'CALL',timeframe:'M1',entryAt:m1Entry,expiryAt:m1Entry+M1,
      settlementDurationMs:M1,result:'PENDING'}};
  now=()=>lateRecoveryNow;ws=null;lastHistoryReconcileAt=0;
  history=[lateM1,lateM5,stillMissing];
  candles.TEST=[{from:m1Entry,to:m1Entry+M1,open:1,close:2,confirmed:true,source:'IQ_HISTORY'}];
  candlesM5['TEST-OTC']=[{from:m5Entry,to:m5Entry+M5,open:2,close:1,confirmed:true,source:'IQ_HISTORY'}];
  assert.equal(reconcileExpiredHistoryRows(),true,'late confirmed candles reconcile timed-out history');
  assert.equal(lateM1.result,'WIN_DIRECT','late M1 candle resolves its original result');
  assert.equal(lateM1.status,'FINALIZED','late M1 result leaves RESULT_TIMEOUT');
  assert.equal(lateM1.awaitingData,false,'late M1 result clears awaitingData');
  assert.equal(lateM5.result,'WIN_DIRECT','late M5 candle resolves its original result');
  assert.equal(lateM5.status,'FINALIZED','late M5 result leaves RESULT_TIMEOUT');
  assert.equal(lateM5.awaitingData,false,'late M5 result clears awaitingData');
  assert.equal(stillMissing.result,'PENDING','missing candle never becomes a fabricated result');
  assert.equal(stillMissing.status,'RESULT_TIMEOUT','missing candle remains explicitly unresolved');
  now=savedNowForLateRecovery;history=savedHistoryForLateRecovery;ws=savedWsForLateRecovery;
  candles.TEST=savedM1ForLateRecovery;candlesM5['TEST-OTC']=savedM5ForLateRecovery;
  lastHistoryReconcileAt=savedReconcileAt;
`);

fs.rmSync(TEST_DATA_DIR,{recursive:true,force:true});
if(context.protectionSimulationPassed) console.log('PASS: four-profile LOSS protection; internal signals excluded from radar/history/Bot; all internal results audited; M1 pairs released after 3 consecutive virtual WINs; M5 pairs after 1 internal WIN; M1/M5 keep retrying exact IQ candles until confirmation without fabricated results');
console.log('PASS: '+cases+' M1/M5 x market x history-recovery combinations; fixed-G1 execution; no overlap; confirmed results; stale release; timeframe clear; parallel engine status; Web device proof; strict origins; legacy API closed by default; public legacy update discovery; batched startup history migration');


