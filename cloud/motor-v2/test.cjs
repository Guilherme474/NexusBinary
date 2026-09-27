'use strict';
const assert=require('assert');const {analyze}=require('./engine');const {backtest,walkForward}=require('./backtest');
function series(n,step){const a=[];let p=1;for(let i=0;i<n;i++){const o=p;p+=step+(Math.sin(i/7)*Math.abs(step)*0.1);a.push({t:i*60000,o,h:Math.max(o,p)+.0002,l:Math.min(o,p)-.0002,c:p})}return a}
const candles=series(180,.001),d=analyze({symbol:'EURUSD-OTC',candles});assert(['CALL','PUT','ABSTAIN'].includes(d.decision));assert(d.score>=0&&d.score<=1);const bt=backtest({candles,symbol:'EURUSD-OTC'});assert(bt.signals>=0);const wf=walkForward({candles,symbol:'EURUSD-OTC',folds:4});assert(wf.folds.length===3);console.log('motor-v2 ok');
