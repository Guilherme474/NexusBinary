'use strict';

function stats(x){
  if(!x)return null;
  return{signals:x.signals??0,directWins:x.directWins??0,g1Wins:x.g1Wins??0,
    finalLosses:x.finalLosses??0,draws:x.draws??0,assertividade:x.assertividade??null,
    confidenceLow:x.confidence95?.low??null,confidenceHigh:x.confidence95?.high??null};
}

function candidateKey(candidate){return candidate.strategy+'|'+candidate.expiryMinutes}

function candidateSummary(candidate){
  const baseline=candidate.patternBaseline||candidate.redGreenBaseline||candidate.repeatBaseline||candidate.baseline;
  return{strategy:candidate.strategy,expiryMinutes:candidate.expiryMinutes,config:candidate.config,status:candidate.status,
    train:stats(candidate.train),validation:stats(candidate.validation),
    validationWindows:(candidate.validationWindows||[]).map(stats),baseline:stats(baseline)};
}

function summarizeResearchRun(result,{target=.85,top=3}={}){
  const evaluated=(result.candidates||[]).filter(candidate=>Number.isFinite(candidate.validation?.assertividade));
  const ranked=[...evaluated].sort((a,b)=>(b.validation.confidence95?.low??-1)-(a.validation.confidence95?.low??-1)||
    b.validation.signals-a.validation.signals);
  const observed=evaluated.filter(candidate=>candidate.validation.assertividade>=target);
  const selected=new Map();
  for(const candidate of [...observed,...ranked.slice(0,top)])selected.set(candidateKey(candidate),candidate);
  const selectors=(result.candidates||[]).filter(candidate=>candidate.strategy==='scenario_selector').map(candidate=>({
    expiryMinutes:candidate.expiryMinutes,status:candidate.status,routes:Object.keys(candidate.model?.routes||{}),checks:candidate.checks
  }));
  return{symbol:result.symbol,timeframe:result.timeframe,candles:result.totalCandles,fingerprint:result.fingerprint,
    evaluatedCandidates:evaluated.length,observedTargetCount:observed.length,
    candidates:[...selected.values()].map(candidateSummary),selectors};
}

module.exports={stats,candidateSummary,summarizeResearchRun};
