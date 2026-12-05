"use strict";

// Adaptive, per-engine risk model. Deterministic and explainable; no external AI/API dependency.
const MAX_OUTCOMES = 12;
function normResult(value) {
  const v = String(value || "").toUpperCase();
  if (v === "LOSS") return "LOSS";
  if (["WIN","WIN_DIRECT","WIN_G1","WIN_G2"].includes(v)) return "WIN";
  return null;
}
function updateLearningState(state, result) {
  const next = state && typeof state === "object" ? state : {};
  const normalized = normResult(result);
  const outcomes = Array.isArray(next.outcomes) ? next.outcomes.slice(-MAX_OUTCOMES) : [];
  if (normalized) outcomes.push(normalized);
  next.outcomes = outcomes.slice(-MAX_OUTCOMES);
  next.samples = Number(next.samples || 0) + (normalized ? 1 : 0);
  next.updatedAt = Date.now();
  next.winRate = outcomes.length ? Number((outcomes.filter(x => x === "WIN").length / outcomes.length).toFixed(4)) : null;
  let streak = 0;
  for (let i = outcomes.length - 1; i >= 0 && outcomes[i] === "LOSS"; i--) streak++;
  next.lossStreak = streak;
  return next;
}
function seedLearningState(rows) {
  let state = {};
  for (const row of (Array.isArray(rows) ? rows : [])) {
    state = updateLearningState(state, row?.result || row?.finalResult);
  }
  return state;
}
function evaluateSignalRisk({ candles, direction, learning, timeframe = "M1" } = {}) {
  const rows = (Array.isArray(candles) ? candles : []).filter(c =>
    c && Number.isFinite(Number(c.open)) && Number.isFinite(Number(c.close)) &&
    Number.isFinite(Number(c.high)) && Number.isFinite(Number(c.low))
  ).slice(-30);
  const minRows = String(timeframe).toUpperCase() === "M5" ? 20 : 20;
  if (rows.length < minRows) {
    return { score: 0, blocked: false, ready: false, reasons: ["insufficient_candle_sample"], samples: rows.length };
  }
  const dir = String(direction || "").toUpperCase();
  const bodies = rows.map(c => Number(c.close) - Number(c.open));
  const ranges = rows.map(c => Math.max(0, Number(c.high) - Number(c.low)));
  const totalRange = ranges.reduce((a,b)=>a+b,0);
  const netMove = Number(rows.at(-1).close) - Number(rows[0].open);
  const directionalEfficiency = totalRange > 0 ? Math.abs(netMove) / totalRange : 0;
  const aligned = bodies.filter(v => dir === "CALL" ? v > 0 : dir === "PUT" ? v < 0 : false).length;
  const alignment = aligned / rows.length;
  const last = rows.slice(-5);
  const prior = rows.slice(-20,-5);
  const mean = xs => xs.length ? xs.reduce((a,b)=>a+b,0)/xs.length : 0;
  const recentVol = mean(last.map(c=>Math.max(0,Number(c.high)-Number(c.low))));
  const baseVol = mean(prior.map(c=>Math.max(0,Number(c.high)-Number(c.low))));
  const volatilityRatio = baseVol > 0 ? recentVol/baseVol : 1;
  const reasons = [];
  let score = 0;
  if (alignment < 0.45) { score += 24; reasons.push("weak_directional_alignment"); }
  if (directionalEfficiency < 0.12) { score += 20; reasons.push("choppy_price_action"); }
  if (volatilityRatio > 2.2) { score += 24; reasons.push("volatility_spike"); }
  else if (volatilityRatio < 0.35) { score += 12; reasons.push("compressed_volatility"); }
  const trendOpposes = (dir === "CALL" && netMove < 0) || (dir === "PUT" && netMove > 0);
  if (trendOpposes && directionalEfficiency > 0.18) { score += 28; reasons.push("trend_conflict"); }

  const outcomes = Array.isArray(learning?.outcomes) ? learning.outcomes.slice(-MAX_OUTCOMES) : [];
  if (outcomes.length >= 6) {
    const wins = outcomes.filter(x=>x==="WIN").length;
    const winRate = wins/outcomes.length;
    if (winRate < 0.42) { score += 22; reasons.push("engine_win_rate_deteriorating"); }
    else if (winRate < 0.50) { score += 10; reasons.push("engine_win_rate_soft"); }
  }
  const lossStreak = Number(learning?.lossStreak || 0);
  if (lossStreak >= 2) { score += Math.min(24, lossStreak*8); reasons.push("loss_streak"); }

  score = Math.max(0, Math.min(100, score));
  return {
    score, blocked: score >= 72, ready: true, reasons, samples: rows.length,
    alignment: Number(alignment.toFixed(3)),
    directionalEfficiency: Number(directionalEfficiency.toFixed(3)),
    volatilityRatio: Number(volatilityRatio.toFixed(3)),
    trendOpposes, winRate: learning?.winRate ?? null, lossStreak
  };
}
module.exports = { MAX_OUTCOMES, updateLearningState, seedLearningState, evaluateSignalRisk };
