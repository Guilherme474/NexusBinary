'use strict';
const fs=require('fs');const path=require('path');const {analyze}=require('./engine');
class PaperTrader{
 constructor({minScore=0.80,resultFile=path.join(__dirname,'data','paper-results.jsonl')}={}){this.minScore=minScore;this.resultFile=resultFile;this.pending=new Map();this.results=[];this.load()}
 load(){if(!fs.existsSync(this.resultFile))return;for(const line of fs.readFileSync(this.resultFile,'utf8').split(/\r?\n/)){if(!line.trim())continue;try{this.results.push(JSON.parse(line))}catch(_){}}}
 save(r){fs.mkdirSync(path.dirname(this.resultFile),{recursive:true});fs.appendFileSync(this.resultFile,JSON.stringify(r)+'\n')}
 key(e){return [e.symbol,e.timeframe,e.market].join('|')}
 onClosedCandle(e,history,{allowEntry=true}={}){const k=this.key(e),prev=this.pending.get(k);if(prev){const exit=Number(e.candle.c??e.candle.close);let result='DRAW';if(exit>prev.entry)result=prev.direction==='CALL'?'WIN':'LOSS';else if(exit<prev.entry)result=prev.direction==='PUT'?'WIN':'LOSS';const r={...prev,exit,result,closedAt:Number(e.candle.t??e.candle.time??e.candle.timestamp)};this.results.push(r);this.save(r);this.pending.delete(k)}
 if(!allowEntry)return{decision:'ABSTAIN',direction:null,score:0,reason:'RECOVERED_CANDLE_NO_ENTRY',recovered:true};
 const out=analyze({source:'IQ_OPTION',available:true,symbol:e.symbol,timeframe:e.timeframe,market:e.market,assetClass:e.assetClass,candles:history},{minScore:this.minScore});if(out.decision!=='ABSTAIN'){const entry=Number(e.candle.c??e.candle.close);this.pending.set(k,{symbol:e.symbol,timeframe:e.timeframe,market:e.market,assetClass:e.assetClass,direction:out.direction,score:out.score,entry,openedAt:Number(e.candle.t??e.candle.time??e.candle.timestamp)})}return out}
 summary(){const w=this.results.filter(x=>x.result==='WIN').length,l=this.results.filter(x=>x.result==='LOSS').length,d=this.results.filter(x=>x.result==='DRAW').length;return{signals:this.results.length,wins:w,losses:l,draws:d,accuracy:w+l?w/(w+l):null,pending:this.pending.size}}
 list(){return this.results.slice().sort((a,b)=>b.closedAt-a.closedAt)}
}
module.exports={PaperTrader};
