'use strict';
const fs=require('fs');const path=require('path');const {backtest}=require('./backtest');
class HistoricalValidator{
 constructor({transport,resultFile=path.join(__dirname,'data','backtest-results.jsonl')}={}){this.transport=transport;this.resultFile=resultFile;this.runs=[];this.load()}
 load(){if(!fs.existsSync(this.resultFile))return;for(const line of fs.readFileSync(this.resultFile,'utf8').split(/\r?\n/)){if(!line.trim())continue;try{this.runs.push(JSON.parse(line))}catch(_){}}}
 save(x){fs.mkdirSync(path.dirname(this.resultFile),{recursive:true});fs.appendFileSync(this.resultFile,JSON.stringify(x)+'\n')}
 async runAsset(a,timeframe,{count=1000}={}){const candles=await this.transport.history({symbol:a.symbol,timeframe,count});if(candles.length<120)throw new Error('INSUFFICIENT_HISTORY_'+candles.length);const r=backtest({candles,symbol:a.symbol,timeframe,market:a.market,assetClass:a.assetClass,source:'IQ_OPTION',horizon:1});const run={type:'BACKTEST',createdAt:Date.now(),symbol:a.symbol,timeframe,market:a.market,assetClass:a.assetClass,requestedCandles:count,totalCandles:r.totalCandles,valid:r.totalCandles>=120,signals:r.signals,wins:r.wins,losses:r.losses,draws:r.draws,abstains:r.abstains,accuracy:r.accuracy,coverage:r.coverage,trades:r.trades};this.runs.push(run);this.save(run);return run}
 latest(){const m=new Map();for(const r of this.runs)m.set([r.symbol,r.timeframe,r.market].join('|'),r);return [...m.values()].sort((a,b)=>b.createdAt-a.createdAt)}
 summary(){const runs=this.latest(),wins=runs.reduce((n,x)=>n+x.wins,0),losses=runs.reduce((n,x)=>n+x.losses,0),draws=runs.reduce((n,x)=>n+x.draws,0),signals=runs.reduce((n,x)=>n+x.signals,0);return{runs:runs.length,signals,wins,losses,draws,accuracy:wins+losses?wins/(wins+losses):null}}
}
module.exports={HistoricalValidator};