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
  if (normalized === "WIN" || normalized === "WIN_DIRECT" || normalized === "WIN_G1") {
    state.internalWinStreak = Math.max(0, Number(state.internalWinStreak) || 0) + 1;
  } else {
    state.internalWinStreak = 0;
  }
  // O contrato do finalize() define uma única sequência interna de validação:
  // um WIN (direto ou G1) libera a próxima publicação; LOSS/DRAW mantém a trava.
  if (state.internalWinStreak >= 1) {
    state.recoveryPublicationBlocked = false;
    state.postLossValidationPending = false;
    state.internalWinStreak = 0;
    return { released: true, streak: 1 };
  }
  state.recoveryPublicationBlocked = true;
  state.postLossValidationPending = true;
  return { released: false, streak: state.internalWinStreak };
}

module.exports = Object.freeze({
  MINUTE, DAY, PROFILES, profileKey, saoPauloParts, marketWindow,
  cadenceStep, minimumPublicationLeadMs, hasMinimumPublicationLead,
  nextM1EntryAt, nextM5EntryAt, selectRotatingPair, randomDirection,
  shouldPublish, recordAudit, applyRecoveryResult
});
