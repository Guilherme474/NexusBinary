const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),os=require('node:os'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
function fn(name){const a=source.indexOf('function '+name+'(');assert(a>=0);const b=source.indexOf('\nfunction ',a+1);return source.slice(a,b<0?source.length:b);}
const ctx={history:[],activeEngineKey:'M1:OTC',lastTimedEntryAt:0,SIGNAL_INTERVAL_MS:180000,M5:300000,M5_SIGNAL_INTERVAL_MS:600000,strategyTimeframe:()=>"M1",currentEnginePrefs:()=>({marketMode:'REGULAR'}),lastSequenceEndAt:0};
vm.createContext(ctx);vm.runInContext(fn('trendCandidate')+fn('directSpacingAllows')+fn('m5FreshNextEntryAt'),ctx);
const good={open:true,direction:'CALL',trendAligned:true,dataFresh:true,regimeOk:true,volatilityOk:true,reversalGuard:{blocked:false,riskScore:2},confidence:87,precisionRank:80,score:90,entryQuality:{blocked:false}};
for(const direction of ['CALL','PUT']){const c=ctx.trendCandidate({...good,direction});assert.equal(c.direction,direction);assert.equal(c.confidence,87);assert.equal(c.reversalGuard,good.reversalGuard);}
for(const override of [{trendAligned:false},{direction:'WAIT'},{dataFresh:false},{reversalBlocked:true},{reversalGuard:{blocked:true}},{regimeOk:false},{volatilityOk:false}])assert.equal(ctx.trendCandidate({...good,...override}),null);
ctx.history=[{profileKey:'M1:OTC',direct:{entryAt:600000}},{profileKey:'M5:REGULAR',direct:{entryAt:1800000}}];
assert.equal(ctx.directSpacingAllows(779999),false);assert.equal(ctx.directSpacingAllows(780000),true);
ctx.lastSequenceEndAt=600000;assert.equal(ctx.m5FreshNextEntryAt(600000),900000);assert.equal(ctx.m5FreshNextEntryAt(1200000),1500000);
assert(!source.includes('directInverseCandidate'));
assert(!source.includes('priceActionRetestTick'));
ctx.strategyTimeframe=()=>"M5";
assert.equal(ctx.directSpacingAllows(1199999),false);assert.equal(ctx.directSpacingAllows(1200000),true);
ctx.lastTimedEntryAt=600000;ctx.lastSequenceEndAt=900000;assert.equal(ctx.m5FreshNextEntryAt(900000),1200000);
ctx.lastSequenceEndAt=1500000;assert.equal(ctx.m5FreshNextEntryAt(1500000),1800000);
ctx.restorePendingOperationForActiveProfile=()=>{};ctx.operation={status:'MG2'};ctx.queuedDirect=null;
vm.runInContext(fn('startDirect'),ctx);assert.equal(ctx.startDirect({entryAt:1800000},good),false);assert.equal(ctx.operation.status,'MG2');
console.log('PASS: standard trend directions, risk guards, per-engine spacing, M5 alignment and legacy scanner isolation');
