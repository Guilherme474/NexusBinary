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
assert(!source.includes('directInverseCandidate'));assert(source.includes('scoreAsset(asset,boundary,{timeframe:"M1",independentM1:true})'));
assert(source.includes('return trendCandidate({...scored,open:tradeability.available,payout:tradeability.payout??scored.payout})'));
ctx.strategyTimeframe=()=>"M5";
assert.equal(ctx.directSpacingAllows(1199999),false);assert.equal(ctx.directSpacingAllows(1200000),true);
ctx.lastTimedEntryAt=600000;ctx.lastSequenceEndAt=900000;assert.equal(ctx.m5FreshNextEntryAt(900000),1200000);
ctx.lastSequenceEndAt=1500000;assert.equal(ctx.m5FreshNextEntryAt(1500000),1800000);
ctx.restorePendingOperationForActiveProfile=()=>{};ctx.operation={status:'MG2'};ctx.queuedDirect=null;
vm.runInContext(fn('startDirect'),ctx);assert.equal(ctx.startDirect({entryAt:1800000},good),false);assert.equal(ctx.operation.status,'MG2');
const {createPriceAction,zoneRetest}=require('./price-action');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-trend-'));
try{
 const boundary=Date.parse('2026-10-20T12:00:00Z'),M=60000,H=60*M;
 function fixture(direction,offset=0){
  let at=boundary+offset;
  const mirror=c=>direction==='PUT'?{...c,open:210-c.open,close:210-c.close,high:210-c.low,low:210-c.high}:c;
  const hours=Array.from({length:40},(_,i)=>mirror({from:boundary-(41-i)*H,to:boundary-(40-i)*H,open:105,close:105,high:110,low:i===20?100:101,confirmed:true}));
  const candle=mirror({from:at-M,to:at,open:100.8,close:101.2,high:101.8,low:100,confirmed:true});
  const file=path.join(dir,direction+offset+'.json');
  const old={id:'old',engine:'PRICE_ACTION',status:'FINALIZED',direct:{entryAt:boundary-12*M},finalResult:'LOSS'};
  fs.writeFileSync(file,JSON.stringify({history:[old],operation:null,seen:{},priceActionHistoryInvertedV1:true,priceActionReverseHistoryV2:true}));
  const start=boundary-20*H;
  const minutes=Array.from({length:(at-start)/M-1},(_,i)=>mirror({from:start+i*M,to:start+(i+1)*M,open:105,close:105,high:106,low:104,confirmed:true}));
  const minute={'TEST-OTC':[...minutes,candle]};let chosen=direction;
  const engine=createPriceAction({file,clock:()=>at,minute,hour:{'TEST-OTC':hours},available:()=>['TEST-OTC'],metadata:()=>({}),trend:()=>chosen?{...good,direction:chosen,trend:chosen==='CALL'?'Alta':'Baixa'}:null});
  return {engine,old,minute,setTrend:v=>chosen=v,setTime:v=>at=v};
 }
 for(const direction of ['CALL','PUT']){const f=fixture(direction);f.engine.tick();assert.equal(f.engine.operation?.direction,direction);assert.equal(f.engine.operation.direct.expiryAt,boundary+5*M);assert.equal(f.engine.operation.direct.touchNumber,2);const preserved=f.engine.snapshot().history.find(r=>r.id==='old');assert.equal(preserved.finalResult,f.old.finalResult);assert.equal(preserved.direct.entryAt,f.old.direct.entryAt);assert.equal(preserved.timeframe,'M5');assert.equal(preserved.analysisTimeframe,'M1');f.engine.tick();assert.equal(f.engine.snapshot().history.length,2);}
 const lateral=fixture('CALL',3*M);lateral.setTrend(null);lateral.engine.tick();assert.equal(lateral.engine.operation,null);
 const against=fixture('CALL',6*M);against.setTrend('PUT');against.engine.tick();assert.equal(against.engine.operation,null);
 for(const offset of [M,2*M]){const f=fixture('CALL',offset);f.engine.tick();assert.equal(f.engine.operation?.direction,'CALL');assert.equal(f.engine.operation.direct.expiryAt,boundary+offset+5*M);}
 const third=fixture('CALL',9*M);Object.assign(third.minute['TEST-OTC'].at(-4),{low:100,high:102,close:101});third.engine.tick();assert.equal(third.engine.operation?.direct.touchNumber,3);
 const fourth=fixture('CALL',12*M);for(const n of [-4,-7])Object.assign(fourth.minute['TEST-OTC'].at(n),{low:100,high:102,close:101});fourth.engine.tick();assert.equal(fourth.engine.operation,null);
 const z={type:'support',low:99,high:101,lastTouch:boundary-H,touches:1};
 const c=(i,touch)=>({from:boundary+i*M,to:boundary+(i+1)*M,low:touch?100:104,high:106,close:105,confirmed:true});
 assert.equal(zoneRetest([c(0,true)],z,boundary+M),null); // still first contact
 assert.equal(zoneRetest([c(0,false),c(1,true),c(2,true)],z,boundary+3*M).number,2);
 assert.equal(zoneRetest([c(0,false),c(1,true),c(2,false),c(3,true)],z,boundary+4*M).number,3);
 assert.equal(zoneRetest([c(0,false),c(1,true),c(2,false),c(3,true),c(4,false),c(5,true)],z,boundary+6*M).number,4);
 assert.equal(zoneRetest([c(0,false),c(2,true)],z,boundary+3*M),null);
 assert.equal(zoneRetest([c(0,false),{...c(1,true),close:98}],z,boundary+2*M),null);
 console.log('PASS: trend directions, risk guards, per-engine spacing, M5 alignment, PA trend/rejection, grid, dedup and history preservation');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
