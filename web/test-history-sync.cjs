const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/app.js','utf8');
const segment=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
const ctx={assert,console,Date,document:{hidden:false},serverNow:()=>2000000,
 historyMatchesStrategy:r=>r.timeframe==='M1',historyMatchesEngineProfile:r=>r.market==='REGULAR',isM5MarketHistoryRowInRemovalWindow:()=>false,
 historyRowDateKey:r=>r.date,historyMarketFilter:'ALL',lastCloudRawSnapshot:{operation:{id:'active'},operations:{}},
 cloudPagedHistory:[],rows:[],getRealHistory:()=>ctx.rows,saveRealHistory:r=>ctx.rows=r,
 cloudHistoryPageLoading:false,historySelectedDate:'today',cloudTodayKey:'today',calls:0,requestMoreHistory:()=>ctx.calls++};
vm.createContext(ctx);
vm.runInContext(segment('function pendingHistoryLabel','function recoveryLabel')+segment('function preferHistoryRow','function resetHistoryPaging'),ctx);
vm.runInContext(`{
 const pending={id:'lost',result:'PENDING',timeframe:'M1',market:'REGULAR',date:'today',entryAt:100000,direct:{entryAt:100000,expiryAt:160000,result:'PENDING'}};
 const win={...pending,result:'WIN_DIRECT',direct:{...pending.direct,result:'WIN',resultTimestamp:160000},updatedAt:200000};
 assert(preferHistoryRow(win,{...pending,updatedAt:300000}));
 assert(!preferHistoryRow({...pending,updatedAt:300000},win));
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
 refreshPendingHistory();refreshPendingHistory();assert.equal(calls,1,'bounded periodic refresh');
}` ,ctx);
console.log('PASS: confirmed results win merges; delayed/missing labels; active/timeframe/market preservation; pagination safety; bounded refresh');
