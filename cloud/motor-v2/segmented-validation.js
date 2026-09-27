'use strict';
const {backtest}=require('./backtest');
function hourSaoPaulo(t){const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hour:'2-digit',hour12:false}).formatToParts(new Date(Number(t)));return Number(parts.find(x=>x.type==='hour')?.value||0)%24}
function metrics(trades){const w=trades.filter(x=>x.result==='WIN').length,l=trades.filter(x=>x.result==='LOSS').length,d=trades.filter(x=>x.result==='DRAW').length,n=w+l;return{signals:trades.length,wins:w,losses:l,draws:d,accuracy:n?w/n:null}}
function segmentedValidation(args){const bt=backtest(args),byHour={},byRegime={};for(const t of bt.trades){const h=String(hourSaoPaulo(t.t)).padStart(2,'0')+':00 BRT';(byHour[h]??=[]).push(t);(byRegime[t.regime||'UNKNOWN']??=[]).push(t)}return{symbol:args.symbol,timeframe:args.timeframe||'M1',market:args.market||'OTC',assetClass:args.assetClass||'UNKNOWN',overall:metrics(bt.trades),byHour:Object.fromEntries(Object.entries(byHour).map(([k,v])=>[k,metrics(v)])),byRegime:Object.fromEntries(Object.entries(byRegime).map(([k,v])=>[k,metrics(v)]))}}
module.exports={segmentedValidation};
