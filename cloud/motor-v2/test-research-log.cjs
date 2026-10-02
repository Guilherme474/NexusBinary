'use strict';
const assert=require('node:assert/strict');
const {summarizeResearchRun}=require('./research-log');
const metric=(signals,wins)=>({signals,directWins:wins-1,g1Wins:1,finalLosses:signals-wins,draws:0,
  assertividade:wins/signals,confidence95:{low:wins/signals-.1,high:wins/signals+.05}});
const result=summarizeResearchRun({symbol:'TEST-OTC',timeframe:'M5',totalCandles:2000,fingerprint:'abc',candidates:[
  {strategy:'range_rejection',expiryMinutes:5,config:{x:1},status:'RESEARCH_ONLY',train:metric(100,90),validation:metric(80,68),validationWindows:[metric(20,17),metric(30,25),metric(30,26)],baseline:metric(80,50)},
  {strategy:'structure_pa',expiryMinutes:10,config:{x:2},status:'RESEARCH_ONLY',train:metric(100,90),validation:metric(100,80),validationWindows:[],baseline:metric(100,60)},
  {strategy:'scenario_selector',expiryMinutes:5,status:'ABSTAIN',model:{routes:{}},checks:{sample:false}}
]},{top:1});
assert.equal(result.candidates.length,1);
assert.equal(result.candidates[0].strategy,'range_rejection');
assert.deepEqual(result.candidates[0].validationWindows.map(x=>x.signals),[20,30,30]);
assert.equal(result.candidates[0].baseline.finalLosses,30);
assert.deepEqual(result.selectors[0].routes,[]);
console.log('compact research evidence logging passed');
