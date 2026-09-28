'use strict';
const {analyze,normalizeCandles}=require('./engine');
function analyzeSpecialists({candles,symbol,timeframe,market,assetClass,source='IQ_OPTION',minConfidence=.55}){
 const cs=normalizeCandles(candles),stats={};
 for(let i=60;i<cs.length-1;i++){
  const out=analyze({symbol,timeframe,market,assetClass,source,available:true,candles:cs.slice(0,i+1)},{minScore:0,minAgreement:0});
  const entry=cs[i].c,exit=cs[i+1].c;if(exit===entry)continue;
  const actual=exit>entry?'CALL':'PUT',regime=out.regime?.name||'UNKNOWN';
  for(const v of out.votes||[]){if(!['CALL','PUT'].includes(v.direction)||v.confidence<minConfidence)continue;
   const key=[v.name,regime].join('|');const s=stats[key]||(stats[key]={specialist:v.name,regime,signals:0,wins:0,losses:0,confidenceSum:0});
   s.signals++;s.confidenceSum+=v.confidence;if(v.direction===actual)s.wins++;else s.losses++;
  }
 }
 return Object.values(stats).map(s=>({...s,accuracy:s.wins/(s.wins+s.losses),avgConfidence:s.confidenceSum/s.signals})).sort((a,b)=>b.signals-a.signals);
}
module.exports={analyzeSpecialists};