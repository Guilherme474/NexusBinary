"use strict";

// Adaptive publication gate: compare the four most recent completed signals
// for one engine profile. Internal validations count, but are never published.
const WINDOW_SIZE = 4;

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
    .slice(0, WINDOW_SIZE);
}

function updateQualityGate(state, result) {
  const normalized = normalizeQualityResult(result);
  const next = state && typeof state === "object" ? state : {};
  const window = Array.isArray(next.qualityWindow) ? next.qualityWindow.slice(-WINDOW_SIZE) : [];
  if (normalized) window.push(normalized);
  next.qualityWindow = window.slice(-WINDOW_SIZE);

  let paused = next.qualityPaused === true || next.recoveryPublicationBlocked === true;
  if (next.qualityWindow.length === WINDOW_SIZE) {
    const wins = next.qualityWindow.filter(value => value === "WIN").length;
    const losses = next.qualityWindow.filter(value => value === "LOSS").length;
    if (losses > wins) paused = true;
    else if (wins > losses) paused = false;
    // A 2 x 2 tie preserves the current state; it cannot unlock a paused engine.
  }
  next.qualityPaused = paused;
  // Keep the legacy field synchronized while older call sites are migrated.
  next.recoveryPublicationBlocked = paused;
  return { paused, window: next.qualityWindow.slice(), wins: next.qualityWindow.filter(x => x === "WIN").length,
    losses: next.qualityWindow.filter(x => x === "LOSS").length, evaluated: next.qualityWindow.length === WINDOW_SIZE };
}

module.exports = { WINDOW_SIZE, normalizeQualityResult, seedQualityWindow, updateQualityGate };
