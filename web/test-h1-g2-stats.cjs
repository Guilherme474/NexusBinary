const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'app.js'),'utf8');
function fn(name){const a=source.indexOf('function '+name+'('),b=source.indexOf('\nfunction ',a+1);assert(a>=0);return source.slice(a,b);}
const ctx={selectedRecovery:'NONE',selectedTimeframe:'M5',historySelectedDate:'2026-10-20',cloudTodayKey:'2026-10-20',historyMarketFilter:'ALL',marketMode:()=>'PRICE_ACTION',cloudHistoryStats:null,cloudStatsScope:null,cloudStatsMatrix:null};
vm.createContext(ctx);
// The projection is followed by a formatter declaration; no browser APIs execute.
vm.runInContext(fn('historyStageResult')+fn('projectHistoryForRecovery')+fn('currentCloudStats'),ctx);
const row={result:'WIN_G2',direct:{result:'LOSS'},g1:{result:'LOSS'},g2:{result:'WIN'}};
for(const rec of ['NONE','G1','G2'])assert.equal(ctx.projectHistoryForRecovery(row,rec).result,rec==='G2'?'WIN_G2':'LOSS');
const lower=ctx.projectHistoryForRecovery({result:'WIN_G2',direct:{result:'LOSS'}},'NONE');assert.equal(ctx.projectHistoryForRecovery(lower,'G2').result,'PENDING');
assert.equal(ctx.projectHistoryForRecovery({result:'PENDING',direct:{result:'LOSS'},g1:{result:'LOSS'}},'G2').result,'PENDING');
ctx.cloudStatsScope={timeframe:'M5',market:'PRICE_ACTION',date:ctx.cloudTodayKey,asOf:200};
const live={winDirect:3};ctx.cloudStatsMatrix={M5:{NONE:{ALL:live}}};ctx.cloudHistoryStats={winDirect:2,asOf:100};
assert.equal(ctx.currentCloudStats(),live);
ctx.cloudHistoryStats={winDirect:4,asOf:300};assert.equal(ctx.currentCloudStats().winDirect,4);
ctx.historySelectedDate='2026-10-19';assert.equal(ctx.currentCloudStats().winDirect,4);
ctx.cloudHistoryStats=null;assert.equal(ctx.currentCloudStats(),null);
assert(!source.includes("if(marketMode()==='PRICE_ACTION' && next==='G2')return"));
const html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');assert(html.includes('id="priceActionNotice"')&&html.includes('H1 Reteste opera sem Gale.'));assert(!html.includes('data-recovery="G2"'),'H1 Reteste must not expose G2');
console.log('PASS: recovery projections, stale scoreboard rejection, date isolation and H1 M5 no-Gale UI');
