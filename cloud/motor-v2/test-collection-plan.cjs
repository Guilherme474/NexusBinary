'use strict';
const assert=require('node:assert/strict');
const {timeframesFor,collectionPlan}=require('./collection-plan');
const {summarizeCandles}=require('./dataset-quality');

const assets=[
  {symbol:'BOTH-OTC',timeframes:['M1','M5']},
  {symbol:'M1-OTC',timeframes:['M1']},
  {symbol:'NONE-OTC',timeframes:[]}
];
assert.deepEqual(timeframesFor(assets[0]),['M1','M5']);
assert.deepEqual(collectionPlan(assets).map(x=>x.asset.symbol+'|'+x.timeframe),['BOTH-OTC|M1','BOTH-OTC|M5','M1-OTC|M1']);

const start=1700000000000;
const quality=summarizeCandles([
  {t:start,receivedAt:start+61000},
  {t:start,receivedAt:start+62000},
  {t:start+60000,receivedAt:start+60000+76000},
  {t:start+180000,receivedAt:start+180000+70000},
  {receivedAt:start}
],{timeframe:'M1',since:start});
assert.deepEqual({rows:quality.rows,uniqueT:quality.uniqueT,duplicateT:quality.duplicateT,invalid:quality.invalid,
  countSince:quality.countSince,timelySince:quality.timelySince,lateSince:quality.lateSince,
  gaps:quality.gapsGtOneStepSince,missing:quality.missingStepsSince},
  {rows:5,uniqueT:3,duplicateT:1,invalid:1,countSince:3,timelySince:2,lateSince:1,gaps:1,missing:1});
console.log('collection plan and prospective data quality checks passed');
