const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),os=require('node:os');
const source=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
function fn(name){const a=source.indexOf('function '+name+'('),b=source.indexOf('\nfunction ',a+1);assert(a>=0);return source.slice(a,b);}
const context={history:[],finite(v){if(v===null||v===undefined||v==='')return null;const n=Number(v);return Number.isFinite(n)?n:null;}};vm.createContext(context);
vm.runInContext(`function tradeResult(direction,entry,exit){entry=finite(entry);exit=finite(exit);const d=String(direction||'').toUpperCase();if(!['CALL','PUT'].includes(d)||entry===null||exit===null)return null;if(entry===exit)return 'DRAW';return d==='CALL'?(exit>entry?'WIN':'LOSS'):(exit<entry?'WIN':'LOSS');}`,context);
vm.runInContext(fn('buildStats')+fn('normalizeHistoryFilter')+fn('historyStageResult')+fn('projectHistoryRow'),context);
const outcomes=['WIN_DIRECT','WIN_G1','WIN_G2','LOSS','DRAW','PENDING'];
const stats=context.buildStats(outcomes.map(result=>({result})));
assert.equal(stats.resolved,4);assert.equal(stats.total,5);assert.equal(stats.accuracy,75);assert.equal(stats.draws,1);
const legacy={result:'WIN_G2',direct:{result:'LOSS'}};
assert.equal(context.projectHistoryRow(legacy,'G2').result,'PENDING','unconfirmed recovery cannot inherit a summary WIN_G2');
const none=context.projectHistoryRow(legacy,'NONE');assert.equal(none.result,'LOSS');assert.equal(context.projectHistoryRow(none,'G2').result,'PENDING','recovery remains pending without a confirmed G1/G2 result');
assert.equal(context.projectHistoryRow({result:'PENDING',direct:{result:'LOSS'},g1:{result:'LOSS'}},'G2').result,'PENDING');
assert.equal(context.projectHistoryRow({result:'PENDING',direct:{result:'LOSS'},g1:{result:'LOSS'}},'G1').result,'LOSS');
const {createPriceAction}=require('./price-action'),M=60000,at=Date.parse('2026-10-20T12:00:00Z');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-h1-g2-'));
try{
 for(const rec of ['G1','G2']){
  const file=path.join(root,rec+'.json');let clock=at;
  const direct={asset:'TEST-OTC',direction:'CALL',entryAt:at,expiryAt:at+3*M,zone:{type:'support',low:99,high:101},recoveryMode:rec};
  const op={id:'op-'+rec,asset:'TEST-OTC',direction:'CALL',engine:'PRICE_ACTION',status:'DIRECT',direct,recoveryMode:rec};
  const hidden={id:'hidden',asset:'EUR/THB-OTC',engine:'PRICE_ACTION',status:'FINALIZED',direct:{entryAt:Date.parse('2026-10-20T03:07:00Z')},result:'LOSS'};
  fs.writeFileSync(file,JSON.stringify({history:[hidden],operation:op,seen:{},priceActionHistoryInvertedV1:true,priceActionReverseHistoryV2:true}));
  const candles=[];
  const opts={file,clock:()=>clock,minute:{'TEST-OTC':candles},hour:{},available:()=>[],metadata:()=>({})};
  let engine=createPriceAction(opts);assert.equal(engine.snapshot().history.length,1,'legacy Price Action history remains visible in its isolated profile');assert.equal(JSON.parse(fs.readFileSync(file)).history.length,1,'restart never deletes legacy history');
  function settle(index,open,close){const start=at+index*3*M;candles.push({from:start,to:start+M,open,close:open,confirmed:true},{from:start+2*M,to:start+3*M,open,close,confirmed:true});clock=start+3*M;engine.tick();}
  settle(0,100,99);assert.equal(engine.operation.status,'MG1');assert.equal(engine.snapshot().history.filter(r=>r.id===op.id).length,1);
  settle(1,99,98);
  if(rec==='G1'){assert.equal(engine.operation,null);assert.equal(engine.snapshot().history[0].result,'LOSS');continue;}
  assert.equal(engine.operation.status,'MG2');assert.equal(engine.snapshot().radar.best.stage,'MG2');assert.equal(engine.operation.g2.expiryAt,at+9*M);
  engine=createPriceAction(opts);assert.equal(engine.operation.status,'MG2');
  settle(2,98,99);assert.equal(engine.operation,null);
  const row=engine.snapshot().history[0];assert.equal(row.result,'WIN_G2');assert.equal(row.expiryAt,at+9*M);assert.equal(row.g1.result,'LOSS');assert.equal(row.g2.result,'WIN');
  assert.equal(context.projectHistoryRow(row,'NONE').result,'LOSS');assert.equal(context.projectHistoryRow(row,'G1').result,'LOSS');assert.equal(context.projectHistoryRow(row,'G2').result,'WIN_G2');
 }
 console.log('PASS: H1 G2 lifecycle/restart, legacy G1, legacy-history preservation, stats and recovery projections');
}finally{fs.rmSync(root,{recursive:true,force:true});}
