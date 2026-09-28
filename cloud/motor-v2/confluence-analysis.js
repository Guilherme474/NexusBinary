'use strict';
const {analyze,normalizeCandles}=require('./engine');const {simulateG1}=require('./gale-analysis');
function candidate(out,rule){
 const f=out.features||{},q=f.quantitative||{},s=f.structure||{},p=f.priceAction||{},r=out.regime||{};
 const dir=q.direction;if(!['CALL','PUT'].includes(dir))return null;
 const sameStructure=s.direction===dir,samePA=p.direction===dir;
 const momentum=Number(q.momentum||0),trend=Number(q.trend||0),pa=Number(p.strength||0),ss=Number(s.strength||0);
 if(rule==='trend_pa'&&r.name.startsWith('TREND')&&samePA&&trend>=.6&&momentum>=.45)return dir;
 if(rule==='structure_pa'&&sameStructure&&samePA&&ss>=.6&&pa>=.6)return dir;
 if(rule==='lowvol_reversal'&&r.name==='LOW_VOLATILITY'&&p.direction&&p.direction!=='NONE'&&pa>=.7&&((q.rsi<=38&&p.direction==='CALL')||(q.rsi>=62&&p.direction==='PUT')))return p.direction;
 if(rule==='range_rejection'&&r.name==='RANGE'&&samePA&&pa>=.7&&momentum>=.35)return dir;
 return null;
}
function evaluate({candles,symbol,timeframe,market,assetClass,source='IQ_OPTION',trainRatio=.7,minTrainSignals=12}){
 const cs=normalizeCandles(candles),cut=Math.max(120,Math.floor(cs.length*trainRatio)),rules=['trend_pa','structure_pa','lowvol_reversal','range_rejection'],rows=[];
 for(const rule of rules){let tw=0,tl=0,td=0,ow=0,ol=0,od=0,ts=0,os=0;const oosTrades=[];
  for(let i=60;i<cs.length-1;i++){const out=analyze({symbol,timeframe,market,assetClass,source,available:true,candles:cs.slice(0,i+1)},{minScore:0,minAgreement:0});const dir=candidate(out,rule);if(!dir)continue;const entry=cs[i].c,exit=cs[i+1].c,isTrain=i<cut;if(isTrain)ts++;else{oosTrades.push({t:cs[i].t,direction:dir});os++;}if(exit===entry){isTrain?td++:od++;continue}const win=(exit>entry&&dir==='CALL')||(exit<entry&&dir==='PUT');if(isTrain){win?tw++:tl++}else{win?ow++:ol++}}
  const horizons=(String(timeframe).toUpperCase()==='M1'?[1,2,3]:[1]);const g1ByHorizon=Object.fromEntries(horizons.map(h=>[h,simulateG1({candles:cs,trades:oosTrades,horizon:h})]));const g1=g1ByHorizon[1];rows.push({rule,trainSignals:ts,trainWins:tw,trainLosses:tl,trainDraws:td,trainAccuracy:tw+tl?tw/(tw+tl):null,oosSignals:os,oosWins:ow,oosLosses:ol,oosDraws:od,oosAccuracy:ow+ol?ow/(ow+ol):null,g1,g1ByHorizon,eligible:ts>=minTrainSignals});
 }
 return rows;
}
module.exports={evaluate};