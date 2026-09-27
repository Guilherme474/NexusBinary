'use strict';
const {normalizeCandles,regime}=require('./engine');const {backtest}=require('./backtest');
function hourUTC(t){return new Date(Number(t)).getUTCHours()}
function metrics(trades){const w=trades.filter(x=>x.result==='WIN').length,l=trades.filter(x=>x.result==='LOSS').length,d=trades.filter(x=>x.result==='DRAW').length,n=w+l;return{signals:trades.length,wins:w,losses:l,draws:d,accuracy:n?w/n:null}}
function segmentedValidation({candles,symbol,timeframe='M1',config={}}){const cs=normalizeCandles(candles),bt=backtest({candles:cs,symbol,timeframe,config}),byHour={},byRegime={};for(const t of bt.trades){const h=String(hourUTC(t.t)).padStart(2,'0')+':00 UTC';(byHour[h]??=[]).push(t);const idx=cs.findIndex(c=>c.t===t.t),r=regime(cs.slice(0,idx+1)).name;(byRegime[r]??=[]).push(t)}return{symbol,timeframe,overall:metrics(bt.trades),byHour:Object.fromEntries(Object.entries(byHour).map(([k,v])=>[k,metrics(v)])),byRegime:Object.fromEntries(Object.entries(byRegime).map(([k,v])=>[k,metrics(v)]))}}
module.exports={segmentedValidation};
