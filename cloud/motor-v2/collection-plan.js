'use strict';

const SUPPORTED_TIMEFRAMES=Object.freeze(['M1','M5']);

function timeframesFor(asset,requested=SUPPORTED_TIMEFRAMES){
  const available=new Set(Array.isArray(asset?.timeframes)?asset.timeframes:[]);
  return requested.filter(timeframe=>available.has(timeframe));
}

function collectionPlan(assets,requested=SUPPORTED_TIMEFRAMES){
  return assets.flatMap(asset=>timeframesFor(asset,requested).map(timeframe=>({asset,timeframe})));
}

module.exports={SUPPORTED_TIMEFRAMES,timeframesFor,collectionPlan};
