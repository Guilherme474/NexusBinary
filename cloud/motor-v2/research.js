'use strict';
const crypto=require('crypto');
const {analyze,normalizeCandles}=require('./engine');
const {sequenceFeatures}=require('./sequence-features');
const {wilson}=require('./validation');
const {VERSION:SELECTOR_VERSION,classifyScenario,specialistDirection,routeScenario,voteSpecialists,
  trainScenarioSelector,validationChecks}=require('./scenario-selector');
const saoPauloHour=new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hour:'2-digit',hour12:false});

const TARGET=.85;
const STRATEGIES=['ma_cross_ema5_sma20_trend','ma_cross_ema5_sma20','range_rejection','range_wick','range_wick_stable','range_support_reversal','swing_rejection','swing_turn_confirm','structure_pa','momentum_confirm','green_red_micro_down_30','red_green_buy','red_green_uptrend_30','repeat_streak'];
const CONFIGS={
  ma_cross_ema5_sma20_trend:[{lookback:30,minMajority:.53}],
  ma_cross_ema5_sma20:[{}],
  red_green_buy:[{}],
  red_green_uptrend_30:[{lookback:30}],
  // Enter after a closed streak of the same color; the automatic choice uses training only.
  repeat_streak:[{minStreak:2},{minStreak:3},{minStreak:4}],
  // User-defined rule is frozen at 30 closed candles; no threshold search.
  green_red_micro_down_30:[{lookback:30}],
  range_rejection:[{momentum:.35,pa:.70},{momentum:.45,pa:.75},{momentum:.55,pa:.80}],
  range_wick:[{momentum:.35,wick:.40},{momentum:.45,wick:.45},{momentum:.55,wick:.50}],
  range_wick_stable:[{momentum:.35,wick:.40,maxExpansion:1.15},{momentum:.45,wick:.45,maxExpansion:1.05},{momentum:.55,wick:.50,maxExpansion:.95}],
  range_support_reversal:[{wick:.40,rsi:45,touch:.15,maxBreak:.40,edge:.60},{wick:.45,rsi:40,touch:.10,maxBreak:.25,edge:.65},{wick:.50,rsi:35,touch:.05,maxBreak:.15,edge:.70}],
  swing_rejection:[
    {wick:.30,rsi:50,near:.25,maxBreak:.55,edge:.55,move:.20},
    {wick:.40,rsi:55,near:.15,maxBreak:.40,edge:.65,move:.40},
    {wick:.50,rsi:60,near:.05,maxBreak:.30,edge:.70,move:.60}
  ],
  swing_turn_confirm:[
    {near:.25,maxBreak:.30,edge:.55,move:.25,confirm:.15},
    {near:.15,maxBreak:.20,edge:.60,move:.45,confirm:.25}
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
    const pivot=cs[i-1],older=cs.slice(i-10,i-1);
    const last30=cs.slice(i-29,i+1);
    const consecutive30=last30.every((c,k)=>k===0||c.t-last30[k-1].t===step);
    const net30=last.c-last30[0].c;
    const path30=last30.slice(1).reduce((n,c,k)=>n+Math.abs(c.c-last30[k].c),0);
    const candlePattern30=consecutive30?{
      previousGreen:pivot.c>pivot.o,currentRed:last.c<last.o,
      previousRed:pivot.c<pivot.o,currentGreen:last.c>last.o,
      green:last30.filter(c=>c.c>c.o).length,red:last30.filter(c=>c.c<c.o).length
    }:null;
    const closes=prefix.map(c=>c.c);
    const sma20=closes.slice(-20).reduce((a,b)=>a+b,0)/20;
    const prevSma20=closes.slice(-21,-1).reduce((a,b)=>a+b,0)/20;
    const ema=(values,period)=>{const k=2/(period+1);let x=values[0];for(let n=1;n<values.length;n++)x=values[n]*k+x*(1-k);return x};
    const ema5=ema(closes,5),prevEma5=ema(closes.slice(0,-1),5);
    const color=Math.sign(last.c-last.o);
    let repeatLength=0;
    if(color)for(let k=i;k>=i-29;k--){
      if(Math.sign(cs[k].c-cs[k].o)!==color||k<i&&cs[k+1].t-cs[k].t!==step)break;
      repeatLength++;
    }
    rows.push({i,t:last.t,score:Number(out.score||0),agreement:Number(out.agreement||0),regime:out.regime?.name,quant:out.features.quantitative,pa:out.features.priceAction,structure:out.features.structure,seq,
      candlePattern30,context30:consecutive30?{efficiency:path30?Math.abs(net30)/path30:0,driftATR:net30/atr}:null,
      maCross:{sma20,prevSma20,ema5,prevEma5},
      repeat:{direction:color>0?'CALL':color<0?'PUT':null,length:repeatLength},
      swingTurn:{topNear:(pivot.h-Math.max(...older.map(c=>c.h)))/atr,
        bottomNear:(Math.min(...older.map(c=>c.l))-pivot.l)/atr,
        topConfirm:(pivot.c-last.c)/atr,bottomConfirm:(last.c-pivot.c)/atr,
        topBreak:(last.h-pivot.h)/atr,bottomBreak:(pivot.l-last.l)/atr},
      supportDistance:(last.l-support)/atr,resistanceDistance:(resistance-last.h)/atr,
      priorMove:(cs[i-1].c-cs[i-4].c)/atr});
  }
  return rows;
}
function colorContext(row){
  const p=row.candlePattern30;
  if(!p||p.red===p.green)return null;
  const turn=p.previousGreen&&p.currentRed?'green_red':p.previousRed&&p.currentGreen?'red_green':null;
  return turn?turn+'_'+(p.red>p.green?'red_majority':'green_majority'):null;
}
function direction(row,strategy,cfg){
  if(strategy==='ma_cross_ema5_sma20'||strategy==='ma_cross_ema5_sma20_trend'){
    const m=row.maCross;
    if(!m)return null;
    let signal=null;
    // EMA5 crossing SMA20 from above to below = PUT; below to above = CALL.
    if(m.prevEma5>=m.prevSma20&&m.ema5<m.sma20)signal='PUT';
    else if(m.prevEma5<=m.prevSma20&&m.ema5>m.sma20)signal='CALL';
    if(!signal||strategy==='ma_cross_ema5_sma20')return signal;
    // Trend filter uses only the already-closed 30-candle window.
    // Majority direction + EMA/SMA slope must agree with the crossover.
    const p=row.candlePattern30;
    if(!p)return null;
    const total=p.green+p.red,majority=total?Math.max(p.green,p.red)/total:0;
    if(majority<cfg.minMajority)return null;
    const up=p.green>p.red&&m.ema5>m.prevEma5&&m.sma20>m.prevSma20;
    const down=p.red>p.green&&m.ema5<m.prevEma5&&m.sma20<m.prevSma20;
    return signal==='CALL'&&up?'CALL':signal==='PUT'&&down?'PUT':null;
  }
  if(strategy==='color_context_auto'||strategy==='color_context_baseline'||strategy==='color_context_probe'){
    const bucket=colorContext(row);
    if(!bucket)return null;
    if(strategy==='color_context_probe')return cfg.bucket===bucket?cfg.direction:null;
    if(strategy==='color_context_baseline')return cfg.buckets?.includes(bucket)?
      (bucket.startsWith('red_green_')?'CALL':'PUT'):null;
    return cfg.directions?.[bucket]||null;
  }
  if(strategy==='red_green_buy'||strategy==='red_green_uptrend_30'){
    const p=row.candlePattern30;
    return p?.previousRed&&p.currentGreen&&
      (strategy==='red_green_buy'||p.green>p.red)?'CALL':null;
  }
  if(strategy==='repeat_streak'||strategy==='repeat_baseline'){
    return row.repeat?.length>=(strategy==='repeat_baseline'?2:cfg.minStreak)?row.repeat.direction:null;
  }
  if(strategy==='green_red_micro_down_30'||strategy==='green_red_baseline'){
    const p=row.candlePattern30;
    return p?.previousGreen&&p.currentRed&&
      (strategy==='green_red_baseline'||p.red>p.green)?'PUT':null;
  }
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
  if(strategy==='swing_rejection'){
    if(p.direction==='CALL'&&f.lowerWick>=cfg.wick&&f.closePos>=cfg.edge&&
      q.rsi<=100-cfg.rsi&&row.priorMove<=-cfg.move&&
      row.supportDistance<=cfg.near&&row.supportDistance>=-cfg.maxBreak)return'CALL';
    if(p.direction==='PUT'&&f.upperWick>=cfg.wick&&f.closePos<=1-cfg.edge&&
      q.rsi>=cfg.rsi&&row.priorMove>=cfg.move&&
      row.resistanceDistance<=cfg.near&&row.resistanceDistance>=-cfg.maxBreak)return'PUT';
    return null;
  }
  if(strategy==='swing_turn_confirm'){
    const turn=row.swingTurn;
    if(!turn)return null;
    if(p.direction==='CALL'&&f.closePos>=cfg.edge&&row.priorMove<=-cfg.move&&
      turn.bottomNear>=-cfg.near&&turn.bottomConfirm>=cfg.confirm&&
      turn.bottomBreak<=cfg.maxBreak)return'CALL';
    if(p.direction==='PUT'&&f.closePos<=1-cfg.edge&&row.priorMove>=cfg.move&&
      turn.topNear>=-cfg.near&&turn.topConfirm>=cfg.confirm&&
      turn.topBreak<=cfg.maxBreak)return'PUT';
    return null;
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
function evaluateWindow({cs,rows,start,end,horizon,strategy,config={},step,profile=false,resolveSignal=null,forceNextOpen=false}){
  const summary={signals:0,directWins:0,g1Wins:0,finalLosses:0,draws:0,rawCandidates:0,discardedScore:0,discardedAgreement:0,skippedGap:0,skippedOverlap:0,skippedBoundary:0};
  if(resolveSignal){summary.attribution={};summary.abstentions={};summary.observedRows=0}
  let selected=null;
  if(profile){
    summary.trainProfile={byHour:{},byExpansion:{},byStreak:{}};
    if(strategy==='color_context_auto')summary.trainProfile.byContext={};
    if(strategy==='green_red_micro_down_30')summary.trainProfile.byRedMargin={};
    if(strategy==='red_green_uptrend_30')summary.trainProfile.byGreenMargin={};
    if(strategy==='repeat_streak'){
      summary.trainProfile.byCandleColor={};
      summary.trainProfile.byRepeatLength={};
    }
  }
  const record=(outcome,row)=>{
    summary[outcome]++;
    if(resolveSignal){
      const key=selected.scenario+'|'+selected.strategy;
      const b=summary.attribution[key]??={scenario:selected.scenario,strategy:selected.strategy,
        signals:0,directWins:0,g1Wins:0,finalLosses:0,draws:0};
      b.signals++;b[outcome]++;
    }
    if(!profile)return;
    const groups=summary.trainProfile,streak=Math.abs(row.seq.streak||0);
    const labels={
      byHour:saoPauloHour.format(new Date(row.t)),
      byExpansion:row.seq.rangeExpansion<.9?'below_0.9':row.seq.rangeExpansion<=1.2?'0.9_to_1.2':'above_1.2',
      byStreak:streak<=1?'0_to_1':streak<=3?'2_to_3':'4_plus'
    };
    if(strategy==='green_red_micro_down_30'){
      const margin=row.candlePattern30.red-row.candlePattern30.green;
      labels.byRedMargin=margin<=3?'1_to_3':margin<=7?'4_to_7':'8_plus';
    }
    if(strategy==='red_green_uptrend_30'){
      const margin=row.candlePattern30.green-row.candlePattern30.red;
      labels.byGreenMargin=margin<=3?'1_to_3':margin<=7?'4_to_7':'8_plus';
    }
    if(strategy==='repeat_streak'){
      labels.byCandleColor=row.repeat.direction;
      labels.byRepeatLength=row.repeat.length===2?'2':row.repeat.length===3?'3':'4_plus';
    }
    if(strategy==='color_context_auto')labels.byContext=colorContext(row);
    for(const [key,label] of Object.entries(labels)){
      const bucket=groups[key][label]??={signals:0,directWins:0,g1Wins:0,finalLosses:0,draws:0};
      bucket.signals++;bucket[outcome]++;
    }
  };
  let nextAllowed=start;
  for(const row of rows){
    const i=row.i;
    if(i<start||i>=end)continue;
    selected=resolveSignal?resolveSignal(row):null;
    if(resolveSignal)summary.observedRows++;
    const dir=resolveSignal?selected?.direction:direction(row,strategy,config);
    if(resolveSignal&&!dir){const reason=selected?.reason||'NO_TRIGGER';summary.abstentions[reason]=(summary.abstentions[reason]||0)+1}
    if(!dir)continue;
    summary.rawCandidates++;
    if(Number.isFinite(config.scoreFloor)&&row.score<config.scoreFloor){summary.discardedScore++;continue}
    if(Number.isFinite(config.minAgreement)&&row.agreement<config.minAgreement){summary.discardedAgreement++;continue}
    // Two full legs must fit inside the same temporal window, even on a direct WIN.
    if(i+2*horizon>=end){summary.skippedBoundary++;continue}
    if(i<nextAllowed){summary.skippedOverlap++;continue}
    let gap=false;
    for(let k=i+1;k<=i+2*horizon;k++)if(cs[k].t-cs[k-1].t!==step){gap=true;break}
    if(gap){summary.skippedGap++;continue}
    nextAllowed=i+Math.max(2*horizon,3);
    summary.signals++;
    // Color patterns are known only at candle close; earliest modelled fill is the next open.
    const nextOpenExecution=forceNextOpen||['repeat_streak','repeat_baseline','red_green_buy','red_green_uptrend_30','green_red_micro_down_30','green_red_baseline',
      'color_context_auto','color_context_baseline','color_context_probe','ma_cross_ema5_sma20','ma_cross_ema5_sma20_trend'].includes(strategy);
    const first=leg(dir,nextOpenExecution?cs[i+1].o:cs[i].c,cs[i+horizon].c);
    if(first==='WIN'){record('directWins',row);continue}
    if(first==='DRAW'){record('draws',row);continue}
    const second=leg(dir,nextOpenExecution?cs[i+horizon+1].o:cs[i+horizon].c,cs[i+2*horizon].c);
    if(second==='WIN')record('g1Wins',row);
    // A DRAW on G1 refunds only the second entry; the first entry was lost.
    else record('finalLosses',row);
  }
  summary.wins=summary.directWins+summary.g1Wins;
  summary.assertividade=summary.signals?summary.wins/summary.signals:null;
  summary.confidence95=wilson(summary.wins,summary.signals);
  if(resolveSignal)for(const b of Object.values(summary.attribution)){
    b.wins=b.directWins+b.g1Wins;b.assertividade=b.wins/b.signals;b.confidence95=wilson(b.wins,b.signals);
  }
  if(profile)for(const groups of Object.values(summary.trainProfile))for(const bucket of Object.values(groups))
    bucket.assertividade=(bucket.directWins+bucket.g1Wins)/bucket.signals;
  summary.start=new Date(cs[start].t).toISOString();
  summary.end=new Date(cs[end-1].t).toISOString();
  return summary;
}
function aggregate(windows){
  const keys=['signals','directWins','g1Wins','finalLosses','draws','rawCandidates','discardedScore','discardedAgreement','skippedGap','skippedOverlap','skippedBoundary'],out={};
  for(const k of keys)out[k]=windows.reduce((n,w)=>n+w[k],0);
  out.wins=out.directWins+out.g1Wins;
  out.assertividade=out.signals?out.wins/out.signals:null;
  out.confidence95=wilson(out.wins,out.signals);
  if(windows.some(w=>w.attribution)){
    out.attribution={};out.abstentions={};out.observedRows=0;
    for(const w of windows){
      out.observedRows+=w.observedRows||0;
      for(const [reason,n] of Object.entries(w.abstentions||{}))out.abstentions[reason]=(out.abstentions[reason]||0)+n;
      for(const [key,b] of Object.entries(w.attribution||{})){
        const dest=out.attribution[key]??={scenario:b.scenario,strategy:b.strategy,signals:0,directWins:0,g1Wins:0,finalLosses:0,draws:0};
        for(const k of ['signals','directWins','g1Wins','finalLosses','draws'])dest[k]+=b[k];
      }
    }
    for(const b of Object.values(out.attribution)){b.wins=b.directWins+b.g1Wins;b.assertividade=b.wins/b.signals;b.confidence95=wilson(b.wins,b.signals)}
  }
  return out;
}
function researchScenarioSelector({cs,rows,split,windows,horizon,step,timeframe,symbol}){
  const evaluate=(range,resolveSignal)=>evaluateWindow({cs,rows,start:range[0],end:range[1],horizon,
    strategy:'scenario_selector',config:{},step,resolveSignal,forceNextOpen:true});
  const trainingFingerprint=crypto.createHash('sha256').update(JSON.stringify(cs.slice(0,split.trainEnd))).digest('hex');
  const model=trainScenarioSelector({trainEnd:split.trainEnd,horizon,timeframe,symbol,configs:CONFIGS,
    signalFor:direction,evaluate,aggregate,trainingFingerprint,trainingEnd:new Date(cs[split.trainEnd-1].t+step).toISOString()});
  model.id=crypto.createHash('sha256').update(JSON.stringify({version:model.version,symbol,timeframe,horizon,trainingFingerprint,routes:model.routes})).digest('hex');
  const resolve=row=>routeScenario(row,model,direction);
  const train=evaluate([60,split.trainEnd],resolve);
  const innerSelection=aggregate(model.selectionRanges.map(range=>evaluate(range,resolve)));
  const validationWindows=windows.map(range=>evaluate(range,resolve)),validation=aggregate(validationWindows);
  const fixed=row=>({direction:specialistDirection(row,model.fixedBaseline,direction),
    strategy:model.fixedBaseline?.strategy||'NONE',scenario:classifyScenario(row)});
  const baselineWindows=windows.map(range=>evaluate(range,fixed)),baseline=aggregate(baselineWindows);
  const voteBaselineWindows=windows.map(range=>evaluate(range,row=>voteSpecialists(row,model.specialists,direction)));
  const voteBaseline=aggregate(voteBaselineWindows);
  const checks=validationChecks({model,validation,windows:validationWindows,selection:innerSelection,baseline,voteBaseline});
  return{strategy:'scenario_selector',horizon,expiryMinutes:model.expiryMinutes,config:{version:SELECTOR_VERSION,routes:model.routes},
    tested:model.testedConfigs,train,innerSelection,validation,validationWindows,baseline,baselineWindows,voteBaseline,voteBaselineWindows,
    checks,model,selection:'nested chronological training: fit specialist parameters in first 60% of TRAIN; choose one specialist per scenario using two windows in remaining 40% of TRAIN; freeze all choices before OOS',
    status:Object.values(checks).every(Boolean)?'AWAITING_INDEPENDENT_FUTURE_REPLICATION':Object.keys(model.routes).length?'RESEARCH_ONLY':'ABSTAIN_INSUFFICIENT_SCENARIO_EVIDENCE',
    holdout:'SEALED',overfitting:{testedConfigs:model.testedConfigs,selectionWindowsAreOOS:false,engineScoreIsProbability:false,
      selectionToValidationDrop:innerSelection.assertividade===null||validation.assertividade===null?null:innerSelection.assertividade-validation.assertividade,
      independence:'Historical candles may have been inspected by previous experiments; require new future replication.',
      execution:'Both legs use next candle open. OHLC assumes boundary fills and does not validate live latency or broker settlement.'}};
}
function passesValidation(validation,windows){
  return validation.signals>=500&&validation.assertividade>=TARGET&&validation.confidence95.low>=TARGET&&
    windows.every(x=>x.signals>=75&&x.assertividade>=.80);
}
function chooseColorDirection(defaultDirection,trainCall,trainPut){
  if(trainCall.signals<150||trainPut.signals<150)return null;
  const incumbent=defaultDirection==='CALL'?trainCall:trainPut;
  const challenger=defaultDirection==='CALL'?trainPut:trainCall;
  return challenger.confidence95.low>=incumbent.confidence95.low+.03&&
    challenger.assertividade>=incumbent.assertividade+.03?
    (defaultDirection==='CALL'?'PUT':'CALL'):defaultDirection;
}
function research({candles,symbol,timeframe,market='OTC',assetClass='FOREX',source='IQ_OPTION'}){
  if(market!=='OTC'||source!=='IQ_OPTION'||!['M1','M5'].includes(timeframe))throw new Error('OTC_IQ_M1_M5_REQUIRED');
  const audit=clean(candles),cs=audit.candles,step=timeframe==='M5'?300000:60000;
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify(cs)).digest('hex');
  const metadata={symbol,timeframe,market,assetClass,source,totalCandles:cs.length,first:cs[0]?new Date(cs[0].t).toISOString():null,last:cs.at(-1)?new Date(cs.at(-1).t).toISOString():null,fingerprint,invalid:audit.invalid,duplicates:audit.duplicates};
  if(cs.length<1200)return {...metadata,status:'INSUFFICIENT_CANDLES',candidates:[]};
  const rows=buildRows(cs,metadata);
  // Generic M1 candidates compare 1/2/3-minute expiries. The explicitly requested
  // two-candle colour reversals remain fixed at one minute plus at most one G1.
  const split={trainEnd:Math.floor(cs.length*.50),validationEnd:Math.floor(cs.length*.80)};
  const width=Math.floor((split.validationEnd-split.trainEnd)/3);
  const windows=[
    [split.trainEnd,split.trainEnd+width],
    [split.trainEnd+width,split.trainEnd+2*width],
    [split.trainEnd+2*width,split.validationEnd]
  ],horizons=[1,2,3],candidates=[],repeatTrainChoices=[];
  const test=(range,h,strategy,config,profile=false)=>evaluateWindow({cs,rows,start:range[0],end:range[1],horizon:h,strategy,config,step,profile});
  for(const horizon of horizons){
    candidates.push(researchScenarioSelector({cs,rows,split,windows,horizon,step,timeframe,symbol}));
    const baselineWindows=windows.map(range=>test(range,horizon,'baseline',{}));
    const baseline=aggregate(baselineWindows);
    const patternBaselineWindows=windows.map(range=>test(range,horizon,'green_red_baseline',{}));
    const patternBaseline=aggregate(patternBaselineWindows);
    const redGreenBaselineWindows=timeframe==='M1'&&horizon===1?windows.map(range=>test(range,horizon,'red_green_buy',{})):null;
    for(const strategy of STRATEGIES){
      // Color reversal on M1 is always a one-minute entry with at most one one-minute G1.
      const colorReversal=strategy.startsWith('red_green_')||strategy==='green_red_micro_down_30';
      if((timeframe==='M5'&&colorReversal)||
        (timeframe==='M1'&&horizon!==1&&
          colorReversal))continue;
      // Engine score is not calibrated as a probability. Test modest score floors on TRAIN only,
      // including no floor, so candidate selection cannot collapse to zero signals.
      const configs=CONFIGS[strategy].flatMap(base=>[null,0.55,0.60,0.65,0.70].map(scoreFloor=>({...base,scoreFloor,minAgreement:2})));
      const ranked=configs.map(config=>({config,train:test([60,split.trainEnd],horizon,strategy,config)}))
        .filter(x=>x.train.signals>=60)
        .sort((a,b)=>b.train.confidence95.low-a.train.confidence95.low||b.train.signals-a.train.signals);
      if(strategy==='repeat_streak')for(const x of ranked)if(x.train.signals>=200)
        repeatTrainChoices.push({...x,horizon});
      if(!ranked.length){candidates.push({strategy,horizon,expiryMinutes:horizon*(timeframe==='M5'?5:1),status:'INSUFFICIENT_TRAIN',tested:configs.length});continue}
      const chosen=ranked[0];
      const validationWindows=windows.map(range=>test(range,horizon,strategy,chosen.config)),validation=aggregate(validationWindows);
      const validationPass=passesValidation(validation,validationWindows);
      const trainProfile=test([60,split.trainEnd],horizon,strategy,chosen.config,true).trainProfile;
      const result={strategy,horizon,expiryMinutes:horizon*(timeframe==='M5'?5:1),config:chosen.config,
        tested:configs.length,train:chosen.train,validation,validationWindows,baseline,baselineWindows,
        trainProfile,status:validationPass?'VALIDATION_PASSED':'RESEARCH_ONLY',holdout:'SEALED'};
      if(validationPass){
        // A passing historical validation must wait for genuinely new, future candles.
        result.status='AWAITING_INDEPENDENT_FUTURE_REPLICATION';
      }
      if(strategy==='green_red_micro_down_30'){
        result.patternBaseline=patternBaseline;
        result.patternBaselineWindows=patternBaselineWindows;
      }
      if(strategy==='red_green_uptrend_30'){
        result.redGreenBaseline=aggregate(redGreenBaselineWindows);
        result.redGreenBaselineWindows=redGreenBaselineWindows;
      }
      candidates.push(result);
    }
  }
  repeatTrainChoices.sort((a,b)=>b.train.confidence95.low-a.train.confidence95.low||b.train.signals-a.train.signals);
  if(repeatTrainChoices.length){
    const chosen=repeatTrainChoices[0],h=chosen.horizon;
    const validationWindows=windows.map(range=>test(range,h,'repeat_streak',chosen.config));
    const validation=aggregate(validationWindows);
    const baselineWindows=windows.map(range=>test(range,h,'baseline',{}));
    const repeatBaselineWindows=windows.map(range=>test(range,h,'repeat_baseline',{}));
    const validationPass=passesValidation(validation,validationWindows);
    candidates.push({strategy:'repeat_auto',horizon:h,expiryMinutes:h*(timeframe==='M5'?5:1),
      config:chosen.config,tested:repeatTrainChoices.length,selection:'training only: highest Wilson 95% lower bound among 2/3/4 repeated candles and the allowed 1/2/3-candle horizon; candidate cadence reserves both G1 legs; minimum 200 training cycles; fill at next open',
      train:chosen.train,validation,validationWindows,baseline:aggregate(baselineWindows),baselineWindows,
      repeatBaseline:aggregate(repeatBaselineWindows),repeatBaselineWindows,
      trainProfile:test([60,split.trainEnd],h,'repeat_streak',chosen.config,true).trainProfile,
      status:validationPass?'AWAITING_INDEPENDENT_FUTURE_REPLICATION':'RESEARCH_ONLY',holdout:'SEALED'});
  }else candidates.push({strategy:'repeat_auto',status:'INSUFFICIENT_TRAIN',tested:CONFIGS.repeat_streak.length*horizons.length});
  if(timeframe==='M1'){
    const buckets=['green_red_red_majority','green_red_green_majority','red_green_red_majority','red_green_green_majority'];
    const directions={},trainDecisions=[];
    for(const bucket of buckets){
      const trainCall=test([60,split.trainEnd],1,'color_context_probe',{bucket,direction:'CALL'});
      const trainPut=test([60,split.trainEnd],1,'color_context_probe',{bucket,direction:'PUT'});
      const fallback=bucket.startsWith('red_green_')?'CALL':'PUT';
      const chosen=chooseColorDirection(fallback,trainCall,trainPut);
      if(chosen)directions[bucket]=chosen;
      trainDecisions.push({bucket,trainCall,trainPut,defaultDirection:fallback,chosen,flipped:chosen!==null&&chosen!==fallback});
    }
    if(Object.keys(directions).length){
      const config={directions};
      const train=test([60,split.trainEnd],1,'color_context_auto',config);
      const validationWindows=windows.map(range=>test(range,1,'color_context_auto',config));
      const validation=aggregate(validationWindows);
      const baselineConfig={buckets:Object.keys(directions)};
      const baselineWindows=windows.map(range=>test(range,1,'color_context_baseline',baselineConfig));
      const baseline=aggregate(baselineWindows);
      if(validation.signals!==baseline.signals)throw new Error('COLOR_CONTEXT_BASELINE_MISMATCH');
      candidates.push({strategy:'color_context_auto',horizon:1,expiryMinutes:1,config,
        selection:'training only: green-red/red-green x 30-candle color majority; flip direction only when >=150 training cycles and challenger exceeds default by >=3 percentage points on win rate and Wilson 95% lower bound',
        trainDecisions,train,validation,validationWindows,baseline,baselineWindows,
        trainProfile:test([60,split.trainEnd],1,'color_context_auto',config,true).trainProfile,
        status:passesValidation(validation,validationWindows)?'AWAITING_INDEPENDENT_FUTURE_REPLICATION':'RESEARCH_ONLY',holdout:'SEALED'});
    }else candidates.push({strategy:'color_context_auto',horizon:1,expiryMinutes:1,status:'INSUFFICIENT_TRAIN',holdout:'SEALED',trainDecisions});
  }
  return{...metadata,status:'OK',protocol:{train:'first 50%',validation:'next 30% in three chronological windows',holdout:'last 20% sealed; require separately collected future candles for independent final replication',m1Horizons:'generic and repeat candidates compare 1, 2 and 3 minutes using training-only selection; colour-reversal candidates stay fixed at one minute',colorReversalM1:'red then green CALL (also optional majority green in last 30) and green then red PUT (majority red in last 30); expiry one minute and G1 at one minute; fill at next open',adaptiveColorDirectionM1:'M1 one-minute plus one G1; four two-candle/30-candle contexts; choose CALL instead of PUT (or vice versa) only from train with minimum 150 cycles and a three-point conservative margin; no validation-tuned filters',repeatTiming:'2/3/4 same-color closed candles, select streak and expiry using only training; first leg and G1 fill at next open; no entry on doji or gaps',minTrain:60,minAutoTrain:200,minValidation:500,minValidationWindow:75,minFinal:150,target:TARGET,candidateSelection:'strategy candidate score floor is selected on training only from none/0.55/0.60/0.65/0.70 with >=2 specialist agreements; engine score is treated as a ranking feature, not a probability; validation never selects thresholds',overlap:'at most one cycle until G1 exit; M1 candidates spaced far enough to reserve both legs',draw:'direct draw counted as signal, never as WIN; G1 draw after first LOSS is final LOSS'},candidates};
}
module.exports={research,clean,leg,evaluateWindow,aggregate,buildRows,chooseColorDirection,direction,researchScenarioSelector};
