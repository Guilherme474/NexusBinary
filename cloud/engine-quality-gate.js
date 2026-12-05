"use strict";

// Adaptive publication gate: count-based quality and sequence-pattern guards operate independently.
// Four latest outcomes control the quality score; six latest outcomes detect repeated loss-bearing cycles.
const WINDOW_SIZE = 4;
const PATTERN_WINDOW_SIZE = 6;

function normalizeQualityResult(value) {
  const result = String(value || "").trim().toUpperCase();
  if (result === "LOSS") return "LOSS";
  if (result === "WIN" || result === "WIN_DIRECT" || result === "WIN_G1" || result === "WIN_G2") return "WIN";
  return null;
}

function seedQualityWindow(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map(row => normalizeQualityResult(row?.result || row?.finalResult))
    .filter(Boolean)
    .slice(-PATTERN_WINDOW_SIZE);
}

function detectRepeatedPattern(values) {
  const window = Array.isArray(values) ? values.slice(-PATTERN_WINDOW_SIZE) : [];
  for (const period of [2, 3]) {
    const needed = period * 2;
    if (window.length < needed) continue;
    const cycle = window.slice(-needed);
    const first = cycle.slice(0, period);
    const second = cycle.slice(period);
    if (first.every((value, index) => value === second[index]) && cycle.includes("LOSS")) {
      return { detected: true, period, pattern: first.slice() };
    }
  }
  return { detected: false, period: null, pattern: [] };
}

function updateQualityGate(state, result) {
  const normalized = normalizeQualityResult(result);
  const next = state && typeof state === "object" ? state : {};
  const qualityWindow = Array.isArray(next.qualityWindow) ? next.qualityWindow.slice(-WINDOW_SIZE) : [];
  const patternWindow = Array.isArray(next.qualityPatternWindow)
    ? next.qualityPatternWindow.slice(-PATTERN_WINDOW_SIZE)
    : qualityWindow.slice(-PATTERN_WINDOW_SIZE);

  if (normalized) {
    qualityWindow.push(normalized);
    patternWindow.push(normalized);
  }
  next.qualityWindow = qualityWindow.slice(-WINDOW_SIZE);
  next.qualityPatternWindow = patternWindow.slice(-PATTERN_WINDOW_SIZE);

  const decisionWindow = next.qualityWindow;
  const wins = decisionWindow.filter(value => value === "WIN").length;
  const losses = decisionWindow.filter(value => value === "LOSS").length;
  const repeatedPattern = detectRepeatedPattern(next.qualityPatternWindow);

  let paused = next.qualityPaused === true || next.recoveryPublicationBlocked === true;
  if (decisionWindow.length === WINDOW_SIZE) {
    // Either a tie/LOSS majority or a repeated cycle containing LOSS pauses.
    paused = losses >= wins || repeatedPattern.detected;
  }
  next.qualityPaused = paused;
  next.recoveryPublicationBlocked = paused;
  return {
    paused,
    window: decisionWindow.slice(),
    patternWindow: next.qualityPatternWindow.slice(),
    wins,
    losses,
    evaluated: decisionWindow.length === WINDOW_SIZE,
    repeatedPattern
  };
}

module.exports = { WINDOW_SIZE, PATTERN_WINDOW_SIZE, normalizeQualityResult, seedQualityWindow, detectRepeatedPattern, updateQualityGate };
