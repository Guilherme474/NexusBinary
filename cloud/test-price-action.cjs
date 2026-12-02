const assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {zones,rejection,createPriceAction}=require('./price-action');
const M=60000,H=60*M,T=Date.UTC(2026,9,20,12,8);
const bars=Array.from({length:30},(_,i)=>({from:Math.floor(T/H)*H-(30-i)*H,to:Math.floor(T/H)*H-(29-i)*H,open:102,close:102,high:104,low:i===25?100:101,confirmed:true}));
const support=zones(bars,T-M).find(z=>z.type==='support');assert.ok(support);
const touch={from:T-M,to:T,open:100.1,close:100.36,high:100.7,low:99.8,confirmed:true};
assert.ok(rejection(touch,support));
assert.ok(!rejection({...touch,close:99},support),'close through support');
assert.ok(!rejection({...touch,close:support.price},support),'close inside zone');
assert.ok(!rejection({...touch,confirmed:false},support),'unfinished candle');
assert.ok(rejection({...touch,low:99.8},support),'wick tests support then closes above');
const resistance={type:'resistance',low:103.8,high:104.2};
const resistanceTouch={open:103.85,close:103.6,high:104.2,low:103.25,confirmed:true};
assert.ok(rejection(resistanceTouch,resistance));
assert.ok(!rejection({...resistanceTouch,close:104},resistance),'close through resistance');
assert.equal(zones(bars.map(x=>({...x,confirmed:false})),T).length,0);
assert.equal(zones(bars,T+3*H).length,0,'stale H1');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pa-test-'));
try {
  let t=T+500;
  const retestStart=support.lastTouch+H,minuteRows=[];
  for(let from=retestStart;from<T-M;from+=M)minuteRows.push({from,to:from+M,open:101.5,close:101.5,high:102,low:101,confirmed:true});
  minuteRows.push(touch);
  const minute={'EUR/USD':minuteRows},hour={'EUR/USD':bars};
  const opts={file:path.join(dir,'state.json'),clock:()=>t,minute,hour,available:()=>['EUR/USD'],metadata:()=>({open:true}),
    trend:()=>({open:true,trendAligned:true,direction:'CALL',precisionRank:80,score:90,trend:'Alta',entryQuality:{blocked:false}})};
  let e=createPriceAction(opts);e.tick();let op=e.operation;
  assert.ok(op,'confirmed H1 support retest creates a signal');
  assert.equal(op.direction,'CALL');assert.equal(op.direct.entryAt,T);assert.equal(op.direct.expiryAt,T+5*M);assert.equal(op.recoveryMode,'NONE');
  e.tick();assert.equal(e.snapshot().history.length,1,'dedupe');
  e=createPriceAction(opts);assert.equal(e.operation.id,op.id,'restart');
  t=T+5*M+500;e.tick();assert.equal(e.operation.status,'DIRECT','missing price stays pending');
  minuteRows.push({from:T,to:T+M,open:102,close:102,confirmed:true},{from:T+4*M,to:T+5*M,open:101,close:101,confirmed:true});
  e.tick();assert.equal(e.operation,null,'H1 Reteste ends after one M5 stage; no Gale');
  let row=e.snapshot().history[0];assert.equal(row.result,'LOSS');assert.equal(row.g1,null);assert.equal(row.g2,null);
  e=createPriceAction(opts);assert.equal(e.operation,null,'restart after finalization');assert.equal(e.snapshot().history[0].result,'LOSS');
  // No retrospectively invented entry when confirmation arrives too late.
  t=T+6000;const late=createPriceAction({...opts,file:path.join(dir,'late.json')});late.tick();assert.equal(late.operation,null);
  const expiryCandle=minuteRows.find(c=>c.to===T+5*M);
  for(const [name,close,result] of [['win',103,'WIN_DIRECT'],['draw',102,'DRAW']]){
    t=T+500;const a=createPriceAction({...opts,file:path.join(dir,name+'.json')});a.tick();assert(a.operation);
    expiryCandle.close=close;t=T+5*M+500;a.tick();assert.equal(a.operation,null);assert.equal(a.snapshot().history[0].result,result);
  }
  // Consecutive-loss cleanup must read a terminal result even when a stale
  // finalResult field still says PENDING, including legacy direct.result rows.
  const lossEngine=createPriceAction({...opts,file:path.join(dir,'loss-cleanup.json')});
  const lossProfile=lossEngine.profiles['M1:OTC'];
  lossProfile.history=[
    {id:'loss-1',entryAt:T,result:'LOSS',finalResult:'PENDING'},
    {id:'loss-2',entryAt:T+M1,result:'LOSS',finalResult:'PENDING'},
    {id:'loss-3',entryAt:T+2*M1,direct:{result:'LOSS'},finalResult:'PENDING'},
    {id:'win-1',entryAt:T+3*M1,result:'WIN',finalResult:'PENDING'},
    {id:'loss-4',entryAt:T+4*M1,result:'LOSS',finalResult:'PENDING'},
    {id:'loss-5',entryAt:T+5*M1,result:'LOSS',finalResult:'PENDING'},
    {id:'draw-1',entryAt:T+6*M1,result:'DRAW',finalResult:'PENDING'},
    {id:'loss-6',entryAt:T+7*M1,result:'LOSS',finalResult:'PENDING'}
  ];
  const cleaned=lossEngine.snapshot('M1','OTC');
  assert.deepEqual(cleaned.history.map(x=>x.id),['loss-1','win-1','loss-4','draw-1','loss-6']);
  assert.deepEqual(new Set(cleaned.hiddenIds),new Set(['loss-2','loss-3','loss-5']));
  console.log('PASS: H1 pivots, support/resistance rejection, exact M5 expiry, no-Gale lifecycle, confirmed prices, draw, dedupe and restart');
} finally {fs.rmSync(dir,{recursive:true,force:true});}
