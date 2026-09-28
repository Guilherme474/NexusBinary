'use strict';
const assert=require('node:assert/strict');
const {evaluateWindow,research}=require('./research');
const {collectHistory}=require('./history-collector');
const {simulateG1}=require('./gale-analysis');
const {aggregateM15,m15Contexts,nearSwing,M15}=require('./m15-swing');
const candles=Array.from({length:120},(_,i)=>({t:1700000000000+i*60000,o:10,h:11,l:9,c:10,v:1}));
const row=i=>({i,t:candles[i].t,regime:'RANGE',quant:{direction:'CALL',momentum:.6},pa:{direction:'CALL',strength:.8},structure:{direction:'CALL',strength:.8},seq:{lowerWick:.5,upperWick:0,closePos:.8,ret3:1,emaSlope:1,rangeExpansion:1.2,bodyNorm:.5}});
const args={cs:candles,rows:[row(60)],start:60,end:75,horizon:1,strategy:'range_rejection',config:{pa:.7,momentum:.35},step:60000};
candles[61].c=9;
candles[62].c=9; // First loss, G1 draw: the cycle still has a loss.
const result=evaluateWindow(args);
assert.equal(result.signals,1);assert.equal(result.finalLosses,1);assert.equal(result.draws,0);assert.equal(result.assertividade,0);
const profiled=evaluateWindow({...args,profile:true});
assert.equal(Object.values(profiled.trainProfile.byExpansion).reduce((n,b)=>n+b.signals,0),profiled.signals);
assert.equal(Object.values(profiled.trainProfile.byStreak).reduce((n,b)=>n+b.finalLosses,0),profiled.finalLosses);
const legacy=simulateG1({candles,trades:[{t:candles[60].t,direction:'CALL'}]});
assert.equal(legacy.finalLosses,1);assert.equal(legacy.draws,0);
candles[61].c=10;
assert.equal(evaluateWindow(args).draws,1); // First-leg draw cannot be a win.
candles[61].c=9;candles[62].c=11;
assert.equal(evaluateWindow(args).g1Wins,1);
const overlapping=evaluateWindow({...args,rows:[row(60),row(61)]});
assert.equal(overlapping.signals,1);
candles[62].t+=60000;
assert.equal(evaluateWindow(args).skippedGap,1);
candles[62].t=candles[61].t+60000;
candles[61].c=11;
const reversal={...row(60),quant:{direction:'PUT',momentum:.5,rsi:30},pa:{direction:'CALL',strength:.8},
  seq:{...row(60).seq,lowerWick:.6,closePos:.8},supportDistance:.05,priorMove:-1};
const reversalConfig={wick:.4,rsi:45,touch:.15,maxBreak:.4,edge:.6};
assert.equal(evaluateWindow({...args,rows:[reversal],strategy:'range_support_reversal',config:reversalConfig}).directWins,1);
assert.equal(evaluateWindow({...args,rows:[{...reversal,supportDistance:-.8}],strategy:'range_support_reversal',config:reversalConfig}).signals,0);
assert.equal(evaluateWindow({...args,rows:[{...row(60),seq:{...row(60).seq,rangeExpansion:1.3}}],strategy:'range_wick_stable',
  config:{momentum:.35,wick:.4,maxExpansion:1.05}}).signals,0);
const m15Config={wick:.35,rsi:50,touch:.4,maxBreak:.4,edge:.55,clusterWidth:.3,minTouches:1};
const m15Row={...reversal,low:9.9,high:10.3,close:10.1,availableAt:candles[60].t+60000,
  m15:{closedAt:candles[60].t,atr:1,supports:[{price:9.8}],resistances:[]}};
assert.equal(evaluateWindow({...args,rows:[m15Row],strategy:'m15_swing_reversal',config:m15Config}).directWins,1);
assert.equal(evaluateWindow({...args,rows:[{...m15Row,m15:{...m15Row.m15,closedAt:m15Row.availableAt+1}}],
  strategy:'m15_swing_reversal',config:m15Config}).signals,0);
assert.equal(evaluateWindow({...args,rows:[{...m15Row,supportDistance:.05}],strategy:'range_support_m15',
  config:{...reversalConfig,m15Touch:.4,m15Break:.4,clusterWidth:.3,minTouches:1}}).directWins,1);
assert.equal(nearSwing([{price:9.8}],9.9,10.1,1,{...m15Config,minTouches:2},true),false);
const m15Base=Math.floor(1700000000000/M15)*M15;
const lowBars=step=>Array.from({length:30},(_,j)=>Array.from({length:M15/step},(_,k)=>({
  t:m15Base+j*M15+k*step,o:11,h:12,l:j===18?9:10,c:11
}))).flat();
const lowM5=lowBars(300000),highM15=aggregateM15(lowM5,300000);
assert.equal(highM15.length,30);
const contextM5=m15Contexts(lowM5,300000);
assert.equal(contextM5[19*3+2].supports.some(x=>x.price===9),false); // Right bar 2 has not closed.
assert.equal(contextM5[20*3+1].supports.some(x=>x.price===9),false);
assert.equal(contextM5[20*3+2].supports.some(x=>x.price===9),true);
assert(contextM5[20*3+2].supports.every(x=>x.confirmedAt<=lowM5[20*3+2].t+300000));
const modifiedFuture=lowM5.map((c,k)=>k>=21*3?{...c,l:8,h:14}:c);
assert.deepEqual(m15Contexts(modifiedFuture,300000)[20*3+2],contextM5[20*3+2]);
const missingBar=lowM5.filter((_,k)=>k!==20*3+1);
assert.equal(aggregateM15(missingBar,300000).length,29);
assert.equal(m15Contexts(missingBar,300000)[20*3+1].supports.some(x=>x.price===9),false);
const contextM1=m15Contexts(lowBars(60000),60000);
assert.equal(contextM1[20*15+13].supports.some(x=>x.price===9),false);
assert.equal(contextM1[20*15+14].supports.some(x=>x.price===9),true);
const series=Array.from({length:1600},(_,i)=>({t:1700000000000+i*60000,o:1+i*.00001,h:1.001+i*.00001,l:.999+i*.00001,c:1.00001+i*.00001}));
const study=research({candles:series,symbol:'EURUSD-OTC',timeframe:'M1'});
assert.equal(study.status,'OK');
assert.deepEqual([...new Set(study.candidates.map(x=>x.expiryMinutes))],[1,2,3]);
assert(study.candidates.some(x=>x.strategy==='range_support_reversal'));
assert(study.candidates.some(x=>x.strategy==='m15_swing_reversal'));
assert(study.candidates.some(x=>x.strategy==='range_support_m15'));
const m5=research({candles:series.map((c,i)=>({...c,t:1700000000000+i*300000})),symbol:'EURUSD-OTC',timeframe:'M5'});
assert.deepEqual([...new Set(m5.candidates.map(x=>x.expiryMinutes))],[5,10,15]);
assert(study.candidates.every(x=>x.status==='INSUFFICIENT_TRAIN'||x.holdout==='SEALED'||x.holdout==='OPENED_ONCE'));
(async()=>{
  const complete=Array.from({length:1700},(_,i)=>({...series[i%series.length],t:(1700000000000+i*60000),closed:true}));
  let calls=0;
  const transport={connected:false,async connect(){this.connected=true},async disconnect(){this.connected=false},
    async history({count,end}){calls++;return complete.filter(x=>x.t/1000+60<=end).slice(-count)}};
  const fetched=await collectHistory({transport,symbol:'EURUSD-OTC',timeframe:'M1',count:1200,pageSize:600});
  assert.equal(fetched.length,1200);assert(calls>=2);
  console.log('research and pagination ok');
})().catch(error=>{console.error(error);process.exitCode=1});
