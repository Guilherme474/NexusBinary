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
function analyzePriceActionCandles(rows, boundary = Infinity, sampleSize = 80, options = {}) {
  const tf = String(options.timeframe || "M1").toUpperCase() === "M5" ? "M5" : "M1";
  const isOtc = options.isOtc === true;
  const minimum = tf === "M5" ? 80 : 80;
  const candles = (Array.isArray(rows) ? rows : [])
    .filter(c => c && c.confirmed !== false && Number.isFinite(Number(c.from)) &&
      Number.isFinite(Number(c.to)) && Number(c.to) <= Number(boundary) &&
      [c.open,c.close,c.high,c.low].every(v => Number.isFinite(Number(v))) &&
      Number(c.high) >= Number(c.low) && Number(c.high) >= Math.max(Number(c.open),Number(c.close)) &&
      Number(c.low) <= Math.min(Number(c.open),Number(c.close)))
    .sort((a,b) => Number(a.from) - Number(b.from)).slice(-Math.max(minimum, sampleSize));
  if (candles.length < minimum) return {candidate:null,reason:"insufficient_confirmed_candles",sample:candles.length};
  const closes=candles.map(c=>Number(c.close)), last=candles.at(-1), prev=candles.at(-2);
  const e9=emaLast(closes,9),e21=emaLast(closes,21),e50=emaLast(closes,50),e200=emaLast(closes,200);
  const rsi=rsiLast(closes,14),macd=macdHistogram(closes);
  const atrs=atrSeries(candles,14).filter(Number.isFinite),atr=atrs.at(-1);
  const recentAtr=atrs.slice(-30),atrAvg=recentAtr.length?recentAtr.reduce((a,b)=>a+b,0)/recentAtr.length:null;
  if (![e9,e21,e50,e200,rsi,macd,atr].every(Number.isFinite) || !(atr>0))
    return {candidate:null,reason:"indicator_warmup",sample:candles.length};
  const confirmRows = Array.isArray(options.confirmationRows) ? options.confirmationRows : [];
  const confirmCandles = tf==="M5"
    ? aggregateForConfirmation(confirmRows,15*60_000,Number(boundary))
    : confirmRows.filter(c=>Number(c.to)<=Number(boundary)).slice(-90);
  const confirmCloses=confirmCandles.map(c=>Number(c.close)).filter(Number.isFinite);
  const ce9=emaLast(confirmCloses,9),ce21=emaLast(confirmCloses,21),crsi=rsiLast(confirmCloses,14);
  const confirmUp=ce9!==null&&ce21!==null&&ce9>ce21&&(crsi===null||crsi>=48);
  const confirmDown=ce9!==null&&ce21!==null&&ce9<ce21&&(crsi===null||crsi<=52);
  let call=0,put=0;
  if(e9>e21)call+=18;if(e9<e21)put+=18;
  if(last.close>e50)call+=13;if(last.close<e50)put+=13;
  if(last.close>e200)call+=9;if(last.close<e200)put+=9;
  if(rsi>=52&&rsi<=70)call+=13;if(rsi>=30&&rsi<=48)put+=13;
  if(macd>0)call+=12;if(macd<0)put+=12;
  const range=Math.max(Number(last.high)-Number(last.low),1e-10);
  const body=Math.abs(Number(last.close)-Number(last.open))/range;
  if(last.close>last.open&&body>=.34)call+=8;
  if(last.close<last.open&&body>=.34)put+=8;
  if(last.close>prev.high)call+=8;if(last.close<prev.low)put+=8;
  if(confirmUp)call+=19;if(confirmDown)put+=19;
  const direction=call>put?"CALL":put>call?"PUT":null;
  const confidence=Math.max(call,put),edge=Math.abs(call-put);
  if(!direction)return {candidate:null,reason:"direction_score_tie",sample:candles.length,score:confidence};
  const confirmed=direction==="CALL"?confirmUp:confirmDown;
  const emaSpread=Math.abs(e9-e21)/atr;
  const volatilityFloor=isOtc?.72:.62;
  const volatilityOk=atrAvg===null||atr>=atrAvg*volatilityFloor;
  const regimeOk=emaSpread>=.18&&confirmed;
  const rsiOk=direction==="CALL"?rsi>=50&&rsi<=72:rsi>=28&&rsi<=50;
  const reversal = direction==="CALL"
    ? (last.close<last.open&&body>=.58)||(rsi>=72)||(last.close<e9&&macd<=0)
    : (last.close>last.open&&body>=.58)||(rsi<=28)||(last.close>e9&&macd>=0);
  const recent=candles.slice(-16), biases=recent.slice(-12).map(c=>Math.sign(Number(c.close)-Number(c.open))).filter(Boolean);
  let flips=0;for(let i=1;i<biases.length;i++)if(biases[i]!==biases[i-1])flips++;
  const adverseWick=direction==="CALL"
    ? (Number(last.high)-Math.max(Number(last.open),Number(last.close)))/range
    : (Math.min(Number(last.open),Number(last.close))-Number(last.low))/range;
  const extension=Math.abs(Number(last.close)-e9)/atr;
  const floor=tf==="M5"?(isOtc?56:53):(isOtc?59:56);
  const structureScore=(Number(last.close)!==Number(last.open)?18:0)+(body>=.48?16:body>=.30?9:0)+
    (flips<=3?16:flips<=5?8:0)+(adverseWick<=.28?9:adverseWick<=.42?4:0)+(extension<=1.35?5:0)+
    (emaSpread>=.22?18:emaSpread>=.12?11:0);
  const blockedReason=!volatilityOk?"low_volatility":!regimeOk?"higher_timeframe_or_trend_conflict":
    !rsiOk?"rsi_out_of_direction_band":reversal?"reversal_guard":
    (flips>=7&&emaSpread<.20)?"sideways_chop":extension>=2.15?"late_entry_extension":
    adverseWick>.55?"adverse_rejection":structureScore<floor?"entry_structure_below_floor":
    confidence<58||edge<18?"directional_score_below_threshold":null;
  if(blockedReason)return {candidate:null,reason:blockedReason,sample:candles.length,score:confidence,edge,structureScore};
  return {candidate:{direction,confidence,edge,rsi,trend:direction==="CALL"?"Alta":"Baixa",
    momentum:"OK",confirm:"OK",trendAligned:true,regimeOk:true,volatilityOk:true,
    sampleCandles:candles.length,structureScore,precisionRank:structureScore},
    reason:null,sample:candles.length,score:confidence,edge,structureScore};
}
function analyzeM1Candles(rows,boundary=Infinity,options={}) {
  return analyzePriceActionCandles(rows,boundary,80,{...options,timeframe:"M1"});
}
function analyzeM5Candles(rows,boundary=Infinity,options={}) {
  return analyzePriceActionCandles(rows,boundary,80,{...options,timeframe:"M5"});
}
module.exports = Object.freeze({
  MINUTE, DAY, PROFILES, profileKey, saoPauloParts, marketWindow,
  cadenceStep, minimumPublicationLeadMs, hasMinimumPublicationLead,
  nextM1EntryAt, nextM5EntryAt, selectRotatingPair, randomDirection,
  shouldPublish, recordAudit, applyRecoveryResult, analyzePriceActionCandles, analyzeM1Candles, analyzeM5Candles
});
