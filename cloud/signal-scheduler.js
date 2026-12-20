"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const PROFILES = Object.freeze(["M1:REGULAR","M1:OTC","M5:REGULAR","M5:OTC"]);

function isRestorableOperation(operation) {
  if (!operation || typeof operation !== "object") return false;
  const status = String(operation.status || "").toUpperCase();
  // RESULT_TIMEOUT is an audited unresolved history row, never a live engine lock.
  return !["FINALIZED","CANCELLED","RESULT_TIMEOUT"].includes(status);
}

function profileKey(timeframe, marketMode) {
  const tf = String(timeframe).toUpperCase() === "M5" ? "M5" : "M1";
  const market = String(marketMode).toUpperCase() === "OTC" ? "OTC" : "REGULAR";
  return `${tf}:${market}`;
}

function saoPauloParts(epochMs) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Sao_Paulo", weekday: "short", hour: "2-digit",
    minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(epochMs));
  const values = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return { weekday: values.weekday, hour: Number(values.hour), minute: Number(values.minute) };
}

function marketWindow(epochMs, cycleDurationMs = 0) {
  const p = saoPauloParts(epochMs);
  const minuteOfDay = p.hour * 60 + p.minute;
  const day = p.weekday;
  const friday = day === "Fri";
  const saturday = day === "Sat";
  const sunday = day === "Sun";
  const open = !saturday && !sunday && (minuteOfDay >= 22 * 60 || minuteOfDay < 17 * 60)
    || sunday && minuteOfDay >= 22 * 60;
  if (!open) return false;
  // A cycle must finish by 17:00 when it starts in the daytime window.
  if (minuteOfDay < 17 * 60 && minuteOfDay + cycleDurationMs / MINUTE > 17 * 60) return false;
  if (friday && minuteOfDay >= 17 * 60) return false;
  return true;
}

function cadenceStep(timeframe) { return (String(timeframe).toUpperCase() === "M5" ? 5 : 4) * MINUTE; }

function minimumPublicationLeadMs(timeframe) {
  return String(timeframe).toUpperCase() === "M5" ? 3 * MINUTE : 40_000;
}

function hasMinimumPublicationLead({ timeframe, nowMs, entryAt }) {
  return Number(entryAt) - Number(nowMs) >= minimumPublicationLeadMs(timeframe);
}

function nextM1EntryAt(nowMs) {
  const step = 4 * MINUTE;
  const first = Math.ceil((nowMs + minimumPublicationLeadMs("M1")) / step) * step;
  return first;
}

function nextM5EntryAt(nowMs, lastSequenceEndAt = 0) {
  if (Number(lastSequenceEndAt) > 0) return Number(lastSequenceEndAt) + 5 * MINUTE;
  const step = 5 * MINUTE;
  return Math.ceil((nowMs + 3 * MINUTE) / step) * step;
}

function selectRotatingPair(state, pairs) {
  if (!Array.isArray(pairs) || pairs.length === 0) return null;
  const fingerprint = pairs.join("|");
  if (state.rotationFingerprint !== fingerprint) {
    state.rotationFingerprint = fingerprint;
    state.rotationIndex = 0;
  }
  const index = Math.max(0, Number(state.rotationIndex) || 0) % pairs.length;
  const pair = pairs[index];
  state.rotationIndex = (index + 1) % pairs.length;
  return pair;
}

function randomDirection(randomInt = crypto.randomInt) {
  return randomInt(0, 2) === 0 ? "CALL" : "PUT";
}

function shouldPublish({ timeframe, marketMode, nowMs, entryAt, cycleDurationMs }) {
  const tf = String(timeframe).toUpperCase();
  if (!hasMinimumPublicationLead({ timeframe: tf, nowMs, entryAt }) || nowMs >= entryAt) return false;
  if (String(marketMode).toUpperCase() === "OTC") return true;
  return marketWindow(entryAt, cycleDurationMs);
}

function recordAudit(filePath, event) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, JSON.stringify({ ...event, auditAt: Date.now() }) + "\n", { encoding: "utf8", mode: 0o600 });
}

function updatePostLossQuality(state, key, result, at = Date.now()) {
  if (!state || typeof state !== "object") throw new TypeError("post-loss state is required");
  state.postLossQuality = state.postLossQuality && typeof state.postLossQuality === "object"
    ? state.postLossQuality : {};
  const normalized = String(result || "").toUpperCase();
  const current = state.postLossQuality[key];
  if (normalized === "LOSS") {
    const next = { active:true, since:current?.since || at, losses:Math.max(0, Number(current?.losses) || 0) + 1, wins:0 };
    state.postLossQuality[key] = next;
    return { active:true, wins:0, requiredWins:3, released:false };
  }
  if (!current?.active) return { active:false, wins:0, requiredWins:3, released:false };
  if (normalized === "WIN" || normalized === "WIN_DIRECT" || normalized === "WIN_G1") {
    const wins = Math.max(0, Number(current.wins) || 0) + 1;
    if (wins >= 3) {
      delete state.postLossQuality[key];
      return { active:false, wins:3, requiredWins:3, released:true };
    }
    state.postLossQuality[key] = { ...current, active:true, wins };
    return { active:true, wins, requiredWins:3, released:false };
  }
  if (normalized === "DRAW" || normalized === "EMPATE") {
    state.postLossQuality[key] = { ...current, active:true, wins:0 };
  }
  return { active:true, wins:Math.max(0, Number(state.postLossQuality[key]?.wins) || 0), requiredWins:3, released:false };
}

function updatePostLossMode(state, result, { internal = false, at = Date.now() } = {}) {
  if (!state || typeof state !== "object") throw new TypeError("post-loss mode state is required");
  if (internal) return { active:state.postLossMode === true, wins:Math.max(0,Number(state.postLossWins)||0), requiredWins:3, released:false, ignored:true };
  const normalized = String(result || "").toUpperCase();
  if (normalized === "LOSS") {
    state.postLossMode = true; state.postLossWins = 0;
    state.postLossSince = Number(state.postLossSince) || at;
    return { active:true, wins:0, requiredWins:3, released:false };
  }
  if (state.postLossMode !== true) return { active:false, wins:0, requiredWins:3, released:false };
  if (normalized === "WIN" || normalized === "WIN_DIRECT" || normalized === "WIN_G1") {
    const wins = Math.max(0,Number(state.postLossWins)||0) + 1;
    if (wins >= 3) {
      state.postLossMode = false; state.postLossWins = 0; state.postLossSince = 0;
      return { active:false, wins:3, requiredWins:3, released:true };
    }
    state.postLossWins = wins;
    return { active:true, wins, requiredWins:3, released:false };
  }
  state.postLossWins = 0;
  return { active:true, wins:0, requiredWins:3, released:false };
}

function applyRecoveryResult(state, result) {
  const normalized = String(result || "").toUpperCase();
  const timeframe = String(state?.prefs?.timeframe || state?.timeframe || "").toUpperCase();
  const requiredWins = timeframe === "M5" ? 1 : 3;
  if (normalized === "WIN" || normalized === "WIN_DIRECT" || normalized === "WIN_G1") {
    state.internalWinStreak = Math.max(0, Number(state.internalWinStreak) || 0) + 1;
  } else {
    state.internalWinStreak = 0;
  }
  if (state.internalWinStreak >= requiredWins) {
    state.recoveryPublicationBlocked = false;
    state.postLossValidationPending = false;
    state.internalWinStreak = 0;
    return { released: true, streak: requiredWins, requiredWins, ...(timeframe === "M5" ? {mode:"ONE_INTERNAL_WIN"} : {}) };
  }
  state.recoveryPublicationBlocked = true;
  state.postLossValidationPending = true;
  return { released: false, streak: state.internalWinStreak, requiredWins, ...(timeframe === "M5" ? {mode:"ONE_INTERNAL_WIN"} : {}) };
}

function emaLast(values, period) {
  const rows = values.filter(Number.isFinite);
  if (!rows.length) return null;
  const alpha = 2 / (period + 1);
  return rows.reduce((prev, value, index) => index === 0 ? value : alpha * value + (1 - alpha) * prev, rows[0]);
}
function rsiLast(values, period = 14) {
  if (values.length <= period) return null;
  let gains = 0, losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const delta = values[i] - values[i - 1];
    if (delta > 0) gains += delta; else losses -= delta;
  }
  const avgGain = gains / period, avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}
function macdHistogram(values) {
  if (values.length < 35) return null;
  const macd = [];
  for (let i = 0; i < values.length; i++) {
    const sample = values.slice(0, i + 1);
    macd.push(emaLast(sample, 12) - emaLast(sample, 26));
  }
  return macd.at(-1) - emaLast(macd, 9);
}
function atrSeries(rows, period = 14) {
  const ranges = rows.map((c, i) => {
    const previous = i ? Number(rows[i - 1].close) : Number(c.open);
    return Math.max(Number(c.high) - Number(c.low),
      Math.abs(Number(c.high) - previous), Math.abs(Number(c.low) - previous));
  });
  return ranges.map((_, i) => i + 1 < period ? null :
    ranges.slice(i + 1 - period, i + 1).reduce((a, b) => a + b, 0) / period);
}
function aggregateForConfirmation(rows, interval, boundary) {
  const groups = new Map();
  for (const c of (Array.isArray(rows) ? rows : [])) {
    const from = Number(c.from), to = Number(c.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to > boundary) continue;
    const key = Math.floor(from / interval) * interval;
    const group = groups.get(key) || [];
    group.push(c); groups.set(key, group);
  }
  return [...groups.entries()].sort((a,b)=>a[0]-b[0]).map(([from, group]) => ({
    from, to:from + interval, open:Number(group[0].open),
    close:Number(group.at(-1).close),
    high:Math.max(...group.map(c=>Number(c.high))),
    low:Math.min(...group.map(c=>Number(c.low))),
    confirmed:true
  })).filter(c=>c.to<=boundary);
}
function candleBias(c) {
  if (!c) return 0;
  return Number(c.close) > Number(c.open) ? 1 : Number(c.close) < Number(c.open) ? -1 : 0;
}
function candleBodyRatio(c) {
  const range=Math.max(Number(c.high)-Number(c.low),1e-10);
  return Math.abs(Number(c.close)-Number(c.open))/range;
}
function analyzeEntryStructure(rows,direction,atr,e9,e21,timeframe,isOtc) {
  const recent=rows.slice(-16);
  if(recent.length<10||!["CALL","PUT"].includes(direction))return {score:0,blocked:true,reason:"INSUFFICIENT_STRUCTURE"};
  const last=recent.at(-1),span=Math.max(...recent.map(c=>c.high))-Math.min(...recent.map(c=>c.low));
  const range=Math.max(last.high-last.low,1e-10),body=candleBodyRatio(last);
  const aligned=direction==="CALL"?last.close>last.open:last.close<last.open;
  const upper=(last.high-Math.max(last.open,last.close))/range;
  const lower=(Math.min(last.open,last.close)-last.low)/range;
  const adverse=direction==="CALL"?upper:lower;
  const biases=recent.slice(-12).map(candleBias).filter(Boolean);
  let flips=0;for(let i=1;i<biases.length;i++)if(biases[i]!==biases[i-1])flips++;
  const spread=atr>0?Math.abs(e9-e21)/atr:0;
  const extension=atr>0?Math.abs(last.close-e9)/atr:0;
  const closePosition=span>0?(last.close-Math.min(...recent.map(c=>c.low)))/span:.5;
  const favorable=direction==="CALL"?closePosition:1-closePosition;
  const floor=String(timeframe).toUpperCase()==="M5"?(isOtc?56:53):(isOtc?59:56);
  let score=0;
  score+=aligned?18:0;
  score+=body>=.48?16:body>=.30?9:0;
  score+=favorable>=.68?18:favorable>=.54?11:0;
  score+=spread>=.22?18:spread>=.12?11:0;
  score+=flips<=3?16:flips<=5?8:0;
  score+=adverse<=.28?9:adverse<=.42?4:0;
  score+=extension<=1.35?5:0;
  const reason=(flips>=7&&spread<.20)?"SIDEWAYS_CHOP":
    (!aligned&&body>=(isOtc?.52:.58))?"COUNTER_CANDLE":
    extension>=2.15?"LATE_ENTRY_EXTENSION":
    (adverse>=.62&&body<.30)?"STRONG_REJECTION_AGAINST":
    score<floor?"LOW_ENTRY_QUALITY":null;
  return {score:Math.round(score),floor,blocked:Boolean(reason),reason,chopFlips:flips,
    emaSpreadAtr:Number(spread.toFixed(3)),extensionAtr:Number(extension.toFixed(3)),
    favorablePosition:Number(favorable.toFixed(3))};
}
function reversalGuard(rows,direction,{rsi,m5rsi,atr,e9,mh,prevMh},blockScore=5) {
  const safe={enabled:true,blocked:false,riskScore:0,level:"SAFE",reasons:[]};
  if(!Array.isArray(rows)||rows.length<6||!["CALL","PUT"].includes(direction))return safe;
  const last=rows.at(-1),prev=rows.at(-2),prev2=rows.at(-3);
  const wanted=direction==="CALL"?1:-1,opposite=-wanted;
  const lastBias=candleBias(last),prevBias=candleBias(prev);
  const lastBody=candleBodyRatio(last),prevBody=candleBodyRatio(prev);
  const reasons=[];let risk=0,hard=false;
  const add=(points,code,isHard=false)=>{risk+=points;reasons.push(code);if(isHard)hard=true;};
  if(lastBias===opposite&&prevBias===opposite&&(lastBody+prevBody)/2>=.34)add(5,"M1_COUNTER_SEQUENCE",true);
  if(Number.isFinite(e9)&&Number.isFinite(mh)){
    const lost=direction==="CALL"?last.close<e9:last.close>e9;
    const against=direction==="CALL"?mh<=0:mh>=0;
    if(lost&&against)add(4,"FAST_TREND_BREAK");else if(lost)add(2,"EMA9_LOST");
  }
  if(Number.isFinite(mh)&&Number.isFinite(prevMh)){
    const aligned=direction==="CALL"?mh>0:mh<0;
    const prevAligned=direction==="CALL"?prevMh>0:prevMh<0;
    if(aligned&&prevAligned&&Math.abs(mh)<Math.abs(prevMh)*.58)add(1,"MOMENTUM_DECELERATION");
  }
  const range=Math.max(last.high-last.low,1e-10);
  const upper=(last.high-Math.max(last.open,last.close))/range;
  const lower=(Math.min(last.open,last.close)-last.low)/range;
  const rejection=direction==="CALL"?upper:lower;
  if(rejection>=.46)add(2,"REJECTION_WICK");else if(rejection>=.34)add(1,"WICK_WARNING");
  const extreme=Number.isFinite(rsi)&&(direction==="CALL"?rsi>=69:rsi<=31);
  const near=Number.isFinite(rsi)&&(direction==="CALL"?rsi>=66:rsi<=34);
  if(extreme)add(2,"RSI_EXTREME");else if(near)add(1,"RSI_STRETCHED");
  if(Number.isFinite(m5rsi)&&(direction==="CALL"?m5rsi>=72:m5rsi<=28))add(1,"M5_RSI_EXTREME");
  const stretch=atr>0&&Number.isFinite(e9)?Math.abs(last.close-e9)/atr:0;
  if(stretch>=1.55)add(3,"ATR_OVEREXTENSION");else if(stretch>=1.15)add(2,"ATR_STRETCH");
  const recent=rows.slice(-5).map(candleBias);let streak=0;
  for(let i=recent.length-1;i>=0;i--){if(recent[i]===wanted)streak++;else break;}
  if(streak>=4&&(stretch>=1.15||near))add(3,"LATE_TREND_EXHAUSTION");
  else if(streak>=3&&extreme)add(2,"TREND_EXHAUSTION");
  if(extreme&&rejection>=.46)add(2,"EXTREME_REJECTION",true);
  if(streak>=4&&stretch>=1.55)add(2,"STRETCHED_STREAK",true);
  const blocked=hard||risk>=blockScore;
  return {enabled:true,blocked,riskScore:risk,blockScore,level:blocked?"BLOCK":risk>=3?"WATCH":"SAFE",
    reasons,stretchAtr:Number(stretch.toFixed(3)),streak,
    lastBias:lastBias===1?"BULL":lastBias===-1?"BEAR":"FLAT"};
}
function analyzeSignalWindow(rows,boundary=Infinity,options={}) {
  const timeframe=String(options.timeframe||"M1").toUpperCase()==="M5"?"M5":"M1";
  const required=timeframe==="M5"?20:30;
  const candles=(Array.isArray(rows)?rows:[])
    .filter(c=>c&&c.confirmed===true&&Number(c.to)<=Number(boundary)&&
      [c.open,c.close,c.high,c.low].every(v=>Number.isFinite(Number(v)))&&
      Number(c.high)>=Number(c.low)&&Number(c.high)>=Math.max(Number(c.open),Number(c.close))&&
      Number(c.low)<=Math.min(Number(c.open),Number(c.close)))
    .sort((a,b)=>Number(a.from)-Number(b.from)).slice(-required);
  if(candles.length<required)return {candidate:null,reason:"insufficient_confirmed_candles",sample:candles.length};

  const closes=candles.map(c=>Number(c.close));
  const ranges=candles.map(c=>Math.max(Number(c.high)-Number(c.low),Math.abs(Number(c.close)-Number(c.open))));
  const avgRange=ranges.reduce((sum,v)=>sum+v,0)/ranges.length;
  if(!(avgRange>0))return {candidate:null,reason:"flat_market",sample:required};
  const mean=values=>values.reduce((sum,v)=>sum+v,0)/values.length;
  const fastPeriod=timeframe==="M5"?5:7;
  const slowPeriod=timeframe==="M5"?12:18;
  const fast=mean(closes.slice(-fastPeriod)),slow=mean(closes.slice(-slowPeriod));
  const slope=(closes.at(-1)-closes[0])/(required-1);
  const direction=fast>slow&&slope>0?"CALL":fast<slow&&slope<0?"PUT":null;
  if(!direction)return {candidate:null,reason:"trend_conflict",sample:required};

  const confirmCount=timeframe==="M5"?5:6;
  const recent=candles.slice(-confirmCount);
  const aligned=recent.filter(c=>direction==="CALL"?c.close>c.open:c.close<c.open).length;
  const alignment=aligned/confirmCount;
  const impulse=direction==="CALL"?closes.at(-1)-closes.at(-4):closes.at(-4)-closes.at(-1);
  const trendStrength=Math.abs(fast-slow)/avgRange;
  const slopeStrength=Math.abs(slope)/avgRange;
  const last=candles.at(-1),lastRange=Math.max(last.high-last.low,1e-10);
  const body=Math.abs(last.close-last.open)/lastRange;
  const lastAligned=direction==="CALL"?last.close>last.open:last.close<last.open;
  // Escala calibrada para produzir score comparável entre M1 e M5 sem
  // tornar o corte 85 inalcançável em tendências consistentes, porém normais.
  const trendScore=Math.min(15,trendStrength*12);
  const slopeScore=Math.min(15,slopeStrength*30);
  const alignmentScore=alignment*20;
  const momentumScore=Math.min(10,Math.max(0,impulse/avgRange*5));
  const confirmationScore=lastAligned?(body>=.45?10:body>=.25?6:3):0;
  const score=Math.min(100,Math.round(45+trendScore+slopeScore+alignmentScore+momentumScore+confirmationScore));
  const postLossDirections = Array.isArray(options.postLossDirections)
    ? options.postLossDirections.map(value => String(value).toUpperCase()) : [];
  const postLossProtection = options.postLossProtection === true ||
    (timeframe === "M1" && postLossDirections.includes(direction));
  const minimumAlignment = postLossProtection ? 5/6 : (timeframe==="M5"?.6:4/6);
  const minimumImpulse = postLossProtection ? .28 : .18;
  const minimumScore = postLossProtection ? 92 : 85;
  if(alignment<minimumAlignment||impulse/avgRange<minimumImpulse||!lastAligned||score<minimumScore){
    return {candidate:null,reason:score<minimumScore?"score_below_post_loss_floor":
      alignment<minimumAlignment?"alignment_below_post_loss_floor":
      impulse/avgRange<minimumImpulse?"impulse_below_post_loss_floor":"weak_momentum_or_confirmation",
      sample:required,score,alignment,postLossProtection,minimumScore,minimumAlignment,minimumImpulse};
  }
  const edge=Math.min(45,Math.round(20+(trendStrength+slopeStrength)*10));
  return {candidate:{direction,confidence:score,edge,trend:direction==="CALL"?"Alta":"Baixa",
    momentum:"OK",confirm:"OK",sampleCandles:required,trendStrength:Number(trendStrength.toFixed(3))},
    reason:null,sample:required,score,alignment,postLossProtection,minimumScore,minimumAlignment,minimumImpulse};
}

function analyzePriceActionCandles(rows,boundary=Infinity,sampleSize=260,options={}) {
  const relaxed=options.relaxed===true;
  const tf=String(options.timeframe||"M1").toUpperCase()==="M5"?"M5":"M1";
  const isOtc=options.isOtc===true;
  const minCandles=80;
  const candles=(Array.isArray(rows)?rows:[])
    .filter(c=>c&&c.confirmed!==false&&Number.isFinite(Number(c.from))&&Number.isFinite(Number(c.to))&&
      Number(c.to)<=Number(boundary)&&[c.open,c.close,c.high,c.low].every(v=>Number.isFinite(Number(v)))&&
      Number(c.high)>=Number(c.low)&&Number(c.high)>=Math.max(Number(c.open),Number(c.close))&&
      Number(c.low)<=Math.min(Number(c.open),Number(c.close)))
    .sort((a,b)=>Number(a.from)-Number(b.from)).slice(-Math.max(minCandles,sampleSize));
  if(candles.length<minCandles)return {candidate:null,reason:"insufficient_confirmed_candles",sample:candles.length};
  const closes=candles.map(c=>Number(c.close)),last=candles.at(-1),prev=candles.at(-2);
  const e9=emaLast(closes,9),e21=emaLast(closes,21),e50=emaLast(closes,50);
  const e200=tf==="M1"?emaLast(closes,200):null;
  const rsi=rsiLast(closes,14),prevRsi=rsiLast(closes.slice(0,-1),14);
  const macd=macdHistogram(closes),prevMacd=macdHistogram(closes.slice(0,-1));
  const atrs=atrSeries(candles,14),atr=atrs.at(-1);
  const recentAtr=atrs.filter(Number.isFinite).slice(-30);
  const atrAvg=recentAtr.length?recentAtr.reduce((a,b)=>a+b,0)/recentAtr.length:null;
  if(![e9,e21,e50,rsi,macd,atr].every(Number.isFinite)||!(atr>0))
    return {candidate:null,reason:"indicator_warmup",sample:candles.length};
  const confirmationRows=Array.isArray(options.confirmationRows)?options.confirmationRows:[];
  const confirmation=aggregateForConfirmation(confirmationRows,tf==="M5"?15*MINUTE:5*MINUTE,Number(boundary));
  const confirmCloses=confirmation.map(c=>Number(c.close)).filter(Number.isFinite);
  const ce9=emaLast(confirmCloses,9),ce21=emaLast(confirmCloses,21),crsi=rsiLast(confirmCloses,14);
  const confirmUp=ce9!==null&&ce21!==null&&ce9>ce21&&(crsi===null||crsi>=48);
  const confirmDown=ce9!==null&&ce21!==null&&ce9<ce21&&(crsi===null||crsi<=52);
  const range=Math.max(Number(last.high)-Number(last.low),1e-10),body=candleBodyRatio(last);
  let call=0,put=0;
  if(tf==="M1"){
    if(e9>e21)call+=18;if(e9<e21)put+=18;
    if(e50!==null&&last.close>e50)call+=13;if(e50!==null&&last.close<e50)put+=13;
    if(e200!==null&&last.close>e200)call+=9;if(e200!==null&&last.close<e200)put+=9;
    if(rsi>=52&&rsi<=70)call+=13;if(rsi>=30&&rsi<=48)put+=13;
    if(macd>0)call+=12;if(macd<0)put+=12;
    if(last.close>last.open&&body>=.34)call+=8;if(last.close<last.open&&body>=.34)put+=8;
    if(last.close>prev.high)call+=8;if(last.close<prev.low)put+=8;
    if(confirmUp)call+=19;if(confirmDown)put+=19;
  }else{
    if(e9>e21)call+=22;if(e9<e21)put+=22;
    if(last.close>e50)call+=12;if(last.close<e50)put+=12;
    if(rsi>=51)call+=12;if(rsi<=49)put+=12;
    if(macd>0)call+=12;if(macd<0)put+=12;
    if(last.close>last.open)call+=8;if(last.close<last.open)put+=8;
    if(last.close>prev.high)call+=8;if(last.close<prev.low)put+=8;
    if(confirmUp)call+=20;if(confirmDown)put+=20;
  }
  const direction=call>put?"CALL":put>call?"PUT":null;
  const confidence=Math.max(call,put),edge=Math.abs(call-put);
  if(!direction)return {candidate:null,reason:"direction_score_tie",sample:candles.length,score:confidence,edge};
  const confirmOk=direction==="CALL"?confirmUp:confirmDown;
  const spread=atr>0?Math.abs(e9-e21)/atr:0;
  const volatilityFloor=tf==="M5"?.65:(isOtc?.72:.62);
  const volatilityOk=atrAvg===null||atr>=atrAvg*volatilityFloor;
  const trendAligned=tf==="M1"
    ? (direction==="CALL"
      ? e9>e21&&(e50===null||e21>e50)&&(e200===null||e50===null||e50>e200)
      : e9<e21&&(e50===null||e21<e50)&&(e200===null||e50===null||e50<e200))
    : (direction==="CALL"?e9>e21&&(e50===null||last.close>e50):e9<e21&&(e50===null||last.close<e50));
  const trendStrength=spread;
  const regimeOk=tf==="M1"?spread>=.18&&confirmOk:trendAligned&&spread>=(relaxed?.04:.10)&&confirmOk;
  // M5 OTC: exigir estrutura de entrada mais limpa também no modo normal.
  // Isso é isolado do M5 Mercado e não altera a cadência do scheduler.
  const m5OtcNormal = tf==="M5" && isOtc && !options.recoveryValidation;
  const recentBiases=candles.slice(-10).map(candleBias).filter(Boolean);
  let recentFlips=0;
  for(let i=1;i<recentBiases.length;i++)if(recentBiases[i]!==recentBiases[i-1])recentFlips++;
  const lastAligned=candleBias(last)===(direction==="CALL"?1:-1);
  const lastBodyRatio=candleBodyRatio(last);
  const extensionAtr=atr>0?Math.abs(Number(last.close)-e9)/atr:0;
  const postLossDirections = Array.isArray(options.postLossDirections)
    ? options.postLossDirections.map(value => String(value).toUpperCase()) : [];
  const m1OtcPostLossProtection = tf === "M1" && isOtc && postLossDirections.includes(direction);
  const postLossRecent = candles.slice(-6);
  const postLossAligned = postLossRecent.filter(c => direction === "CALL"
    ? Number(c.close) > Number(c.open) : Number(c.close) < Number(c.open)).length;
  const postLossAlignment = postLossRecent.length ? postLossAligned / postLossRecent.length : 0;
  const postLossImpulseRaw = postLossRecent.length >= 4
    ? (direction === "CALL"
      ? Number(last.close) - Number(postLossRecent.at(-4).close)
      : Number(postLossRecent.at(-4).close) - Number(last.close)) : 0;
  const postLossImpulse = atr > 0 ? postLossImpulseRaw / atr : 0;
  const m1OtcPostLossQualityOk = !m1OtcPostLossProtection ||
    (postLossRecent.length === 6 && postLossAlignment >= 5/6 &&
      postLossImpulse >= .28 && lastAligned && lastBodyRatio >= .28);
  // M5 OTC usa uma estrutura mais seletiva no modo normal e um fallback
  // gradual após espera prolongada. O fallback nunca remove a confirmação M15,
  // a direção da tendência nem a validação do candle de entrada.
  const m5OtcQualityOk=!m5OtcNormal || (
    spread >= (relaxed ? .10 : .14) &&
    lastAligned &&
    lastBodyRatio >= (relaxed ? .24 : .32) &&
    recentFlips <= (relaxed ? 8 : 6) &&
    extensionAtr <= (relaxed ? 1.80 : 1.55)
  );
  const rsiOk=tf==="M1"
    ? (direction==="CALL"?rsi>=50&&rsi<=72:rsi>=28&&rsi<=50)
    : relaxed?true:(direction==="CALL"?rsi>=53&&rsi<=68:rsi>=32&&rsi<=47);
  const reversal=tf==="M1"?reversalGuard(candles,direction,{rsi,m5rsi:crsi,atr,e9,mh:macd,prevMh:prevMacd}):
    {enabled:false,blocked:false,riskScore:0,level:"SAFE",reasons:[]};
  const structure=tf==="M1"?analyzeEntryStructure(candles,direction,atr,e9,e21,tf,isOtc):
    {score:100,blocked:false,reason:null};
  let minScore,minEdge;
  if(tf==="M1"){
    // Fallback M1 só após várias janelas sem candidato; mantém confirmação M5,
    // tendência, volatilidade, estrutura e reversal guard.
    minScore=relaxed?(isOtc?86:83):(isOtc?88:85);
    minEdge=relaxed?(isOtc?22:20):(isOtc?24:22);
  }
  else if(relaxed){minScore=isOtc?82:74;minEdge=isOtc?20:12;}
  else {minScore=isOtc?86:82;minEdge=isOtc?26:22;}
  if (m1OtcPostLossProtection) {
    minScore = Math.max(minScore, 92);
    minEdge = Math.max(minEdge, 26);
  }
  const postLossProtection = options.postLossProtection === true;
  if (postLossProtection && tf === "M1") {
    // Proteção global do perfil após LOSS, sem exigir condição exclusiva do M5.
    // Após espera prolongada, mantém a estrutura reforçada e volta ao piso normal.
    minScore = Math.max(minScore,relaxed?(isOtc?88:86):(isOtc?90:88));
    minEdge = Math.max(minEdge,relaxed?(isOtc?24:22):(isOtc?26:24));
  }
  if (postLossProtection && tf === "M5") { minScore = Math.max(minScore,92); minEdge = Math.max(minEdge,30); }
  const oppositeCandle=candleBias(last)===(direction==="CALL"?-1:1)&&body>=.55;
  const macdAligned=direction==="CALL"?macd>0:macd<0;
  const recoveryValidation=options.recoveryValidation===true;
  const postLossStructureOk = !postLossProtection || (tf === "M5"
    ? trendAligned && confirmOk && macdAligned && !oppositeCandle && trendStrength >= .12
    : trendAligned && confirmOk && macdAligned && !oppositeCandle &&
      trendStrength >= (isOtc?.20:.18) && structure.score >= (isOtc?65:62));
  const reason=!volatilityOk?"low_volatility":
    !postLossStructureOk?"post_loss_confirmation":
    !m1OtcPostLossQualityOk?"m1_otc_post_loss_entry_quality":
    !m5OtcQualityOk?"m5_otc_entry_quality":
    !confirmOk?"higher_timeframe_confirmation":
    !regimeOk?"weak_trend_regime":
    recoveryValidation&&!trendAligned?"ema_stack_not_aligned":
    !recoveryValidation&&!rsiOk?"rsi_out_of_direction_band":
    reversal.blocked?"reversal_guard":
    !recoveryValidation&&structure.blocked?structure.reason:
    tf==="M5"&&(!trendAligned||trendStrength<(relaxed?.04:.10)||!macdAligned||oppositeCandle)?"m5_trend_or_counter_candle":
    !recoveryValidation&&(confidence<minScore||edge<minEdge)?"score_or_edge_below_historical_floor":null;
  if(reason)return {candidate:null,reason,sample:candles.length,score:confidence,edge,
    structureScore:structure.score,reversalRisk:reversal.riskScore,trendStrength,postLossProtection,
    m1OtcPostLossProtection,m1OtcPostLossQualityOk,postLossAlignment:Number(postLossAlignment.toFixed(3)),
    postLossImpulse:Number(postLossImpulse.toFixed(3)),m5OtcNormal,m5OtcQualityOk,recentFlips,
    lastBodyRatio:Number(lastBodyRatio.toFixed(3)),extensionAtr:Number(extensionAtr.toFixed(3))};
  const precisionRank=(confirmOk?35:0)+(trendAligned?25:0)+Math.min(15,trendStrength*10)+
    Math.max(0,1-Math.abs(rsi-(direction==="CALL"?60:40))/22)*10+
    Math.min(8,Math.abs(macd)/atr*4)+body*4+
    ((direction==="CALL"?last.close>prev.high:last.close<prev.low)?3:0);
  return {candidate:{direction,confidence,edge,rsi,trend:direction==="CALL"?"Alta":"Baixa",
    momentum:"OK",confirm:tf==="M5"?"M15 OK":"M5 OK",trendAligned,regimeOk:true,volatilityOk:true,
    sampleCandles:candles.length,structureScore:structure.score,precisionRank,regimeStrength:trendStrength,
    reversalGuard:reversal,reversalRisk:reversal.riskScore,entryQuality:structure,
    trendStrength,qualityScore:confidence+edge+Math.min(20,trendStrength*40)},
    reason:null,sample:candles.length,score:confidence,edge,structureScore:structure.score,
    reversalRisk:reversal.riskScore,trendStrength,postLossProtection,
    m1OtcPostLossProtection,m1OtcPostLossQualityOk,postLossAlignment:Number(postLossAlignment.toFixed(3)),
    postLossImpulse:Number(postLossImpulse.toFixed(3)),m5OtcNormal,m5OtcQualityOk,recentFlips,
    lastBodyRatio:Number(lastBodyRatio.toFixed(3)),extensionAtr:Number(extensionAtr.toFixed(3))};
}
function analyzeM1Candles(rows,boundary=Infinity,options={}) {
  return analyzePriceActionCandles(rows,boundary,260,{...options,timeframe:"M1"});
}
function analyzeM5Candles(rows,boundary=Infinity,options={}) {
  return analyzePriceActionCandles(rows,boundary,260,{...options,timeframe:"M5"});
}
module.exports = Object.freeze({
  MINUTE, DAY, PROFILES, profileKey, saoPauloParts, marketWindow,
  isRestorableOperation, cadenceStep, minimumPublicationLeadMs, hasMinimumPublicationLead,
  nextM1EntryAt, nextM5EntryAt, selectRotatingPair, randomDirection,
  shouldPublish, recordAudit, applyRecoveryResult, updatePostLossQuality, updatePostLossMode, analyzeSignalWindow, analyzePriceActionCandles, analyzeM1Candles, analyzeM5Candles
});
