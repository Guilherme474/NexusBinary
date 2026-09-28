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


for (const tf of ['M1','M5']) for (const mode of ['REGULAR','OTC']) {
 context.input={tf,mode};
 run(`{
  const {tf,mode}=input, duration=tf==='M5'?M5:M1, asset=mode==='OTC'?'TEST-OTC':'TEST';
  enterEngine(profileKey({timeframe:tf,marketMode:mode}));
  operation=null;queuedDirect=null;repeatGuard=null;history=[];
  const at=Math.floor(testTime/duration)*duration;
  const direct={asset,direction:'CALL',timeframe:tf,entryAt:at,expiryAt:at+duration,result:'PENDING'};
  operation={id:'deferred-'+tf+mode,profileKey:activeEngineKey,asset,direction:'CALL',isOtc:mode==='OTC',market:mode,recoveryMode:'G2',status:'DIRECT',createdAt:at,direct};
  const id=operation.id;
  const store=tf==='M5'?candlesM5:candles;store[asset]=[];
  testTime=at+duration+(tf==='M5'?STALE_OPERATION_RELEASE_M5_MS:STALE_OPERATION_RELEASE_M1_MS)+1;
  assert(waitForResultData(direct));
  assert.equal(operation,null);
  let row=history.find(r=>r.id===id);
  assert(row&&row.releasedAt&&row.result==='PENDING');
  assert(readDailyHistory(historyRowDateKey(row)).some(r=>r.id===id),'saved on disk');
  assert.equal(recentPendingRowsForActiveProfile().length,0,'released row never cancels the next signal');
  leaveEngine();
  const requests=[];ws={readyState:1};send=p=>requests.push(p);
  lastHistoryReconcileAt=0;lastDeferredHistoryRequestAt=0;deferredHistoryRequests.clear();
  reconcileExpiredHistoryRows();
  assert.equal(requests.length,1);
  assert.equal(requests[0].msg.body.size,duration/1000);
  assert.equal(requests[0].msg.body.to,Math.floor((at+duration)/1000)+1,'fetch original expiry, not current time');
  assert.equal(row.result,'PENDING','missing data is not DRAW');
  testTime+=1000;reconcileExpiredHistoryRows();assert.equal(requests.length,1,'retry is throttled');
  // Active newer signal and wrong timeframe remain untouched.
  const live={id:'live-'+id,status:'DIRECT'};
  engines[profileKey({timeframe:tf,marketMode:mode})].operation=live;
  store[asset]=[{from:at-duration,to:at,close:1,confirmed:true},{from:at,to:at+duration,close:2,confirmed:false}];
  testTime+=1000;reconcileExpiredHistoryRows();assert.equal(row.result,'PENDING');
  store[asset][1].confirmed=true;
  testTime+=1000;reconcileExpiredHistoryRows();
  assert.equal(row.result,'WIN_DIRECT');assert.equal(row.awaitingData,false);
  assert.equal(engines[profileKey({timeframe:tf,marketMode:mode})].operation,live);
  assert.equal(readDailyHistory(historyRowDateKey(row)).find(r=>r.id===id).result,'WIN_DIRECT');
  // A missing gale must not be invented after a delayed direct loss.
  row={...row,id:id+'-loss',result:'PENDING',finalizedAt:null,reason:'awaiting_confirmed_candles',direct:{...direct,result:'PENDING'}};
  history=[row];store[asset][1].close=0.5;
  testTime+=1000;reconcileExpiredHistoryRows();
  assert.equal(row.direct.result,'LOSS');assert.equal(row.result,'PENDING');
  assert.equal(row.reason,'recovery_not_executed');assert.equal(row.g1,null);
  assert.equal(projectHistoryRow(row,'NONE').result,'LOSS');
  // Exact confirmed equality is the only DRAW.
  row={...row,id:id+'-draw',direct:{...direct,result:'PENDING'}};history=[row];store[asset][1].close=1;
  testTime+=1000;reconcileExpiredHistoryRows();assert.equal(row.result,'DRAW');
  // Serialize/reload retains the retry marker; old required candles survive pruning.
  row={...row,id:id+'-restart',result:'PENDING',reason:'awaiting_confirmed_candles',direct:{...direct,result:'PENDING'}};
  history=JSON.parse(JSON.stringify([row]));
  const c={asset,from:at+1000*duration,to:at+1001*duration,close:3,confirmed:true};
  upsertCandleStore(store,asset,c,1);
  assert(store[asset].some(c=>c.from===at));
  assert(retainHistoryRows(history).some(r=>r.releasedAt&&r.id===row.id));
  engines[profileKey({timeframe:tf,marketMode:mode})].operation=null;
 }`);
}
console.log('PASS: delayed M1/M5 REGULAR/OTC results, preservation, retries, no phantom gale, confirmed DRAW, next signal isolation, reload and candle retention');
