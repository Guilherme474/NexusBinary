'use strict';

const STEP_MS=Object.freeze({M1:60000,M5:300000});

function iso(value){return Number.isFinite(value)?new Date(value).toISOString():null}

function summarizeCandles(candles,{timeframe,since=0,graceMs=15000}={}){
  const step=STEP_MS[timeframe];
  if(!step)throw new Error('UNSUPPORTED_TIMEFRAME');
  const rows=Array.isArray(candles)?candles:[],byTime=new Map();let invalid=0;
  for(const candle of rows){
    const t=Number(candle?.t);
    if(!Number.isFinite(t)){invalid++;continue}
    byTime.set(t,candle);
  }
  const ordered=[...byTime.values()].sort((a,b)=>Number(a.t)-Number(b.t));
  const prospective=ordered.filter(c=>Number(c.t)>=since);
  let timelySince=0,lateSince=0,missingReceivedAtSince=0,gaps=0,missingSteps=0;
  for(const candle of prospective){
    const receivedAt=Number(candle.receivedAt);
    if(!Number.isFinite(receivedAt)){missingReceivedAtSince++;continue}
    if(receivedAt<=Number(candle.t)+step+graceMs)timelySince++;
    else lateSince++;
  }
  for(let i=1;i<prospective.length;i++){
    const delta=Number(prospective[i].t)-Number(prospective[i-1].t);
    if(delta>step){gaps++;missingSteps+=Math.max(1,Math.ceil(delta/step)-1)}
  }
  return{timeframe,rows:rows.length,uniqueT:ordered.length,duplicateT:Math.max(0,rows.length-invalid-ordered.length),invalid,
    minT:iso(Number(ordered[0]?.t)),maxT:iso(Number(ordered.at(-1)?.t)),countSince:prospective.length,
    timelySince,lateSince,missingReceivedAtSince,gapsGtOneStepSince:gaps,missingStepsSince:missingSteps,graceMs};
}

module.exports={STEP_MS,summarizeCandles};
