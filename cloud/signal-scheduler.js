"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const PROFILES = Object.freeze(["M1:REGULAR","M1:OTC","M5:REGULAR","M5:OTC"]);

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

function applyRecoveryResult(state, result) {
  const normalized = String(result || "").toUpperCase();
  const timeframe = String(state?.prefs?.timeframe || state?.timeframe || "").toUpperCase();
  const requiredWins = timeframe === "M5" ? 1 : 3;
  if (normalized === "WIN" || normalized === "WIN_DIRECT" || normalized === "WIN_G1") {
    state.internalWinStreak = Math.max(0, Number(state.internalWinStreak) || 0) + 1;
  } else {
    state.internalWinStreak = 0;
  }
  // M5: uma única validação interna WIN libera o radar.
  // M1 e perfis sem timeframe explícito preservam a regra anterior de 3 WINs.
  if (state.internalWinStreak >= requiredWins) {
    state.recoveryPublicationBlocked = false;
    state.postLossValidationPending = false;
    state.internalWinStreak = 0;
    return { released: true, streak: requiredWins, requiredWins };
  }
  state.recoveryPublicationBlocked = true;
  state.postLossValidationPending = true;
  return { released: false, streak: state.internalWinStreak, requiredWins };
}

function analyzePriceActionCandles(rows, boundary = Infinity, sampleSize = 30) {
  const size = Math.max(24, Math.min(60, Number(sampleSize) || 30));
  const candles = (Array.isArray(rows) ? rows : [])
    .filter(c => c && c.confirmed === true && Number.isFinite(Number(c.from)) &&
      Number.isFinite(Number(c.to)) && Number(c.to) <= Number(boundary) &&
      [c.open,c.close,c.high,c.low].every(v => Number.isFinite(Number(v))) &&
      Number(c.high) >= Number(c.low) && Number(c.high) >= Math.max(Number(c.open),Number(c.close)) &&
      Number(c.low) <= Math.min(Number(c.open),Number(c.close)))
    .sort((a,b) => Number(a.from) - Number(b.from))
    .slice(-size);
  if (candles.length < size) return { candidate:null, reason:"insufficient_confirmed_candles", sample:candles.length };

  const open = candles.map(c => Number(c.open));
  const close = candles.map(c => Number(c.close));
  const high = candles.map(c => Number(c.high));
  const low = candles.map(c => Number(c.low));
  const mean = values => values.reduce((sum,v)=>sum+v,0)/values.length;
  const ranges = candles.map((c,i) => Math.max(high[i]-low[i],
    Math.abs(high[i]-(i?close[i-1]:open[i])),Math.abs(low[i]-(i?close[i-1]:open[i]))));
  const atr = mean(ranges.slice(-14));
  if (!(atr > 0) || !Number.isFinite(atr)) return { candidate:null, reason:"flat_market", sample:size };

  const ema = (values, period) => {
    const alpha = 2/(period+1);
    return values.reduce((value,current,index) => index===0 ? current : alpha*current+(1-alpha)*value, values[0]);
  };
  const fast = ema(close.slice(-Math.min(18,close.length)), 8);
  const slow = ema(close, 21);
  const recent = close.slice(-10);
  const xMean = (recent.length-1)/2;
  const yMean = mean(recent);
  let covariance=0, variance=0;
  for(let i=0;i<recent.length;i++){covariance+=(i-xMean)*(recent[i]-yMean);variance+=(i-xMean)**2;}
  const slope = variance ? covariance/variance : 0;
  const direction = fast>slow && slope>0 ? "CALL" : fast<slow && slope<0 ? "PUT" : null;
  if(!direction) return {candidate:null,reason:"trend_conflict",sample:size};

  const lastFive = candles.slice(-5);
  const aligned = lastFive.filter(c => direction==="CALL"
    ? Number(c.close)>Number(c.open) : Number(c.close)<Number(c.open)).length;
  const alignment = aligned/5;
  const momentum = direction==="CALL"
    ? (close.at(-1)-close.at(-4))/atr : (close.at(-4)-close.at(-1))/atr;
  const trendStrength = Math.abs(fast-slow)/atr;
  const slopeStrength = Math.abs(slope)*9/atr;

  const last = candles.at(-1), prev = candles.at(-2);
  const body = Math.abs(close.at(-1)-open.at(-1));
  const upperWick = high.at(-1)-Math.max(open.at(-1),close.at(-1));
  const lowerWick = Math.min(open.at(-1),close.at(-1))-low.at(-1);
  const bullishEngulf = close.at(-1)>open.at(-1) && close.at(-2)<open.at(-2) &&
    open.at(-1)<=close.at(-2) && close.at(-1)>=open.at(-2);
  const bearishEngulf = close.at(-1)<open.at(-1) && close.at(-2)>open.at(-2) &&
    open.at(-1)>=close.at(-2) && close.at(-1)<=open.at(-2);
  const rejection = direction==="CALL"
    ? close.at(-1)>open.at(-1) && lowerWick>=Math.max(body*1.35,atr*0.12)
    : close.at(-1)<open.at(-1) && upperWick>=Math.max(body*1.35,atr*0.12);
  const pattern = rejection || (direction==="CALL"?bullishEngulf:bearishEngulf);

  const priorHigh = Math.max(...high.slice(-21,-1));
  const priorLow = Math.min(...low.slice(-21,-1));
  const distanceToBarrier = direction==="CALL" ? (priorHigh-close.at(-1))/atr : (close.at(-1)-priorLow)/atr;
  const breakout = direction==="CALL" ? close.at(-1)>priorHigh+atr*0.08 : close.at(-1)<priorLow-atr*0.08;
  const barrierClear = distanceToBarrier>=0.35 || breakout;

  const trendScore = Math.min(22,12+trendStrength*5);
  const slopeScore = Math.min(12,slopeStrength*8);
  const momentumScore = Math.max(0,Math.min(18,momentum*9));
  const alignmentScore = alignment*15;
  const patternScore = pattern?12:(alignment>=0.8?7:3);
  const structureScore = breakout?14:(distanceToBarrier>=0.8?14:distanceToBarrier>=0.35?9:0);
  const score = Math.min(99,Math.round(trendScore+slopeScore+momentumScore+alignmentScore+patternScore+structureScore));
  if(alignment<0.6) return {candidate:null,reason:"weak_candle_alignment",sample:size,score,alignment};
  if(momentum<0.18) return {candidate:null,reason:"weak_momentum",sample:size,score,alignment};
  if(!barrierClear) return {candidate:null,reason:"near_support_resistance",sample:size,score,alignment};
  if(score<66) return {candidate:null,reason:"price_action_score_below_threshold",sample:size,score,alignment};

  return {
    candidate:{direction,confidence:score,edge:Math.min(45,Math.max(20,Math.round(score-45))),
      trend:direction==="CALL"?"Alta":"Baixa",momentum:"OK",confirm:"OK",
      sampleCandles:size,priceActionPattern:pattern?"rejection_or_engulfing":(breakout?"confirmed_breakout":"trend_continuation")},
    reason:null,sample:size,score,alignment,atr
  };
}

function analyzeM1Candles(rows, boundary = Infinity) {
  return analyzePriceActionCandles(rows,boundary,30);
}

function analyzeM5Candles(rows, boundary = Infinity) {
  return analyzePriceActionCandles(rows,boundary,30);
}

module.exports = Object.freeze({
  MINUTE, DAY, PROFILES, profileKey, saoPauloParts, marketWindow,
  cadenceStep, minimumPublicationLeadMs, hasMinimumPublicationLead,
  nextM1EntryAt, nextM5EntryAt, selectRotatingPair, randomDirection,
  shouldPublish, recordAudit, applyRecoveryResult, analyzePriceActionCandles, analyzeM1Candles, analyzeM5Candles
});
