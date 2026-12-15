const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/app.js','utf8');
assert(source.includes('const HISTORY_PAGE_SIZE=50;'),'history sync must use a small first page to avoid multi-second payloads');
assert(source.includes('requestCloudHistoryPage(refresh===true?0:cloudHistoryPageOffset,HISTORY_PAGE_SIZE,'),'manual history pagination must use the bounded page size');
assert(source.includes('requestCloudHistoryPageForMode(0,HISTORY_PAGE_SIZE,'),'background history prefetch must use the same bounded page size');
assert(source.includes('const hiddenIds=new Set((Array.isArray(payload?.hiddenIds)?payload.hiddenIds:[]).map(String));'),'Cloud hidden IDs must purge stale local cache rows');
assert(source.includes('const HISTORY_ACTIVE_REFRESH_INTERVAL_MS=10000;'),'visible history must poll Cloud on a bounded 10s interval');
assert(source.includes('function historyOperationSyncSignature(op){'),'Cloud operation stage changes must have a stable comparison key');
assert(source.includes('historyOperationSyncSignature(previous)!==historyOperationSyncSignature(incoming)'),'a changed DIRECT/G1/result stage must invalidate the visible History view');
assert(source.includes('cacheCloudTimeframes(s);\n  // cacheCloudTimeframes identifica mudanças reais de operação/etapa'),'snapshot stage changes must be consumed immediately after caching');

const segment=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
const ctx={assert,console,Date,document:{hidden:false},serverNow:()=>2000000,
 historyMatchesStrategy:r=>r.timeframe==='M1',historyMatchesEngineProfile:r=>r.market==='REGULAR',
 historyRowDateKey:r=>r.date,historyMarketFilter:'ALL',lastCloudRawSnapshot:{operation:{id:'active'},operations:{}},
 cloudPagedHistory:[],rows:[],getRealHistory:()=>ctx.rows,saveRealHistory:r=>ctx.rows=r,
 cloudHistoryPageLoading:false,historySelectedDate:'today',cloudTodayKey:'today',calls:0,requestMoreHistory:()=>ctx.calls++};
vm.createContext(ctx);
vm.runInContext(segment('function pendingHistoryLabel','function recoveryLabel')+segment('function historyProgressRank','function resetHistoryPaging'),ctx);
vm.runInContext(segment('const M1_REGULAR_PENDING_GRACE_MS','function renderHistory'),ctx);

vm.runInContext(`{
 const pending={id:'lost',result:'PENDING',timeframe:'M1',market:'REGULAR',date:'today',entryAt:100000,direct:{entryAt:100000,expiryAt:160000,result:'PENDING'}};
 const win={...pending,result:'WIN_DIRECT',direct:{...pending.direct,result:'WIN',resultTimestamp:160000},updatedAt:200000};
 assert(preferHistoryRow(win,{...pending,updatedAt:300000}));
 assert(!preferHistoryRow({...pending,updatedAt:300000},win));
 const waitingG1={...pending,phase:'WAIT_G1',direct:{...pending.direct,result:'LOSS'},updatedAt:190000};
 const plainLoss={...pending,phase:'',direct:{...pending.direct,result:'LOSS'},updatedAt:200000};
 assert(preferHistoryRow(waitingG1,plainLoss),'WAIT_G1 must outrank a stale PENDING projection even when its timestamp is older');
 assert.equal(resultLabel({...pending,releasedAt:170000}),'AGUARDANDO DADOS');
 assert.equal(resultLabel({...pending,reason:'recovery_not_executed'}),'SEQUÊNCIA INTERROMPIDA');
 assert.equal(resultLabel(win),'WIN DIRETO');
 rows=[pending,{...pending,id:'active'},{...pending,id:'other',timeframe:'M5'},{...pending,id:'otc',market:'OTC'}];
 cloudPagedHistory=rows.slice();
 reconcileHistoryPagePresence({offset:0,date:'today',rows:[],hasMore:false},[]);
 assert.equal(resultLabel(rows[0]),'SEM DADOS NO CLOUD');
 assert(!rows[1].cloudRecordMissing);assert(!rows[2].cloudRecordMissing);assert(!rows[3].cloudRecordMissing);
 rows=[pending];cloudPagedHistory=[];
 reconcileHistoryPagePresence({offset:250,date:'today',rows:[],hasMore:false},[]);
 assert(!rows[0].cloudRecordMissing,'later pages cannot declare earlier rows missing');
 reconcileHistoryPagePresence({offset:0,date:'today',rows:[],hasMore:true},[]);
 assert(!rows[0].cloudRecordMissing,'empty partial response cannot mark missing');
}` ,ctx);

vm.runInContext(`{
 const at=2000000;
 const stale={id:'stale-m5-market',result:'PENDING',timeframe:'M5',market:'REGULAR',profileKey:'M5:REGULAR',asset:'EUR/USD',direct:{entryAt:500000,expiryAt:800000}};
 const missing={...stale,id:'missing-cloud',cloudRecordMissing:true,direct:{entryAt:1900000,expiryAt:1950000}};
 const recent={...stale,id:'recent-m5-market',direct:{entryAt:1500000,expiryAt:1700000}};
 const otc={...stale,id:'m5-otc',market:'OTC',profileKey:'M5:OTC',isOtc:true};
 const m1={...stale,id:'m1-market',timeframe:'M1',profileKey:'M1:REGULAR'};
 const win={...stale,id:'valid-win',result:'WIN_DIRECT'};
 const malformed={id:'malformed-m5-pending',timeframe:'M5',profileKey:'M5:REGULAR',result:'PENDING'};
 const finalizedWithoutResult={...stale,id:'finalized-without-result',status:'FINALIZED',result:'PENDING'};
 assert.equal(isStaleM5RegularHistoryRow(stale,at),true,'old M5 Mercado pending is stale');
 assert.equal(isStaleM5RegularHistoryRow(missing,at),true,'missing-cloud M5 Mercado is hidden immediately');
 assert.equal(isStaleM5RegularHistoryRow(recent,at),false,'recent pending stays during grace window');
 assert.equal(isStaleM5RegularHistoryRow(otc,at),false,'M5 OTC is preserved');
 assert.equal(isStaleM5RegularHistoryRow(m1,at),false,'M1 is preserved');
 assert.equal(isStaleM5RegularHistoryRow(win,at),false,'finalized result is preserved');
 assert.equal(isStaleM5RegularHistoryRow(malformed,at),true,'M5 PENDING without timestamps is invalid');
 assert.equal(isStaleM5RegularHistoryRow(finalizedWithoutResult,at),true,'FINALIZED without result is invalid');
 const filtered=filterStaleM5RegularHistory([stale,missing,recent,otc,m1,win,malformed,finalizedWithoutResult],at);
 assert.deepEqual(filtered.map(x=>x.id),['recent-m5-market','m5-otc','m1-market','valid-win']);
}`,ctx);
console.log('PASS: stale M5 Mercado rows hidden; fresh PENDING, M5 OTC, M1 and finalized results preserved');
console.log('PASS: confirmed results win merges; delayed/missing labels; active/timeframe/market preservation; pagination safety; bounded refresh');

const historyFilterSource=source.slice(source.indexOf('function hideConsecutiveLossesFromRenderedHistory'),source.indexOf('const M5_REGULAR_PENDING_GRACE_MS'));
const historyFilterContext={};
vm.createContext(historyFilterContext);
vm.runInContext(historyFilterSource+';globalThis.hideConsecutiveLossesFromRenderedHistory=hideConsecutiveLossesFromRenderedHistory;',historyFilterContext);
const hideH1Losses=historyFilterContext.hideConsecutiveLossesFromRenderedHistory;
function h1Rows(tf,market){
 const prefix='H1R-'+tf+':'+market+'-';
 return [
  {id:prefix+'win-1',engine:'PRICE_ACTION',timeframe:tf,market,entryAt:100,result:'WIN'},
  {id:prefix+'loss-1',engine:'PRICE_ACTION',timeframe:tf,market,entryAt:200,result:'LOSS'},
  {id:prefix+'loss-2',engine:'PRICE_ACTION',timeframe:tf,market,entryAt:300,result:'LOSS'},
  {id:prefix+'loss-3',engine:'PRICE_ACTION',timeframe:tf,market,entryAt:400,result:'LOSS'},
  {id:prefix+'win-2',engine:'PRICE_ACTION',timeframe:tf,market,entryAt:500,result:'WIN'},
  {id:prefix+'loss-4',engine:'PRICE_ACTION',timeframe:tf,market,entryAt:600,result:'LOSS'},
  {id:prefix+'loss-5',engine:'PRICE_ACTION',timeframe:tf,market,entryAt:700,result:'LOSS'}
 ];
}
for(const [tf,market] of [
 ['M1','REGULAR'],['M5','REGULAR'],['M1','OTC'],['M5','OTC']
]){
 const rows=h1Rows(tf,market);
 assert.deepEqual(hideH1Losses(rows).map(r=>r.id),rows.map(r=>r.id),
  tf+' '+market+' H1 Reteste must retain every publicly displayed LOSS');
}
const m5Otc=h1Rows('M5','OTC');
assert.equal(hideH1Losses(m5Otc).length,m5Otc.length,'M5 OTC public history remains unchanged');
const regularNonH1=[{id:'normal-loss-1',timeframe:'M5',market:'REGULAR',entryAt:1,result:'LOSS'},
 {id:'normal-loss-2',timeframe:'M5',market:'REGULAR',entryAt:2,result:'LOSS'}];
assert.equal(hideH1Losses(regularNonH1).length,2,'normal M5 Mercado public history remains unchanged');
console.log('PASS: all public H1 Reteste and standard-engine LOSS rows remain visible');

const profileFilterContext={
 marketMode:()=> 'PRICE_ACTION',
 selectedTimeframe:'M1',
 priceActionMarket:()=> 'REGULAR'
};
vm.createContext(profileFilterContext);
vm.runInContext(segment('function historyMatchesEngineProfile','function refreshStrategyLabels')+
 ';globalThis.matchesProfile=historyMatchesEngineProfile;',profileFilterContext);
const matchesPa=profileFilterContext.matchesProfile;
const paRegular={engine:'PRICE_ACTION',profileKey:'PRICE_ACTION:M1:REGULAR',timeframe:'M1',market:'REGULAR',asset:'NZD/USD'};
const paOtc={engine:'PRICE_ACTION',profileKey:'PRICE_ACTION:M1:OTC',timeframe:'M1',market:'OTC',isOtc:true,asset:'NZD/USD-OTC'};
const paM5={...paRegular,profileKey:'PRICE_ACTION:M5:REGULAR',timeframe:'M5'};
assert.equal(matchesPa(paRegular),true,'H1 Reteste M1 Mercado stays in Mercado filter');
assert.equal(matchesPa(paOtc),false,'H1 Reteste M1 OTC must not leak into Mercado');
assert.equal(matchesPa(paM5),false,'H1 Reteste M5 must not leak into M1');
profileFilterContext.priceActionMarket=()=> 'OTC';
assert.equal(matchesPa(paOtc),true,'H1 Reteste M1 OTC stays in OTC filter');
assert.equal(matchesPa(paRegular),false,'H1 Reteste Mercado must not leak into OTC');
console.log('PASS: H1 Reteste history isolated by timeframe and selected market');
