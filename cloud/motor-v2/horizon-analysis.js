'use strict';
const {analyze,normalizeCandles}=require('./engine');const {sequenceFeatures}=require('./sequence-features');
function direction(out,f){
 const q=out.features?.quantitative||{},p=out.features?.priceAction||{},s=out.features?.structure||{};
 if(!f)return null;
 const up=f.ret3>0&&f.emaSlope>0&&f.closePos>=.55,down=f.ret3<0&&f.emaSlope<0&&f.closePos<=.45;
 const expansion=f.rangeExpansion>=.9&&Math.abs(f.bodyNorm)>=.35;
 if(up&&expansion&&(q.direction==='CALL'||p.direction==='CALL'||s.direction==='CALL'))return'CALL';
 if(down&&expansion&&(q.direction==='PUT'||p.direction==='PUT'||s.direction==='PUT'))return'PUT';
 return null;
}
function evaluateHorizons({candles,symbol,timeframe,market,assetClass,source='IQ_OPTION',trainRatio=.7}){
 const cs=normalizeCandles(candles),cut=Math.max(120,Math.floor(cs.length*trainRatio)),rows=[];
 for(const horizon of [1,2,3]){let tw=0,tl=0,td=0,ow=0,ol=0,od=0,ts=0,os=0;
  for(let i=60;i<cs.length-horizon;i++){const hist=cs.slice(0,i+1),out=analyze({symbol,timeframe,market,assetClass,source,available:true,candles:hist},{minScore:0,minAgreement:0}),dir=direction(out,sequenceFeatures(hist));if(!dir)continue;
   const train=i<cut,entry=cs[i].c,exit=cs[i+horizon].c;if(train)ts++;else os++;if(exit===entry){train?td++:od++;continue}const win=(exit>entry&&dir==='CALL')||(exit<entry&&dir==='PUT');if(train){win?tw++:tl++}else{win?ow++:ol++}}
  rows.push({horizon,trainSignals:ts,trainAccuracy:tw+tl?tw/(tw+tl):null,oosSignals:os,oosWins:ow,oosLosses:ol,oosDraws:od,oosAccuracy:ow+ol?ow/(ow+ol):null});
 }return rows;
}
module.exports={evaluateHorizons};