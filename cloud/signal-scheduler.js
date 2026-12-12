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

function analyzeM1Candles(rows, boundary = Infinity) {
  const candles = (Array.isArray(rows) ? rows : [])
    .filter(c => c && c.confirmed === true && Number(c.to) <= Number(boundary) &&
      [c.open,c.close,c.high,c.low].every(v => Number.isFinite(Number(v))) &&
      Number(c.high) >= Number(c.low))
    .sort((a,b) => Number(a.from) - Number(b.from))
    .slice(-30);
  if (candles.length < 30) return { candidate:null, reason:"insufficient_confirmed_candles", sample:candles.length };

  const closes = candles.map(c => Number(c.close));
  const ranges = candles.map(c => Math.max(Number(c.high)-Number(c.low), Math.abs(Number(c.close)-Number(c.open))));
  const avgRange = ranges.reduce((sum,v)=>sum+v,0)/ranges.length;
  if (!(avgRange > 0)) return { candidate:null, reason:"flat_market", sample:30 };

  const mean = values => values.reduce((sum,v)=>sum+v,0)/values.length;
  const fast = mean(closes.slice(-7));
  const slow = mean(closes.slice(-18));
  const slope = (closes[29]-closes[0])/29;
  const direction = fast > slow && slope > 0 ? "CALL" : fast < slow && slope < 0 ? "PUT" : null;
  if (!direction) return { candidate:null, reason:"trend_conflict", sample:30 };

  const lastSix = candles.slice(-6);
  const aligned = lastSix.filter(c => direction === "CALL"
    ? Number(c.close) > Number(c.open)
    : Number(c.close) < Number(c.open)).length;
  const alignment = aligned / 6;
  const impulse = direction === "CALL"
    ? closes[29]-closes[26]
    : closes[26]-closes[29];
  const trendStrength = Math.abs(fast-slow)/avgRange;
  const slopeStrength = Math.abs(slope)/avgRange;
  const score = Math.min(99, Math.round(50 +
    Math.min(15,trendStrength*10) +
    Math.min(15,slopeStrength*20) +
    alignment*20));
  if (alignment < 4/6 || impulse/avgRange < 0.18 || score < 85) {
    return { candidate:null, reason:"score_below_85_or_weak_confirmation", sample:30, score, alignment };
  }
  const edge = Math.min(45,Math.round(20+(trendStrength+slopeStrength)*10));
  return {
    candidate:{direction,confidence:score,edge,trend:direction==="CALL"?"Alta":"Baixa",
      momentum:"OK",confirm:"OK",sampleCandles:30},
    reason:null,sample:30,score,alignment
  };
}

function analyzeM5Candles(rows, boundary = Infinity) {
  const candles = (Array.isArray(rows) ? rows : [])
    .filter(c => c && c.confirmed === true && Number(c.to) <= Number(boundary) &&
      [c.open,c.close,c.high,c.low].every(v => Number.isFinite(Number(v))) &&
      Number(c.high) >= Number(c.low))
    .sort((a,b) => Number(a.from) - Number(b.from))
    .slice(-20);
  if (candles.length < 20) return { candidate: null, reason: "insufficient_confirmed_candles", sample: candles.length };

  const closes = candles.map(c => Number(c.close));
  const ranges = candles.map(c => Math.max(Number(c.high)-Number(c.low), Math.abs(Number(c.close)-Number(c.open))));
  const avgRange = ranges.reduce((sum,v)=>sum+v,0)/ranges.length;
  if (!(avgRange > 0)) return { candidate: null, reason: "flat_market", sample: 20 };

  const mean = values => values.reduce((sum,v)=>sum+v,0)/values.length;
  const fast = mean(closes.slice(-5));
  const slow = mean(closes.slice(-12));
  const slope = (closes[19]-closes[0])/19;
  const direction = fast > slow && slope > 0 ? "CALL" : fast < slow && slope < 0 ? "PUT" : null;
  if (!direction) return { candidate: null, reason: "trend_conflict", sample: 20 };

  const lastFive = candles.slice(-5);
  const aligned = lastFive.filter(c => direction === "CALL"
    ? Number(c.close) > Number(c.open)
    : Number(c.close) < Number(c.open)).length;
  const alignment = aligned / 5;
  const impulse = direction === "CALL"
    ? closes[19]-closes[16]
    : closes[16]-closes[19];
  const trendStrength = Math.abs(fast-slow)/avgRange;
  const slopeStrength = Math.abs(slope)/avgRange;
  const score = Math.min(99, Math.round(50 +
    Math.min(15,trendStrength*10) +
    Math.min(15,slopeStrength*20) +
    alignment*20));
  if (alignment < 0.6 || impulse/avgRange < 0.2 || score < 85) {
    return { candidate: null, reason: "score_below_85_or_weak_momentum_or_confirmation", sample: 20, score, alignment };
  }
  const edge = Math.min(45,Math.round(20+(trendStrength+slopeStrength)*10));
  return {
    candidate: { direction, confidence: score, edge, trend: direction === "CALL" ? "Alta" : "Baixa",
      momentum: "OK", confirm: "OK", sampleCandles: 20 },
    reason: null, sample: 20, score, alignment
  };
}

module.exports = Object.freeze({
  MINUTE, DAY, PROFILES, profileKey, saoPauloParts, marketWindow,
  cadenceStep, minimumPublicationLeadMs, hasMinimumPublicationLead,
  nextM1EntryAt, nextM5EntryAt, selectRotatingPair, randomDirection,
  shouldPublish, recordAudit, applyRecoveryResult, analyzeM1Candles, analyzeM5Candles
});
