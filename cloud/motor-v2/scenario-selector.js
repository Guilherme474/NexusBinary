'use strict';

// A small, predeclared routing policy. These thresholds are not fitted on OOS.
const VERSION='scenario-selector-v1';
const POLICY=Object.freeze({minFit:80,minSelection:80,minSelectionWindow:25,
  minSelectionRate:.85,minSelectionLow:.75,minSelectionWindowRate:.80,
  minValidation:500,minValidationWindow:75,minValidationRate:.85,
  minValidationLow:.85,minValidationWindowRate:.80,minAttribution:100,maxSelectionDrop:.08});
const ELIGIBLE=Object.freeze({
  TREND_UP:['momentum_confirm','structure_pa','repeat_streak'],
  TREND_DOWN:['momentum_confirm','structure_pa','repeat_streak'],
  RANGE:['range_rejection','range_support_reversal','swing_rejection'],
  TRANSITION:['swing_turn_confirm','swing_rejection']
});
function classifyScenario(row){
  const c=row.context30,f=row.seq;
  if(!c||!f||![c.efficiency,c.driftATR,f.rangeExpansion,f.emaSlope].every(Number.isFinite))return'UNKNOWN';
  if(row.regime==='HIGH_VOLATILITY'||f.rangeExpansion>=2)return'VOLATILITY_RISK';
  if(c.efficiency>=.25&&Math.abs(c.driftATR)>=1.5&&Math.sign(c.driftATR)===Math.sign(f.emaSlope))
    return c.driftATR>0?'TREND_UP':'TREND_DOWN';
  return c.efficiency<=.15?'RANGE':'TRANSITION';
}
function specialistDirection(row,specialist,signalFor){
  if(!specialist)return null;
  const c=specialist.config;
  if(Number.isFinite(c.minAgreement)&&row.agreement<c.minAgreement)return null;
  if(Number.isFinite(c.scoreFloor)&&row.score<c.scoreFloor)return null;
  return signalFor(row,specialist.strategy,c);
}
function routeScenario(row,model,signalFor){
  const scenario=classifyScenario(row);
  const abstain=reason=>({direction:null,strategy:null,scenario,reason});
  if(!ELIGIBLE[scenario])return abstain(scenario==='VOLATILITY_RISK'?'VOLATILITY_RISK':'UNKNOWN_SCENARIO');
  if(!model||model.version!==VERSION)return abstain('MODEL_UNAVAILABLE');
  const chosen=model.routes[scenario];
  if(!chosen)return abstain('INSUFFICIENT_SCENARIO_EVIDENCE');
  const direction=specialistDirection(row,chosen,signalFor);
  if(!direction)return abstain('CHOSEN_STRATEGY_NOT_TRIGGERED');
  // No fallback to the second best strategy when the selected one is silent.
  return{direction,strategy:chosen.strategy,scenario,reason:'TRAIN_SUPPORTED_SPECIALIST',
    selectionSignals:chosen.selection.signals,selectionRate:chosen.selection.assertividade,
    selectionConfidence95:chosen.selection.confidence95};
}
function voteSpecialists(row,specialists,signalFor){
  let call=0,put=0;
  for(const s of specialists){const d=specialistDirection(row,s,signalFor);if(d==='CALL')call++;else if(d==='PUT')put++}
  return{direction:call===put?null:call>put?'CALL':'PUT',strategy:'pool_vote',scenario:classifyScenario(row),
    reason:call===put?'NO_VOTE_MAJORITY':'VOTE_MAJORITY'};
}
const rank=(a,b)=>b.stats.confidence95.low-a.stats.confidence95.low||b.stats.signals-a.stats.signals||a.strategy.localeCompare(b.strategy);
function trainScenarioSelector({trainEnd,horizon,timeframe,symbol,configs,signalFor,evaluate,aggregate,trainingFingerprint,trainingEnd}){
  const fitEnd=Math.floor(trainEnd*.60),middle=fitEnd+Math.floor((trainEnd-fitEnd)/2);
  const selectionRanges=[[fitEnd,middle],[middle,trainEnd]];
  const specialists=[],fitAudit=[];
  const pool=[...new Set(Object.values(ELIGIBLE).flat())];
  // Fit one configuration per specialist before examining the routing slice.
  for(const strategy of pool){
    const attempts=configs[strategy].map(base=>{
      const specialist={strategy,config:{...base,minAgreement:2}};
      return{...specialist,stats:evaluate([60,fitEnd],row=>({direction:specialistDirection(row,specialist,signalFor),strategy,scenario:classifyScenario(row)}))};
    });
    const ranked=attempts.filter(x=>x.stats.signals>=POLICY.minFit).sort(rank);
    fitAudit.push({strategy,tested:attempts.length,chosen:ranked[0]||null});
    if(ranked.length)specialists.push(ranked[0]);
  }
  const fixed=[...specialists].sort(rank)[0]||null;
  const routes={},routeAudit=[];
  for(const [scenario,allowed] of Object.entries(ELIGIBLE)){
    const evaluated=specialists.filter(s=>allowed.includes(s.strategy)).map(s=>{
      const windows=selectionRanges.map(range=>evaluate(range,row=>({
        direction:classifyScenario(row)===scenario?specialistDirection(row,s,signalFor):null,
        strategy:s.strategy,scenario
      })));
      const stats=aggregate(windows);
      const supported=stats.signals>=POLICY.minSelection&&stats.assertividade>=POLICY.minSelectionRate&&
        stats.confidence95.low>=POLICY.minSelectionLow&&windows.every(w=>w.signals>=POLICY.minSelectionWindow&&w.assertividade>=POLICY.minSelectionWindowRate);
      return{strategy:s.strategy,config:s.config,stats,windows,supported};
    });
    const chosen=evaluated.filter(x=>x.supported).sort(rank)[0];
    if(chosen)routes[scenario]={strategy:chosen.strategy,config:chosen.config,selection:chosen.stats,selectionWindows:chosen.windows};
    routeAudit.push({scenario,chosen:chosen?.strategy||null,reason:chosen?'SUPPORTED':'INSUFFICIENT_OR_UNSTABLE_TRAIN_EVIDENCE',candidates:evaluated});
  }
  return{version:VERSION,symbol,timeframe,horizon,expiryMinutes:horizon*(timeframe==='M5'?5:1),maxGale:1,
    policy:{...POLICY},trainingFingerprint,trainingEnd,fitEnd,selectionRanges,
    routes,specialists: specialists.map(({strategy,config})=>({strategy,config})),
    fixedBaseline:fixed?{strategy:fixed.strategy,config:fixed.config}:null,
    testedConfigs:fitAudit.reduce((n,x)=>n+x.tested,0),fitAudit,routeAudit,
    status:'SHADOW_RESEARCH_ONLY',execution:'NEXT_OPEN_MODEL_ONLY',holdout:'SEALED'};
}
function validationChecks({model,validation,windows,selection,baseline,voteBaseline}){
  const cells=Object.values(validation.attribution||{});
  return{
    supportedRoutes:Object.keys(model.routes).length>0,
    sample:validation.signals>=POLICY.minValidation,
    accuracy:validation.assertividade!==null&&validation.assertividade>=POLICY.minValidationRate,
    confidence:validation.confidence95.low!==null&&validation.confidence95.low>=POLICY.minValidationLow,
    temporalStability:windows.length===3&&windows.every(w=>w.signals>=POLICY.minValidationWindow&&w.assertividade>=POLICY.minValidationWindowRate),
    scenarioSample:cells.length===Object.keys(model.routes).length&&cells.length>0&&cells.every(c=>c.signals>=POLICY.minAttribution&&c.assertividade>=POLICY.minValidationRate),
    selectionDrop:selection.assertividade!==null&&validation.assertividade!==null&&selection.assertividade-validation.assertividade<=POLICY.maxSelectionDrop,
    baselineComparison:validation.assertividade!==null&&[baseline,voteBaseline].every(b=>b.assertividade===null||validation.assertividade>=b.assertividade)
  };
}
module.exports={VERSION,POLICY,ELIGIBLE,classifyScenario,specialistDirection,routeScenario,voteSpecialists,trainScenarioSelector,validationChecks};
