const assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {zones,rejection,createPriceAction}=require('./price-action');
const M=60000,H=60*M,T=Date.UTC(2026,9,20,12,8);
const bars=Array.from({length:30},(_,i)=>({from:Math.floor(T/H)*H-(30-i)*H,to:Math.floor(T/H)*H-(29-i)*H,open:102,close:102,high:104,low:i===25?100:101,confirmed:true}));
const support=zones(bars,T-M).find(z=>z.type==='support');assert.ok(support);
const touch={from:T-M,to:T,open:102,close:102,high:103,low:100,confirmed:true};
assert.ok(rejection(touch,support));
assert.ok(!rejection({...touch,close:99},support),'close through support');
assert.ok(!rejection({...touch,close:support.price},support),'close inside zone');
assert.ok(!rejection({...touch,confirmed:false},support),'unfinished candle');
assert.ok(rejection({...touch,low:99},support),'wick through then rejection');
const resistance={type:'resistance',low:103.8,high:104.2};
assert.ok(rejection({...touch,high:105},resistance));
assert.ok(!rejection({...touch,high:105,close:105},resistance));
assert.equal(zones(bars.map(x=>({...x,confirmed:false})),T).length,0);
assert.equal(zones(bars,T+3*H).length,0,'stale H1');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pa-test-'));
try {
  let t=T+500,minute={'EUR/USD':[touch]},hour={'EUR/USD':bars};
  const opts={file:path.join(dir,'state.json'),clock:()=>t,minute,hour,available:()=>['EUR/USD'],metadata:()=>({open:true})};
  let e=createPriceAction(opts);e.tick();let op=e.operation;
  assert.equal(op.direction,'CALL');assert.equal(op.direct.entryAt,T);assert.equal(op.direct.expiryAt,T+5*M);assert.equal(op.recoveryMode,'G1');
  e.tick();assert.equal(e.snapshot().history.length,1,'dedupe');
  e=createPriceAction(opts);assert.equal(e.operation.id,op.id,'restart');
  t=T+5*M+500;e.tick();assert.equal(e.operation.status,'DIRECT','missing price stays pending');
  minute['EUR/USD'].push({from:T,to:T+M,open:102,close:102,confirmed:true},{from:T+4*M,to:T+5*M,close:101,confirmed:true});
  e.tick();assert.equal(e.operation.status,'MG1');assert.equal(e.operation.g1.entryAt,T+5*M);assert.equal(e.operation.g1.expiryAt,T+10*M);assert.equal(e.operation.g1.direction,'CALL');
  e=createPriceAction(opts);assert.equal(e.operation.status,'MG1');
  minute['EUR/USD'].push({from:T+5*M,to:T+6*M,open:101,close:101,confirmed:true},{from:T+9*M,to:T+10*M,close:100,confirmed:true});
  t=T+10*M+500;e.tick();assert.equal(e.operation,null);assert.equal(e.snapshot().history[0].result,'LOSS');assert.equal(e.snapshot().history[0].g2,null);
  // No retrospectively invented entry when confirmation arrives too late.
  t=T+6000;const late=createPriceAction({...opts,file:path.join(dir,'late.json')});late.tick();assert.equal(late.operation,null);
  for(const [name,close,result] of [['win',103,'WIN_DIRECT'],['draw',102,'DRAW']]){
    t=T+500;const a=createPriceAction({...opts,file:path.join(dir,name+'.json')});a.tick();minute['EUR/USD'][2].close=close;t=T+5*M+500;a.tick();assert.equal(a.operation,null);assert.equal(a.snapshot().history[0].result,result);
  }
  console.log('PASS: H1 pivots, rejection vs breakout, exact 5-minute expiry, G1 cap, confirmed prices, draw, dedupe and restart');
} finally {fs.rmSync(dir,{recursive:true,force:true});}
