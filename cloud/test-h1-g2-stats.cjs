const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),os=require('node:os');
const source=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
function fn(name){const a=source.indexOf('function '+name+'('),b=source.indexOf('\nfunction ',a+1);assert(a>=0);return source.slice(a,b);}
const context={history:[],finite(v){if(v===null||v===undefined||v==='')return null;const n=Number(v);return Number.isFinite(n)?n:null;}};vm.createContext(context);
vm.runInContext(`function tradeResult(direction,entry,exit){entry=finite(entry);exit=finite(exit);const d=String(direction||'').toUpperCase();if(!['CALL','PUT'].includes(d)||entry===null||exit===null)return null;if(entry===exit)return 'DRAW';return d==='CALL'?(exit>entry?'WIN':'LOSS'):(exit<entry?'WIN':'LOSS');}`,context);
vm.runInContext(fn('buildStats')+fn('normalizeHistoryFilter')+fn('historyStageResult')+fn('projectHistoryRow'),context);
const outcomes=['WIN_DIRECT','WIN_G1','LOSS','DRAW','PENDING'];
const stats=context.buildStats(outcomes.map(result=>({result})));
assert.equal(stats.resolved,3);assert.equal(stats.total,4);assert.equal(stats.accuracy,66.7);assert.equal(stats.draws,1);assert.equal(stats.winG2,0);
const legacy={result:'WIN_G2',direct:{result:'LOSS'}};
assert.equal(context.projectHistoryRow(legacy,'G1').result,'PENDING','legacy G2 summary is never promoted to a win');
const none=context.projectHistoryRow(legacy,'NONE');assert.equal(none.result,'LOSS');assert.equal(context.projectHistoryRow(none,'G1').result,'PENDING','only direct and G1 stages are projected');
assert.equal(context.projectHistoryRow({result:'PENDING',direct:{result:'LOSS'},g1:{result:'LOSS'},g2:{result:'WIN'}},'G1').result,'LOSS','legacy G2 data cannot override a G1 loss');
assert.equal(context.projectHistoryRow({result:'PENDING',direct:{result:'LOSS'},g1:{result:'LOSS'}},'G1').result,'LOSS');
const {createPriceAction}=require('./price-action'),M=60000,at=Date.parse('2026-10-20T12:00:00Z');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-h1-g2-'));
try{
 const file=path.join(root,'H1.json');let clock=at;
 const direct={asset:'TEST-OTC',direction:'CALL',entryAt:at,expiryAt:at+5*M,zone:{type:'support',low:99,high:101},recoveryMode:'NONE'};
 const op={id:'op-h1',asset:'TEST-OTC',direction:'CALL',engine:'PRICE_ACTION',status:'DIRECT',direct,g1:null,g2:null,recoveryMode:'NONE'};
 const legacy={id:'legacy',asset:'EUR/THB-OTC',engine:'PRICE_ACTION',status:'FINALIZED',direct:{entryAt:Date.parse('2026-10-20T03:07:00Z')},result:'LOSS'};
 fs.writeFileSync(file,JSON.stringify({history:[legacy],operation:op,seen:{}}));
 const opts={file,clock:()=>clock,available:()=>[],metadata:()=>({})};
 let engine=createPriceAction(opts);
 assert.equal(engine.snapshot('M1','OTC').history.length,1,'legacy H1 history migrates to its inferred M1 OTC profile');
 assert.equal(engine.snapshot('M5','OTC').history.length,1,'legacy active M5 OTC operation is restored into its own profile');
 function settle(close){
  engine.ingest('TEST-OTC',{from:at,to:at+5*M,open:100,close,confirmed:true},'M5');
  clock=at+5*M;engine.tick();
 }
 settle(99);
 assert.equal(engine.operation,null,'H1 Reteste finalizes after its single M5 stage; no Gale');
 const row=engine.snapshot('M5','OTC').history[0];
 assert.equal(row.id,op.id);assert.equal(row.result,'LOSS');assert.equal(row.timeframe,'M5');
 assert.equal(row.direct.expiryAt,at+5*M);assert.equal(row.g1,null);assert.equal(row.g2,null);
 engine=createPriceAction(opts);
 assert.equal(engine.operation,null,'restart preserves finalized state');
 assert.equal(engine.snapshot('M1','OTC').history.length,1,'restart preserves legacy M1 OTC history');
 assert.equal(engine.snapshot('M5','OTC').history.length,1,'restart preserves finalized M5 OTC history');
 assert.equal(context.projectHistoryRow(row,'NONE').result,'LOSS');
 console.log('PASS: H1 Reteste M5 expiry, no-Gale lifecycle, legacy profile migration, restart, history preservation, stats and recovery projections');
}finally{fs.rmSync(root,{recursive:true,force:true});}
