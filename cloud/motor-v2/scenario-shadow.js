'use strict';
const {buildRows,direction}=require('./research');
const {VERSION,routeScenario}=require('./scenario-selector');

// Observes frozen choices only. No fills or outcomes are fabricated at the old
// candle close, and this stream is never fed back into model selection.
function selectLiveScenario({event,history,model,now=Date.now()}){
  const step=event.timeframe==='M5'?300000:60000,t=Number(event.candle?.t);
  const base={mode:'SHADOW_RESEARCH_ONLY',execution:'NOT_EXECUTED',performanceEvaluated:false,
    symbol:event.symbol,timeframe:event.timeframe,market:event.market,observedAt:now,
    signalCandleClose:t+step,modelId:model?.id||null,expiryMinutes:model?.expiryMinutes||null,maxGale:1};
  const no=reason=>({...base,direction:null,strategy:null,scenario:null,reason});
  if(event.market!=='OTC'||!['M1','M5'].includes(event.timeframe))return no('OUTSIDE_EXPERIMENT_SCOPE');
  if(!model||model.version!==VERSION||model.symbol!==event.symbol||model.timeframe!==event.timeframe)return no('MODEL_MISMATCH');
  if(!Number.isFinite(t)||t+step>now||event.candle?.closed!==true)return no('CANDLE_NOT_CLOSED');
  if(event.candle.recovered===true||now-(t+step)>15000)return no('DELAYED_CANDLE_NO_ENTRY');
  if(!Number.isFinite(Date.parse(model.trainingEnd)))return no('MODEL_TRAINING_TIME_MISSING');
  if(Date.parse(model.trainingEnd)>t+step)return no('MODEL_TRAINED_IN_FUTURE');
  const prefix=history.filter(c=>Number(c.t)<=t).slice(-61);
  if(prefix.length!==61||prefix.at(-1).t!==t||prefix.some((c,i)=>i&&c.t-prefix[i-1].t!==step))return no('INSUFFICIENT_CONTIGUOUS_HISTORY');
  const row=buildRows(prefix,{symbol:event.symbol,timeframe:event.timeframe,market:event.market,assetClass:event.assetClass}).at(-1);
  return row?{...base,...routeScenario(row,model,direction)}:no('INSUFFICIENT_FEATURES');
}
module.exports={selectLiveScenario};
