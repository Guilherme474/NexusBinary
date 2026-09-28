'use strict';
const crypto=require('crypto');
const {analyze,normalizeCandles}=require('./engine');
const {sequenceFeatures}=require('./sequence-features');
const {wilson}=require('./validation');
const {m15Contexts,nearSwing}=require('./m15-swing');
const saoPauloHour=new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hour:'2-digit',hour12:false});

const TARGET=.85;
const STRATEGIES=['range_rejection','range_wick','range_wick_stable','range_support_reversal','m15_swing_reversal','range_support_m15','structure_pa','momentum_confirm'];
const CONFIGS={
  range_rejection:[{momentum:.35,pa:.70},{momentum:.45,pa:.75},{momentum:.55,pa:.80}],
  range_wick:[{momentum:.35,wick:.40},{momentum:.45,wick:.45},{momentum:.55,wick:.50}],
  range_wick_stable:[{momentum:.35,wick:.40,maxExpansion:1.15},{momentum:.45,wick:.45,maxExpansion:1.05},{momentum:.55,wick:.50,maxExpansion:.95}],
  range_support_reversal:[{wick:.40,rsi:45,touch:.15,maxBreak:.40,edge:.60},{wick:.45,rsi:40,touch:.10,maxBreak:.25,edge:.65},{wick:.50,rsi:35,touch:.05,maxBreak:.15,edge:.70}],
  m15_swing_reversal:[
    {wick:.35,rsi:50,touch:.40,maxBreak:.40,edge:.55,clusterWidth:.30,minTouches:1},
    {wick:.40,rsi:45,touch:.25,maxBreak:.25,edge:.60,clusterWidth:.25,minTouches:1},
    {wick:.35,rsi:50,touch:.40,maxBreak:.40,edge:.55,clusterWidth:.30,minTouches:2}
  ],
  range_support_m15:[
    {wick:.40,rsi:45,touch:.15,maxBreak:.40,edge:.60,m15Touch:.40,m15Break:.40,clusterWidth:.30,minTouches:1},
    {wick:.45,rsi:40,touch:.10,maxBreak:.25,edge:.65,m15Touch:.25,m15Break:.25,clusterWidth:.25,minTouches:1}
  ],
  structure_pa:[{structure:.60,pa:.60},{structure:.70,pa:.70}],
  momentum_confirm:[{ret:0,slope:0,body:.35,expansion:.9},{ret:.05,slope:.05,body:.40,expansion:1},{ret:.1,slope:.1,body:.50,expansion:1.1}]
};
function clean(candles){
  const seen=new Map();let invalid=0,duplicates=0;
  for(const c of normalizeCandles(candles)){
    if(!Number.isSafeInteger(c.t)||c.t<=0||c.h<Math.max(c.o,c.c)||c.l>Math.min(c.o,c.c)||c.h<c.l){invalid++;continue}
    if(seen.has(c.t))duplicates++;
    seen.set(c.t,c);
  }
  return{candles:[...seen.values()].sort((a,b)=>a.t-b.t),invalid,duplicates};
}
function buildRows(cs,meta){
  const step=meta.timeframe==='M5'?300000:60000,rows=[];
  const m15=m15Contexts(cs,step);
  for(let i=60;i<cs.length;i++){
    // No calculation uses a future candle. Stale/gapped feature windows are discarded.
    if(cs[i].t-cs[i-60].t!==60*step)continue;
    const prefix=cs.slice(i-60,i+1);
    const out=analyze({...meta,source:'IQ_OPTION',available:true,candles:prefix},{minScore:0,minAgreement:0});
    if(!out.features)continue;
    const seq=sequenceFeatures(prefix);
    if(!seq)continue;
    const prior=prefix.slice(-21,-1),support=Math.min(...prior.map(c=>c.l)),resistance=Math.max(...prior.map(c=>c.h));
    const ranges=prefix.slice(-15).map(c=>c.h-c.l);
    const atr=Math.max(1e-12,ranges.reduce((a,b)=>a+b,0)/ranges.length);
    const last=cs[i];
    rows.push({i,t:last.t,regime:out.regime?.name,quant:out.features.quantitative,pa:out.features.priceAction,structure:out.features.structure,seq,
      low:last.l,high:last.h,close:last.c,availableAt:last.t+step,m15:m15[i],
      supportDistance:(last.l-support)/atr,resistanceDistance:(resistance-last.h)/atr,
      priorMove:(cs[i-1].c-cs[i-4].c)/atr});
  }
  return rows;
}
function m15ReversalDirection(row,cfg){
  const {m15,pa:p,quant:q,seq:f}=row;
  if(!m15||m15.closedAt>row.availableAt)return null;
  const touch=cfg.m15Touch??cfg.touch,maxBreak=cfg.m15Break??cfg.maxBreak;
  const zone={touch,maxBreak,clusterWidth:cfg.clusterWidth,minTouches:cfg.minTouches};
  if(p.direction==='CALL'&&f.lowerWick>=cfg.wick&&f.closePos>=cfg.edge&&q.rsi<=cfg.rsi&&
    row.priorMove<0&&nearSwing(m15.supports,row.low,row.close,m15.atr,zone,true))return'CALL';
  if(p.direction==='PUT'&&f.upperWick>=cfg.wick&&f.closePos<=1-cfg.edge&&q.rsi>=100-cfg.rsi&&
    row.priorMove>0&&nearSwing(m15.resistances,row.high,row.close,m15.atr,zone,false))return'PUT';
  return null;
}
function direction(row,strategy,cfg){
  const {quant:q,pa:p,structure:s,seq:f}=row,dir=q.direction,samePA=p.direction===dir;
  if(!['CALL','PUT'].includes(dir))return null;
  if(strategy==='baseline')return row.regime==='RANGE'&&samePA?dir:null;
  if(strategy==='range_rejection')return row.regime==='RANGE'&&samePA&&p.strength>=cfg.pa&&q.momentum>=cfg.momentum?dir:null;
  if(strategy==='range_wick'){
    const wick=dir==='CALL'?f.lowerWick:f.upperWick;
    const edge=dir==='CALL'?f.closePos>=.55:f.closePos<=.45;
    return row.regime==='RANGE'&&samePA&&p.strength>=.70&&q.momentum>=cfg.momentum&&wick>=cfg.wick&&edge?dir:null;
  }
  if(strategy==='range_wick_stable'){
    const wick=dir==='CALL'?f.lowerWick:f.upperWick;
    const edge=dir==='CALL'?f.closePos>=.55:f.closePos<=.45;
    return row.regime==='RANGE'&&samePA&&p.strength>=.70&&q.momentum>=cfg.momentum&&
      wick>=cfg.wick&&edge&&f.rangeExpansion<=cfg.maxExpansion?dir:null;
  }
  if(strategy==='range_support_reversal'){
    if(!['RANGE','LOW_VOLATILITY'].includes(row.regime))return null;
    if(p.direction==='CALL'&&f.lowerWick>=cfg.wick&&f.closePos>=cfg.edge&&
      q.rsi<=cfg.rsi&&row.priorMove<0&&row.supportDistance<=cfg.touch&&
      row.supportDistance>=-cfg.maxBreak)return'CALL';
    if(p.direction==='PUT'&&f.upperWick>=cfg.wick&&f.closePos<=1-cfg.edge&&
      q.rsi>=100-cfg.rsi&&row.priorMove>0&&row.resistanceDistance<=cfg.touch&&
      row.resistanceDistance>=-cfg.maxBreak)return'PUT';
    return null;
  }
  if(strategy==='m15_swing_reversal')return m15ReversalDirection(row,cfg);
  if(strategy==='range_support_m15'){
    const local=direction(row,'range_support_reversal',cfg);
    return local&&m15ReversalDirection(row,cfg)===local?local:null;
  }
  if(strategy==='structure_pa')return s.direction===dir&&samePA&&s.strength>=cfg.structure&&p.strength>=cfg.pa?dir:null;
  if(strategy==='momentum_confirm'){
    const up=dir==='CALL',edge=up?f.closePos>=.55:f.closePos<=.45;
    return edge&&(up?f.ret3>=cfg.ret&&f.emaSlope>=cfg.slope:f.ret3<=-cfg.ret&&f.emaSlope<=-cfg.slope)&&
      f.rangeExpansion>=cfg.expansion&&Math.abs(f.bodyNorm)>=cfg.body&&
      (p.direction===dir||s.direction===dir)?dir:null;
  }
  return null;
}
function leg(direction,entry,exit){
  if(exit===entry)return'DRAW';
  return ((exit>entry&&direction==='CALL')||(exit<entry&&direction==='PUT'))?'WIN':'LOSS';
}
function evaluateWindow({cs,rows,start,end,horizon,strategy,config,step,profile=false}){
  const summary={signals:0,directWins:0,g1Wins:0,finalLosses:0,draws:0,skippedGap:0,skippedOverlap:0,skippedBoundary:0};
  if(profile)summary.trainProfile={byHour:{},byExpansion:{},byStreak:{}};
  const record=(outcome,row)=>{
    summary[outcome]++;
    if(!profile)return;
    const groups=summary.trainProfile,streak=Math.abs(row.seq.streak||0);
    const labels={
      byHour:saoPauloHour.format(new Date(row.t)),
      byExpansion:row.seq.rangeExpansion<.9?'below_0.9':row.seq.rangeExpansion<=1.2?'0.9_to_1.2':'above_1.2',
      byStreak:streak<=1?'0_to_1':streak<=3?'2_to_3':'4_plus'
    };
    for(const [key,label] of Object.entries(labels)){
      const bucket=groups[key][label]??={signals:0,directWins:0,g1Wins:0,finalLosses:0,draws:0};
      bucket.signals++;bucket[outcome]++;
    }
  };
  let nextAllowed=start;
  for(const row of rows){
    const i=row.i;
    if(i<start||i>=end)continue;
    const dir=direction(row,strategy,config);
    if(!dir)continue;
    // Two full legs must fit inside the same temporal window, even on a direct WIN.
    if(i+2*horizon>=end){summary.skippedBoundary++;continue}
    if(i<nextAllowed){summary.skippedOverlap++;continue}
    let gap=false;
    for(let k=i+1;k<=i+2*horizon;k++)if(cs[k].t-cs[k-1].t!==step){gap=true;break}
    if(gap){summary.skippedGap++;continue}
    nextAllowed=i+2*horizon;
    summary.signals++;
    const first=leg(dir,cs[i].c,cs[i+horizon].c);
    if(first==='WIN'){record('directWins',row);continue}
    if(first==='DRAW'){record('draws',row);continue}
    const second=leg(dir,cs[i+horizon].c,cs[i+2*horizon].c);
    if(second==='WIN')record('g1Wins',row);
    // A DRAW on G1 refunds only the second entry; the first entry was lost.
    else record('finalLosses',row);
  }
  summary.wins=summary.directWins+summary.g1Wins;
  summary.assertividade=summary.signals?summary.wins/summary.signals:null;
  summary.confidence95=wilson(summary.wins,summary.signals);
  if(profile)for(const groups of Object.values(summary.trainProfile))for(const bucket of Object.values(groups))
    bucket.assertividade=(bucket.directWins+bucket.g1Wins)/bucket.signals;
  summary.start=new Date(cs[start].t).toISOString();
  summary.end=new Date(cs[end-1].t).toISOString();
  return summary;
}
function aggregate(windows){
  const keys=['signals','directWins','g1Wins','finalLosses','draws','skippedGap','skippedOverlap','skippedBoundary'],out={};
  for(const k of keys)out[k]=windows.reduce((n,w)=>n+w[k],0);
  out.wins=out.directWins+out.g1Wins;
  out.assertividade=out.signals?out.wins/out.signals:null;
  out.confidence95=wilson(out.wins,out.signals);
  return out;
}
function research({candles,symbol,timeframe,market='OTC',assetClass='FOREX',source='IQ_OPTION'}){
  if(market!=='OTC'||source!=='IQ_OPTION'||!['M1','M5'].includes(timeframe))throw new Error('OTC_IQ_M1_M5_REQUIRED');
  const audit=clean(candles),cs=audit.candles,step=timeframe==='M5'?300000:60000;
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify(cs)).digest('hex');
  const metadata={symbol,timeframe,market,assetClass,source,totalCandles:cs.length,first:cs[0]?new Date(cs[0].t).toISOString():null,last:cs.at(-1)?new Date(cs.at(-1).t).toISOString():null,fingerprint,invalid:audit.invalid,duplicates:audit.duplicates};
  if(cs.length<1200)return {...metadata,status:'INSUFFICIENT_CANDLES',candidates:[]};
  const rows=buildRows(cs,metadata);
  const split={trainEnd:Math.floor(cs.length*.50),validationEnd:Math.floor(cs.length*.80)};
  const width=Math.floor((split.validationEnd-split.trainEnd)/3);
  const windows=[
    [split.trainEnd,split.trainEnd+width],
    [split.trainEnd+width,split.trainEnd+2*width],
    [split.trainEnd+2*width,split.validationEnd]
  ],horizons=[1,2,3],candidates=[];
  const test=(range,h,strategy,config,profile=false)=>evaluateWindow({cs,rows,start:range[0],end:range[1],horizon:h,strategy,config,step,profile});
  for(const horizon of horizons){
    const baselineWindows=windows.map(range=>test(range,horizon,'baseline',{}));
    const baseline=aggregate(baselineWindows);
    for(const strategy of STRATEGIES){
      const configs=CONFIGS[strategy];
      const ranked=configs.map(config=>({config,train:test([60,split.trainEnd],horizon,strategy,config)}))
        .filter(x=>x.train.signals>=100)
        .sort((a,b)=>b.train.confidence95.low-a.train.confidence95.low||b.train.signals-a.train.signals);
      if(!ranked.length){candidates.push({strategy,horizon,expiryMinutes:horizon*(timeframe==='M5'?5:1),status:'INSUFFICIENT_TRAIN',tested:configs.length});continue}
      const chosen=ranked[0];
      const validationWindows=windows.map(range=>test(range,horizon,strategy,chosen.config)),validation=aggregate(validationWindows);
      const validationPass=validation.signals>=500&&validation.assertividade>=TARGET&&validation.confidence95.low>=TARGET&&
        validationWindows.every(x=>x.signals>=75&&x.assertividade>=.80);
      const trainProfile=test([60,split.trainEnd],horizon,strategy,chosen.config,true).trainProfile;
      const result={strategy,horizon,expiryMinutes:horizon*(timeframe==='M5'?5:1),config:chosen.config,
        tested:configs.length,train:chosen.train,validation,validationWindows,baseline,baselineWindows,
        trainProfile,status:validationPass?'VALIDATION_PASSED':'RESEARCH_ONLY',holdout:'SEALED'};
      if(validationPass){
        // The final window is inspected only after the configuration passes predeclared validation gates.
        const final=test([split.validationEnd,cs.length],horizon,strategy,chosen.config);
        result.final=final;result.holdout='OPENED_ONCE';
        result.status=final.signals>=150&&final.assertividade>=TARGET&&final.confidence95.low>=TARGET?'QUALIFIED_FOR_INDEPENDENT_REPLICATION':'FAILED_FINAL';
      }
      candidates.push(result);
    }
  }
  return{...metadata,status:'OK',protocol:{train:'first 50%',validation:'next 30% in three chronological windows',holdout:'last 20% opened only after validation passes',minTrain:100,minValidation:500,minValidationWindow:75,minFinal:150,target:TARGET,overlap:'at most one cycle until G1 exit',draw:'direct draw counted as signal, never as WIN; G1 draw after first LOSS is final LOSS'},candidates};
}
module.exports={research,clean,leg,evaluateWindow,aggregate};
