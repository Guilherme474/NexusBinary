'use strict';
const {analyze}=require('./engine');
class PaperTrader{
 constructor({minScore=0.80}={}){this.minScore=minScore;this.pending=new Map();this.results=[]}
 key(e){return [e.symbol,e.timeframe,e.market].join('|')}
 onClosedCandle(e,history){const k=this.key(e),prev=this.pending.get(k);if(prev){const exit=Number(e.candle.c??e.candle.close);let result='DRAW';if(exit>prev.entry)result=prev.direction==='CALL'?'WIN':'LOSS';else if(exit<prev.entry)result=prev.direction==='PUT'?'WIN':'LOSS';this.results.push({...prev,exit,result,closedAt:Number(e.candle.t??e.candle.time??e.candle.timestamp)});this.pending.delete(k)}
 const out=analyze({source:'IQ_OPTION',available:true,symbol:e.symbol,timeframe:e.timeframe,market:e.market,assetClass:e.assetClass,candles:history},{minScore:this.minScore});if(out.decision!=='ABSTAIN'){const entry=Number(e.candle.c??e.candle.close);this.pending.set(k,{symbol:e.symbol,timeframe:e.timeframe,market:e.market,assetClass:e.assetClass,direction:out.direction,score:out.score,entry,openedAt:Number(e.candle.t??e.candle.time??e.candle.timestamp)})}return out}
 summary(){const w=this.results.filter(x=>x.result==='WIN').length,l=this.results.filter(x=>x.result==='LOSS').length,d=this.results.filter(x=>x.result==='DRAW').length;return{signals:this.results.length,wins:w,losses:l,draws:d,accuracy:w+l?w/(w+l):null,pending:this.pending.size}}
}
module.exports={PaperTrader};
