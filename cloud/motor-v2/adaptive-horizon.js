'use strict';
const {analyze,normalizeCandles}=require('./engine');const {sequenceFeatures}=require('./sequence-features');
function signal(out,f){const q=out.features?.quantitative||{},p=out.features?.priceAction||{},s=out.features?.structure||{};if(!f)return null;const up=f.ret3>0&&f.emaSlope>0&&f.closePos>=.55,down=f.ret3<0&&f.emaSlope<0&&f.closePos<=.45,exp=f.rangeExpansion>=.9&&Math.abs(f.bodyNorm)>=.35;if(up&&exp&&(q.direction==='CALL'||p.direction==='CALL'||s.direction==='CALL'))return'CALL';if(down&&exp&&(q.direction==='PUT'||p.direction==='PUT'||s.direction==='PUT'))return'PUT';return null}
function evaluateAdaptive({candles,symbol,timeframe,market,assetClass,source='IQ_OPTION',trainRatio=.7,minBucketSignals=20}){
 const cs=normalizeCandles(candles),cut=Math.max(120,Math.floor(cs.length*trainRatio)),train={},oos={};
 for(let i=60;i<cs.length-3;i++){const hist=cs.slice(0,i+1),out=analyze({symbol,timeframe,market,assetClass,source,available:true,candles:hist},{minScore:0,minAgreement:0}),dir=signal(out,sequenceFeatures(hist));if(!dir)continue;const regime=out.regime?.name||'UNKNOWN';
  if(i<cut){const b=train[regime]||(train[regime]={});for(const h of [1,2,3]){const x=b[h]||(b[h]={w:0,l:0,n:0});const exit=cs[i+h].c;if(exit===cs[i].c)continue;x.n++;((exit>cs[i].c&&dir==='CALL')||(exit<cs[i].c&&dir==='PUT'))?x.w++:x.l++}}
 }
 const chosen={};for(const [r,b] of Object.entries(train)){const eligible=Object.entries(b).filter(([,x])=>x.n>=minBucketSignals).sort((a,b)=>(b[1].w/b[1].n)-(a[1].w/a[1].n));if(eligible.length)chosen[r]=Number(eligible[0][0])}
 let w=0,l=0,d=0,n=0;for(let i=cut;i<cs.length-3;i++){const hist=cs.slice(0,i+1),out=analyze({symbol,timeframe,market,assetClass,source,available:true,candles:hist},{minScore:0,minAgreement:0}),dir=signal(out,sequenceFeatures(hist)),h=chosen[out.regime?.name||'UNKNOWN'];if(!dir||!h)continue;n++;const entry=cs[i].c,exit=cs[i+h].c;if(exit===entry){d++;continue}((exit>entry&&dir==='CALL')||(exit<entry&&dir==='PUT'))?w++:l++}
 return{chosen,oosSignals:n,oosWins:w,oosLosses:l,oosDraws:d,oosAccuracy:w+l?w/(w+l):null};
}
module.exports={evaluateAdaptive};