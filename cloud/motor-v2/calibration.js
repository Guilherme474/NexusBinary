'use strict';
const {backtest}=require('./backtest');const {normalizeCandles}=require('./engine');
function calibrate({candles,symbol,timeframe,market,assetClass,source='IQ_OPTION',trainRatio=.7,minSignals=12}){
 const cs=normalizeCandles(candles),cut=Math.max(120,Math.floor(cs.length*trainRatio)),train=cs.slice(0,cut),test=cs.slice(cut-60);
 const candidates=[];
 for(const minScore of [.55,.60,.65,.70,.75,.80])for(const minAgreement of [2,3]){
  const config={minScore,minAgreement};const r=backtest({candles:train,symbol,timeframe,market,assetClass,source,config});
  const decided=r.wins+r.losses;candidates.push({config,signals:r.signals,accuracy:decided?r.wins/decided:null,coverage:r.coverage});
 }
 const eligible=candidates.filter(x=>x.signals>=minSignals&&x.accuracy!==null).sort((a,b)=>(b.accuracy-a.accuracy)||(b.signals-a.signals));
 if(!eligible.length)return{status:'NO_ELIGIBLE_CONFIG',trainCandles:train.length,testCandles:cs.length-cut,candidates};
 const chosen=eligible[0],oos=backtest({candles:test,symbol,timeframe,market,assetClass,source,config:chosen.config});
 return{status:'OK',trainCandles:train.length,testCandles:cs.length-cut,chosen, oos:{signals:oos.signals,wins:oos.wins,losses:oos.losses,draws:oos.draws,accuracy:oos.accuracy,coverage:oos.coverage},candidates};
}
module.exports={calibrate};