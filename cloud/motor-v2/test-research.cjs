'use strict';
const assert=require('node:assert/strict');
const {evaluateWindow,research,buildRows,chooseColorDirection}=require('./research');
const {wilson}=require('./validation');
const {collectHistory}=require('./history-collector');
const {simulateG1}=require('./gale-analysis');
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
const swingConfig={wick:.3,rsi:50,near:.25,maxBreak:.55,edge:.55,move:.2};
assert.equal(evaluateWindow({...args,rows:[reversal],strategy:'swing_rejection',config:swingConfig}).directWins,1);
assert.equal(evaluateWindow({...args,rows:[{...reversal,supportDistance:-1}],strategy:'swing_rejection',
  config:swingConfig}).signals,0);
const turned={...reversal,swingTurn:{bottomNear:0,bottomConfirm:.3,bottomBreak:-.1}};
const turnConfig={near:.25,maxBreak:.3,edge:.55,move:.25,confirm:.15};
assert.equal(evaluateWindow({...args,rows:[turned],strategy:'swing_turn_confirm',config:turnConfig}).directWins,1);
assert.equal(evaluateWindow({...args,rows:[{...turned,swingTurn:{...turned.swingTurn,bottomConfirm:-.1}}],
  strategy:'swing_turn_confirm',config:turnConfig}).signals,0);
const series=Array.from({length:1600},(_,i)=>({t:1700000000000+i*60000,o:1+i*.00001,h:1.001+i*.00001,l:.999+i*.00001,c:1.00001+i*.00001}));
const study=research({candles:series,symbol:'EURUSD-OTC',timeframe:'M1'});
assert.equal(study.status,'OK');
assert.deepEqual([...new Set(study.candidates.map(x=>x.expiryMinutes).filter(Number.isFinite))],[1,2,3]);
assert(study.candidates.some(x=>x.strategy==='range_support_reversal'));
assert(study.candidates.some(x=>x.strategy==='swing_rejection'));
assert(study.candidates.some(x=>x.strategy==='swing_turn_confirm'));
assert(study.candidates.some(x=>x.strategy==='green_red_micro_down_30'));
assert.deepEqual(study.candidates.filter(x=>x.strategy.startsWith('red_green_')).map(x=>x.expiryMinutes),[1,1]);
assert.deepEqual(study.candidates.filter(x=>x.strategy==='green_red_micro_down_30').map(x=>x.expiryMinutes),[1]);
assert.deepEqual(study.candidates.filter(x=>x.strategy==='color_context_auto').map(x=>x.expiryMinutes),[1]);
assert.deepEqual(study.candidates.filter(x=>x.strategy==='range_rejection').map(x=>x.expiryMinutes),[1,2,3]);
const score=(wins,signals)=>({wins,signals,assertividade:wins/signals,confidence95:wilson(wins,signals)});
assert.equal(chooseColorDirection('PUT',score(200,250),score(170,250)),'CALL');
assert.equal(chooseColorDirection('PUT',score(180,250),score(178,250)),'PUT');
assert.equal(chooseColorDirection('PUT',score(110,120),score(90,120)),null);
assert(study.candidates.some(x=>x.strategy==='repeat_streak'));
const auto=study.candidates.find(x=>x.strategy==='repeat_auto');
assert(auto&&auto.train.signals>=200&&auto.holdout==='SEALED');
const changedAfterTraining=series.map((c,i)=>i>=800?{...c,c:c.o-.00001}:c);
const changedStudy=research({candles:changedAfterTraining,symbol:'EURUSD-OTC',timeframe:'M1'});
const sameAuto=changedStudy.candidates.find(x=>x.strategy==='repeat_auto');
assert.deepEqual({h:auto.horizon,config:auto.config,train:auto.train},
  {h:sameAuto.horizon,config:sameAuto.config,train:sameAuto.train});
assert.equal(auto.repeatBaseline.signals>=auto.validation.signals,true);
assert.deepEqual(study.candidates.find(x=>x.strategy==='color_context_auto').trainDecisions,
  changedStudy.candidates.find(x=>x.strategy==='color_context_auto').trainDecisions);
assert(study.candidates.every(x=>x.holdout==='SEALED'||x.status==='INSUFFICIENT_TRAIN'));
const micro=Array.from({length:100},(_,i)=>({t:1700000000000+i*60000,o:1,h:1.0005,l:.9995,
  c:i===59||i%4===0&&i!==60?1.0001:.9999,v:1}));
const microRows=buildRows(micro, {symbol:'EURUSD-OTC',timeframe:'M1',market:'OTC',assetClass:'FOREX'});
const microSignal=microRows.find(x=>x.i===60);
assert(microSignal.candlePattern30.red>microSignal.candlePattern30.green);
const microArgs={cs:micro,rows:[microSignal],start:60,end:80,horizon:1,strategy:'green_red_micro_down_30',config:{lookback:30},step:60000};
micro[61].c=1.001;micro[62].c=.999;
assert.equal(evaluateWindow(microArgs).g1Wins,1);
assert.equal(Object.values(evaluateWindow({...microArgs,profile:true}).trainProfile.byRedMargin).reduce((n,b)=>n+b.signals,0),1);
assert.equal(evaluateWindow({...microArgs,strategy:'green_red_baseline'}).g1Wins,1);
const dynamicSellPattern={...microArgs,strategy:'color_context_auto',config:{directions:{green_red_red_majority:'CALL'}}};
assert.equal(evaluateWindow(dynamicSellPattern).directWins,1); // A green-red pattern may become CALL.
assert.equal(Object.values(evaluateWindow({...dynamicSellPattern,profile:true}).trainProfile.byContext)
  .reduce((n,b)=>n+b.signals,0),1);
const futureMicro=micro.map((c,i)=>i>=61?{...c,o:1,h:1.002,l:.998,c:1.0015}:c);
assert.deepEqual(buildRows(futureMicro,{symbol:'EURUSD-OTC',timeframe:'M1',market:'OTC',assetClass:'FOREX'}).find(x=>x.i===60),microSignal);
const tied=micro.map((c,i)=>i>=31&&i<=60?{...c,c:i===59||i%2===1?1.0001:.9999}:c);
assert.equal(evaluateWindow({...microArgs,rows:[buildRows(tied,{symbol:'EURUSD-OTC',timeframe:'M1',market:'OTC',assetClass:'FOREX'}).find(x=>x.i===60)]}).signals,0);
const gapMicro=micro.map((c,i)=>i===45?{...c,t:c.t+1000}:c);
assert.equal(buildRows(gapMicro,{symbol:'EURUSD-OTC',timeframe:'M1',market:'OTC',assetClass:'FOREX'}).find(x=>x.i===60).candlePattern30,null);
const redGreen=Array.from({length:100},(_,i)=>({t:1700000000000+i*60000,o:1,h:1.001,l:.999,
  c:i===59||i%4===0&&i!==60?.9999:1.0001,v:1}));
const redGreenMeta={symbol:'EURUSD-OTC',timeframe:'M1',market:'OTC',assetClass:'FOREX'};
const redGreenRow=buildRows(redGreen,redGreenMeta).find(x=>x.i===60);
assert(redGreenRow.candlePattern30.previousRed&&redGreenRow.candlePattern30.currentGreen);
assert(redGreenRow.candlePattern30.green>redGreenRow.candlePattern30.red);
const redGreenArgs={cs:redGreen,rows:[redGreenRow],start:60,end:80,horizon:1,
  strategy:'red_green_uptrend_30',config:{lookback:30},step:60000};
redGreen[61].c=.9998;redGreen[62].c=1.0002;
assert.equal(evaluateWindow(redGreenArgs).g1Wins,1);
redGreen[62].c=1;
assert.equal(evaluateWindow(redGreenArgs).finalLosses,1); // G1 draw after a direct loss.
redGreen[61].c=1;
assert.equal(evaluateWindow(redGreenArgs).draws,1);
redGreen[61].c=1.0002;redGreen[61].o=1.0003;
assert.equal(evaluateWindow(redGreenArgs).directWins,0); // Next open is the fill, not signal close.
redGreen[61].o=1;
redGreen[61].c=.9998;
assert.equal(evaluateWindow({...redGreenArgs,strategy:'color_context_auto',
  config:{directions:{red_green_green_majority:'PUT'}}}).directWins,1);
redGreen[61].c=1.0002;
const equalThirty=redGreen.map((c,i)=>i>=31&&i<=60?{...c,c:i%2===0?1.0001:.9999}:c);
const equalRow=buildRows(equalThirty,redGreenMeta).find(x=>x.i===60);
assert.equal(evaluateWindow({...redGreenArgs,rows:[equalRow]}).signals,0);
assert.equal(evaluateWindow({...redGreenArgs,rows:[equalRow],strategy:'red_green_buy'}).signals,1);
const redGreenFuture=redGreen.map((c,i)=>i>=61?{...c,c:1.0004}:c);
assert.deepEqual(buildRows(redGreenFuture,redGreenMeta).find(x=>x.i===60),redGreenRow);
const repeated=Array.from({length:100},(_,i)=>({t:1700000000000+i*60000,o:1,h:1.001,l:.999,
  c:i>=58&&i<=60?.9998:1.0002,v:1}));
const repeatedMeta={symbol:'EURUSD-OTC',timeframe:'M1',market:'OTC',assetClass:'FOREX'};
const repeatRow=buildRows(repeated,repeatedMeta).find(x=>x.i===60);
assert.deepEqual(repeatRow.repeat,{direction:'PUT',length:3});
const repeatArgs={cs:repeated,rows:[repeatRow],start:60,end:80,horizon:1,strategy:'repeat_streak',config:{minStreak:3},step:60000};
repeated[61].c=.9997;
assert.equal(evaluateWindow(repeatArgs).directWins,1);
assert.equal(evaluateWindow({...repeatArgs,config:{minStreak:4}}).signals,0);
repeated[61].o=.9995;
assert.equal(evaluateWindow(repeatArgs).directWins,0); // Next open, not the signal close, is the entry.
repeated[61].o=1;
repeated[61].c=1.0003;repeated[62].c=1.0003;
assert.equal(evaluateWindow(repeatArgs).finalLosses,1);
const gapRepeat=repeated.map((c,i)=>i===59?{...c,t:c.t+1000}:c);
assert.equal(buildRows(gapRepeat,repeatedMeta).find(x=>x.i===60).repeat.length,1);
const dojiRepeat=repeated.map((c,i)=>i===60?{...c,c:c.o}:c);
assert.equal(buildRows(dojiRepeat,repeatedMeta).find(x=>x.i===60).repeat.length,0);
const meta={symbol:'EURAUD-OTC',timeframe:'M1',market:'OTC',assetClass:'FOREX'};
const known=buildRows(series.slice(0,120),meta).at(-1);
const futureChanged=series.slice(0,160).map((c,i)=>i>=120?{...c,o:2,h:3,l:1,c:2.5}:c);
assert.deepEqual(buildRows(futureChanged,meta).find(x=>x.i===119),known);
const m5=research({candles:series.map((c,i)=>({...c,t:1700000000000+i*300000})),symbol:'EURUSD-OTC',timeframe:'M5'});
assert.deepEqual([...new Set(m5.candidates.map(x=>x.expiryMinutes))],[5,10,15]);
assert(m5.candidates.every(x=>!x.strategy.startsWith('red_green_')));
assert(m5.candidates.every(x=>x.strategy!=='green_red_micro_down_30'));
assert(m5.candidates.every(x=>x.strategy!=='color_context_auto'));
assert(study.candidates.every(x=>x.status==='INSUFFICIENT_TRAIN'||x.holdout==='SEALED'||x.holdout==='OPENED_ONCE'));
(async()=>{
  const complete=Array.from({length:1700},(_,i)=>({...series[i%series.length],t:(1700000000000+i*60000),closed:true}));
  let calls=0;
  const transport={connected:false,async connect(){this.connected=true},async disconnect(){this.connected=false},
    async history({count,end}){calls++;return complete.filter(x=>x.t/1000+60<=end).slice(-count)}};
  const fetched=await collectHistory({transport,symbol:'EURUSD-OTC',timeframe:'M1',count:1200,pageSize:600});
  assert.equal(fetched.length,1200);assert(calls>=2);
  const cutoff=Math.floor(complete[1599].t/1000);
  const older=await collectHistory({transport,symbol:'EURUSD-OTC',timeframe:'M1',count:1200,pageSize:600,endTime:cutoff});
  assert.equal(older.length,1200);
  assert(older.at(-1).t+60000<=cutoff*1000);
  console.log('research and pagination ok');
})().catch(error=>{console.error(error);process.exitCode=1});
