'use strict';
const assert=require('node:assert/strict');
const {researchScenarioSelector,evaluateWindow,buildRows,direction}=require('./research');
const {classifyScenario,routeScenario,VERSION}=require('./scenario-selector');
const {selectLiveScenario}=require('./scenario-shadow');
const step=60000,n=6000,startTime=1700000000000;
const cs=Array.from({length:n},(_,i)=>({t:startTime+i*step,o:10,h:12,l:8,c:11}));
const makeRow=i=>({i,t:cs[i].t,score:.6,agreement:4,regime:'RANGE',
  context30:{efficiency:.5,driftATR:3},quant:{direction:'CALL',momentum:.7,rsi:60},
  pa:{direction:'CALL',strength:.9},structure:{direction:'CALL',strength:.9},repeat:{direction:'CALL',length:3},
  seq:{rangeExpansion:1.1,emaSlope:.5,ret3:.4,bodyNorm:.7,closePos:.8,lowerWick:.1,upperWick:.1},
  supportDistance:2,resistanceDistance:2,priorMove:1,swingTurn:{topNear:-2,bottomNear:-2}});
const rows=Array.from({length:n-60},(_,i)=>makeRow(i+60));
const args={cs,rows,split:{trainEnd:3000,validationEnd:4800},windows:[[3000,3600],[3600,4200],[4200,4800]],horizon:1,step,timeframe:'M1',symbol:'TEST-OTC'};
const study=researchScenarioSelector(args);
assert.equal(classifyScenario(makeRow(60)),'TREND_UP');
assert.equal(classifyScenario({...makeRow(60),context30:{efficiency:.5,driftATR:-3},seq:{...makeRow(60).seq,emaSlope:-.5}}),'TREND_DOWN');
assert.equal(classifyScenario({...makeRow(60),context30:{efficiency:.1,driftATR:.3}}),'RANGE');
assert.equal(classifyScenario({...makeRow(60),context30:{efficiency:.2,driftATR:.3}}),'TRANSITION');
assert.equal(classifyScenario({...makeRow(60),seq:{...makeRow(60).seq,rangeExpansion:3}}),'VOLATILITY_RISK');
assert.equal(study.model.maxGale,1);
assert.equal(study.model.expiryMinutes,1);
assert.equal(study.model.version,VERSION);
assert.equal(study.holdout,'SEALED');
assert.equal(study.status,'AWAITING_INDEPENDENT_FUTURE_REPLICATION'); // Synthetic fixture, never market evidence.
assert(study.validation.signals>=500);
assert.equal(study.validation.directWins,study.validation.signals); // Next open=10, prior close=11.
assert.equal(Object.values(study.validation.attribution).reduce((n,b)=>n+b.signals,0),study.validation.signals);
assert(study.validation.signals<=Math.ceil((4800-3000)/3)); // Strategies cannot multiply overlapping cycles.
assert.equal(study.model.routes.TREND_UP.strategy,'momentum_confirm');
assert.equal(routeScenario({...makeRow(60),context30:{efficiency:.1,driftATR:0}},study.model,direction).direction,null);
assert.equal(routeScenario({...makeRow(60),seq:{...makeRow(60).seq,rangeExpansion:.1}},study.model,direction).reason,'CHOSEN_STRATEGY_NOT_TRIGGERED');

// The selector cannot choose parameters/strategies using validation or holdout labels.
const changedOOS=cs.map((c,i)=>i>=3000?{...c,c:9}:c);
const oosStudy=researchScenarioSelector({...args,cs:changedOOS});
assert.deepEqual(oosStudy.model,study.model);
assert.equal(oosStudy.validation.assertividade,0);
assert.equal(oosStudy.status,'RESEARCH_ONLY');
const changedHoldout=cs.map((c,i)=>i>=4800?{...c,c:9}:c);
assert.deepEqual(researchScenarioSelector({...args,cs:changedHoldout}),study);
const changedSelection=cs.map((c,i)=>i>=1800&&i<3000?{...c,c:9}:c);
const selectionStudy=researchScenarioSelector({...args,cs:changedSelection});
assert.deepEqual(selectionStudy.model.specialists,study.model.specialists);
assert.deepEqual(selectionStudy.model.routes,{});
assert.equal(selectionStudy.validation.signals,0);
assert.equal(selectionStudy.status,'ABSTAIN_INSUFFICIENT_SCENARIO_EVIDENCE');

// The accounting reserves exactly two legs and never upgrades a G1 DRAW to WIN.
const tiny=cs.slice(0,90).map(c=>({...c}));
tiny[61]={...tiny[61],o:10,c:9};tiny[62]={...tiny[62],o:9,c:9};tiny[63].c=12;
const one={cs:tiny,rows:[makeRow(60)],start:60,end:75,horizon:1,step,strategy:'scenario_selector',
  resolveSignal:()=>({direction:'CALL',strategy:'test',scenario:'TREND_UP'}),forceNextOpen:true};
assert.equal(evaluateWindow(one).finalLosses,1);
assert.equal(evaluateWindow(one).g1Wins,0);
tiny[61].c=10;
assert.equal(evaluateWindow(one).draws,1);
assert.equal(evaluateWindow(one).wins,0);
tiny[62].t+=step;
assert.equal(evaluateWindow(one).skippedGap,1);

// Live shadow refuses future/gapped/late inputs and never claims an executable historical fill.
const liveSeries=Array.from({length:100},(_,i)=>({t:startTime+i*step,o:1+i*.001,h:1.002+i*.001,l:.999+i*.001,c:1.001+i*.001,closed:true}));
const liveModel={...study.model,trainingEnd:new Date(startTime).toISOString()};
const event={source:'IQ_OPTION',market:'OTC',symbol:'TEST-OTC',timeframe:'M1',assetClass:'FOREX',candle:liveSeries[80]};
const now=liveSeries[80].t+step+2000;
const live=selectLiveScenario({event,history:liveSeries,model:liveModel,now});
assert.equal(live.execution,'NOT_EXECUTED');assert.equal(live.performanceEvaluated,false);
const corruptFuture=liveSeries.map((c,i)=>i>80?{...c,o:10,h:11,l:8,c:9}:c);
assert.deepEqual(selectLiveScenario({event,history:corruptFuture,model:liveModel,now}),live);
assert.equal(selectLiveScenario({event,history:liveSeries,model:{...liveModel,symbol:'OTHER-OTC'},now}).reason,'MODEL_MISMATCH');
assert.equal(selectLiveScenario({event,history:liveSeries,model:liveModel,now:now+60000}).reason,'DELAYED_CANDLE_NO_ENTRY');
assert.equal(selectLiveScenario({event,history:liveSeries.filter((c,i)=>i!==50),model:liveModel,now}).reason,'INSUFFICIENT_CONTIGUOUS_HISTORY');
assert.equal(selectLiveScenario({event,history:liveSeries,model:{...liveModel,trainingEnd:new Date(now+step).toISOString()},now}).reason,'MODEL_TRAINED_IN_FUTURE');
const prefix=buildRows(liveSeries.slice(0,81),{symbol:'TEST-OTC',timeframe:'M1'}).at(-1);
assert.deepEqual(buildRows(corruptFuture,{symbol:'TEST-OTC',timeframe:'M1'}).find(r=>r.i===80),prefix);
const m5=researchScenarioSelector({...args,cs:cs.map((c,i)=>({...c,t:startTime+i*300000})),step:300000,timeframe:'M5',horizon:2});
assert.equal(m5.expiryMinutes,10);assert.equal(m5.model.maxGale,1);assert.equal(m5.holdout,'SEALED');
console.log('scenario selector: chronological isolation, attribution, abstention, G1 and shadow checks passed');
