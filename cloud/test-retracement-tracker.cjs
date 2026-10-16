'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const {RetracementTracker,quoteTimestamp}=require('./retracement-tracker');
const T=1800000000000;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-retrace-'));
process.on('exit',()=>fs.rmSync(dir,{recursive:true,force:true}));let seq=0;
function setup(tf='M1',direction='CALL'){
 const file=path.join(dir,String(++seq)),events=[],tracker=new RetracementTracker(1,file,{log:e=>events.push(e)});
 const candidate={asset:'AUD/USD',timeframe:tf,isOtc:false,direction,price:100,lower:99.8,upper:100.2,formedAt:T-600000,touches:1,regionKey:'region',observedPrice:101,kind:'SUPPORT'};
 tracker.admit([candidate],T);return {tracker,file,events,candidate,r:tracker.active(tf)[0]};
}
function quote(s,offset,price=100,base=T){const d=s.candidate.timeframe==='M5'?300000:60000;s.tracker.observe({asset:s.r.asset,timeframe:s.r.timeframe,price,at:base+offset,receivedAt:base+offset,from:base,to:base+d});}
function settle(s,price){
 if(s.r.expiryMode==='AFTER_TOUCH'){
  const d=s.r.timeframe==='M5'?300000:60000,from=Math.floor(s.r.expiryAt/d)*d;
  s.tracker.observe({asset:s.r.asset,timeframe:s.r.timeframe,price,at:s.r.expiryAt,receivedAt:s.r.expiryAt,from,to:from+d});
 }else s.tracker.reconcile(s.r.asset,s.r.timeframe,[{from:s.r.expiryAt-(s.r.timeframe==='M5'?300000:60000),to:s.r.expiryAt,close:price,confirmed:true,retracementConfirmed:true}],s.r.expiryAt+1);
}
for(const tf of ['M1','M5'])test(tf+' global capacity across markets before publication/tracking',()=>{
 const s=setup(tf);const cap=tf==='M1'?2:3;s.tracker.records.clear();s.events.length=0;s.tracker.admit([s.candidate,...Array.from({length:8},(_,i)=>({...s.candidate,asset:'PAIR'+i,isOtc:i%2===0,regionKey:'z'+i}))],T);
 assert.equal(s.tracker.active(tf).length,cap);assert.equal(s.events.filter(e=>e.event==='published').length,cap);
 assert(s.tracker.active(tf).some(r=>r.isOtc));assert.equal(s.tracker.snapshot(tf).alerts.length,cap);
 s.tracker.admit([{...s.candidate,timeframe:tf==='M1'?'M5':'M1'}],T);assert.equal(s.tracker.active().length,cap+1);
});
test('rate persists across candles, no rolling expiry or repeated opportunities',()=>{const s=setup();for(let i=1;i<9;i++){s.tracker.admit([{...s.candidate,id:'changing'+i,expiryAt:T+i*60000}],T+i*60000);quote(s,10000,101,T+i*60000);}assert.equal(s.tracker.active().length,1);assert.equal(s.r.expiryAt,null);assert.equal(s.r.id,s.tracker.active()[0].id);assert.equal(s.tracker.history('M1').length,0);});
for(const [tf,offset,valid] of [['M1',10000,true],['M1',30000,true],['M1',30001,false],['M1',31000,false],['M5',239999,true],['M5',240000,false],['M5',270000,false]])test(tf+' touch at '+offset,()=>{const s=setup(tf);quote(s,offset);assert.equal(s.r.status,valid?'TOUCHED':'WATCH');if(valid)assert.equal(s.r.expiryAt,T+offset+(tf==='M5'?600000:180000));else assert.equal(s.tracker.history(tf).length,0);});
for(const direction of ['CALL','PUT'])for(const close of [99,100,101])test(direction+' result '+close,()=>{const s=setup('M1',direction);quote(s,20000);settle(s,close);const expected=close===100?'DRAW':((direction==='CALL')===(close>100)?'WIN':'LOSS');assert.equal(s.r.status,expected);assert.equal(s.tracker.history('M1')[0].status,expected);});
test('late first touch remains watched and can enter next candle',()=>{const s=setup();quote(s,31000);quote(s,32000,101);quote(s,10000,100,T+60000);assert.equal(s.r.touchedAt,T+70000);assert.equal(s.r.expiryAt,T+250000);});
test('confirmed breakout invalidates, absent candidate does not',()=>{const s=setup();s.tracker.admit([],T+60000);assert.equal(s.r.status,'WATCH');s.tracker.reconcile(s.r.asset,'M1',[0,1].map(i=>({from:T+i*60000,to:T+(i+1)*60000,close:99,confirmed:true})),T+120000);assert.equal(s.r.status,'INVALIDATED');assert.equal(s.tracker.history('M1').length,0);});
test('reconnect cannot infer a touch across missing quotes',()=>{const s=setup();quote(s,1000,101);quote(s,10000,99.9);assert.equal(s.r.status,'WATCH');assert(s.events.some(e=>e.reason==='quote_gap_no_inferred_touch'));quote(s,11000,100);assert.equal(s.r.status,'TOUCHED');});
test('contiguous quote crossing qualifies; historical wick never does',()=>{const s=setup();quote(s,10000,100.3);quote(s,11000,99.9);assert.equal(s.r.status,'TOUCHED');const z=setup();z.tracker.reconcile(z.r.asset,'M1',[{from:T,to:T+60000,high:102,low:98,close:101,confirmed:true,retracementConfirmed:true}],T+60000);assert.equal(z.r.status,'WATCH');});
test('restart preserves waiting, touched, results and deduplication',()=>{let s=setup();quote(s,10000);s.tracker=new RetracementTracker(1,s.file,{log:()=>{}});s.r=s.tracker.active()[0];assert.equal(s.r.status,'TOUCHED');settle(s,101);const again=new RetracementTracker(1,s.file,{log:()=>{}});again.admit([s.candidate],T+60000);assert.equal(again.active().length,0);assert.equal(again.history('M1').length,1);});
test('pending closure reserves slot and never becomes fabricated LOSS',()=>{const s=setup();quote(s,10000);s.tracker.reconcile(s.r.asset,'M1',[{from:T,to:T+60000,close:101,confirmed:true}],T+120000);assert.equal(s.r.status,'TOUCHED');assert.equal(s.tracker.history('M1').length,0);assert.equal(s.tracker.active().length,1);});
test('legacy history immutable and not trimmed by limit',()=>{const file=path.join(dir,'legacy');const legacy=Array.from({length:5},(_,i)=>({id:'old'+i,timeframe:'M1',isOtc:false,status:'WIN',price:100,expiryAt:T-i}));const raw=JSON.stringify(legacy);fs.writeFileSync(file,raw);const tracker=new RetracementTracker(1,file,{log:()=>{}});assert.equal(tracker.history('M1').length,5);tracker.save();assert.equal(fs.readFileSync(file,'utf8'),raw);});
test('fourth structural visit blocks entry; visits distinct from executions',()=>{const s=setup();s.r.visits=3;quote(s,10000);assert.equal(s.r.status,'INVALIDATED');assert.equal(s.r.executions,0);assert.equal(s.tracker.history('M1').length,0);});
test('radar/history share revision and no duplicate settlement',()=>{const s=setup();quote(s,10000);const before=s.tracker.snapshot('M1');assert.equal(before.alerts[0].status,'TOUCHED');settle(s,101);settle(s,99);const after=s.tracker.snapshot('M1');assert.equal(after.alerts.length,0);assert.equal(after.retracementHistory.length,1);assert.equal(after.retracementStats.WIN,1);assert(after.revision>before.revision);});
test('missing, stale, future and out-of-order timestamps rejected',()=>{const s=setup();for(const at of [null,T-10000,T+50000])s.tracker.observe({asset:s.r.asset,timeframe:'M1',price:100,at,receivedAt:T+10000,from:T,to:T+60000});assert.equal(s.r.status,'WATCH');quote(s,20000,101);quote(s,19000,100);assert.equal(s.r.status,'WATCH');});
test('timestamp units seconds milliseconds microseconds nanoseconds',()=>{for(const n of [T/1000,T,T*1000,T*1e6])assert.equal(quoteTimestamp(n),T);assert.equal(quoteTimestamp(undefined),null);});
test('corrupt state fails closed and never overwrites history',()=>{const file=path.join(dir,'broken');fs.writeFileSync(file+'.radar-v5','broken');const tr=new RetracementTracker(1,file,{log:()=>{}});assert.equal(tr.storageHealthy,false);assert.equal(fs.readFileSync(file+'.radar-v5','utf8'),'broken');});

test('M5 settles ten minutes from touch, not a native candle; restart preserves expiry',()=>{
 let s=setup('M5');quote(s,180000);assert.equal(s.r.expiryAt,T+780000);
 for(const end of [300000,600000])s.tracker.reconcile(s.r.asset,'M5',[{from:T+end-300000,to:T+end,close:99,confirmed:true,retracementConfirmed:true}],T+end);
 assert.equal(s.r.status,'TOUCHED');assert.equal(s.tracker.history('M5').length,0);
 s.tracker=new RetracementTracker(1,s.file,{log:()=>{}});s.r=s.tracker.active()[0];assert.equal(s.r.expiryAt,T+780000);settle(s,101);assert.equal(s.r.status,'WIN');
});
test('existing M5 pending records keep five-minute expiry and settlement',()=>{
 let s=setup('M5');quote(s,10000);s.r.expiryAt=T+300000;delete s.r.expiryBars;delete s.r.expiryMode;s.tracker.save();
 s.tracker=new RetracementTracker(1,s.file,{log:()=>{}});s.r=s.tracker.active()[0];assert.equal(s.r.expiryAt,T+300000);settle(s,99);assert.equal(s.r.status,'LOSS');
});
for(const direction of ['CALL','PUT'])for(const close of [99,100,101])test('10-minute M5 '+direction+' close '+close,()=>{const s=setup('M5',direction);quote(s,10000);settle(s,close);assert.equal(s.r.status,close===100?'DRAW':((direction==='CALL')===(close>100)?'WIN':'LOSS'));});

test('M1 spacing persists across restart and permits zero or one qualified pair',()=>{
 const s=setup();assert.equal(s.tracker.active('M1').length,1);quote(s,10000);settle(s,101);
 const next={...s.candidate,asset:'SECOND',regionKey:'new'};
 s.tracker.admit([next],T+60000);assert.equal(s.tracker.active('M1').length,0);
 const tr=new RetracementTracker(1,s.file,{log:()=>{}});tr.admit([next],T+179999);assert.equal(tr.active('M1').length,0);
 tr.admit([next],T+180000);assert.equal(tr.active('M1').length,1);assert.equal(tr.snapshot('M1').maxOpportunities,2);
});
test('M1 waiting rates survive cooldown; M5 has independent selection',()=>{
 const s=setup();const id=s.r.id;
 s.tracker.admit([{...s.candidate,asset:'SECOND',regionKey:'second'},{...s.candidate,timeframe:'M5'}],T+1000);
 assert.equal(s.tracker.active('M1').length,1);assert.equal(s.tracker.active('M1')[0].id,id);assert.equal(s.tracker.active('M5').length,1);
});
for(const tf of ['M1','M5'])test(tf+' fractional touch expiry exact duration and quote evidence',()=>{
 const s=setup(tf);quote(s,20123);assert.equal(s.r.expiryAt,s.r.touchedAt+(tf==='M5'?600000:180000));
 const d=tf==='M5'?300000:60000;
 function tick(at,price,receivedAt=at){const from=Math.floor(at/d)*d;s.tracker.observe({asset:s.r.asset,timeframe:tf,price,at,receivedAt,from,to:from+d});}
 tick(s.r.expiryAt-1,99);assert.equal(s.r.status,'TOUCHED');
 s.tracker.reconcile(s.r.asset,tf,[{from:s.r.expiryAt-d,to:s.r.expiryAt,close:99,confirmed:true,retracementConfirmed:true}],s.r.expiryAt);
 assert.equal(s.r.status,'TOUCHED');
 tick(s.r.expiryAt,99,s.r.expiryAt+3000);assert.equal(s.r.status,'TOUCHED');
 tick(s.r.expiryAt+1000,101);assert.equal(s.r.status,'WIN');assert.equal(s.r.closeQuoteAt,s.r.expiryAt+1000);
 tick(s.r.expiryAt+1001,99);assert.equal(s.r.status,'WIN');
});
test('missed expiry after reconnect remains unresolved, no late fabricated outcome',()=>{
 const s=setup('M5');quote(s,10000);s.tracker=new RetracementTracker(1,s.file,{log:e=>s.events.push(e)});s.r=s.tracker.active()[0];
 const at=s.r.expiryAt+1001,from=Math.floor(at/300000)*300000;
 s.tracker.observe({asset:s.r.asset,timeframe:'M5',price:101,at,receivedAt:at,from,to:from+300000});
 assert.equal(s.r.status,'TOUCHED');assert.equal(s.tracker.history('M5').length,0);assert(s.events.some(e=>e.reason==='missing_expiry_quote'));
});
test('explicit history reset is persisted once, preserves pending and dedup, new results survive restart',()=>{
 const s=setup();quote(s,10000);settle(s,101);
 s.tracker.legacy=[{id:'legacy',timeframe:'M5',status:'LOSS',expiryAt:T}];
 fs.writeFileSync(s.file,JSON.stringify(s.tracker.legacy));
 s.tracker.admit([{...s.candidate,asset:'PENDING',timeframe:'M5',regionKey:'pending'}],T+200000);
 assert.equal(s.tracker.resetHistoryOnce('test-reset'),true);
 assert.equal(s.tracker.history('M1').length,0);assert.equal(s.tracker.history('M5').length,0);assert.equal(s.tracker.active('M5').length,1);
 assert(fs.existsSync(s.file+'.radar-v5.before-reset-test-reset'));
 const tr=new RetracementTracker(1,s.file,{log:()=>{}});assert.equal(tr.resetHistoryOnce('test-reset'),false);assert.equal(tr.history('M5').length,0);
 tr.admit([s.candidate],T+300000);assert.equal(tr.active('M1').length,0);
 const r=tr.active('M5')[0];tr.observe({asset:r.asset,timeframe:'M5',price:100,at:T+301000,receivedAt:T+301000,from:T+300000,to:T+600000});
 tr.observe({asset:r.asset,timeframe:'M5',price:101,at:r.expiryAt,receivedAt:r.expiryAt,from:T+900000,to:T+1200000});
 assert.equal(tr.history('M5').length,1);
 const again=new RetracementTracker(1,s.file,{log:()=>{}});again.resetHistoryOnce('test-reset');assert.equal(again.history('M5').length,1);
});
