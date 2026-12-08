"use strict";

// NEXUS Trial Guard
// Camada complementar ao ledger nativo do server.js. Ela não concede acesso;
// apenas impede reuso suspeito antes de o endpoint oficial validar/ativar o teste.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const GUARD_FILE = path.join(DATA_DIR, "nexus-trial-abuse-ledger.json");
const LEGACY_TRIAL_FILE = path.join(DATA_DIR, "nexus-device-trials.json");
const STRICT_RISK_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;
const COARSE_RISK_WINDOW_MS = 180 * 24 * 60 * 60 * 1000;
const COARSE_UID_LIMIT = 2;

function freshLedger() {
  return { version: 1, uids: {}, devices: {}, publicKeys: {}, strictRisk: {}, coarseRisk: {}, updatedAt: 0 };
}

let ledger = freshLedger();
try {
  if (fs.existsSync(GUARD_FILE)) {
    const raw = JSON.parse(fs.readFileSync(GUARD_FILE, "utf8"));
    if (raw && typeof raw === "object") ledger = { ...freshLedger(), ...raw };
  }
} catch (err) {
  console.error("NEXUS TRIAL GUARD load:", err.message);
}

function salt() {
  return String(process.env.NEXUS_DEVICE_SALT || "nexus-device-v1");
}
function hash(kind, value) {
  return crypto.createHash("sha256").update(`${salt()}|trial-guard|${kind}|${String(value || "")}`).digest("hex");
}
function legacyDeviceHash(value) {
  return crypto.createHash("sha256").update(`${salt()}|${String(value || "")}`).digest("hex");
}
function persist() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    ledger.updatedAt = Date.now();
    const tmp = GUARD_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2));
    fs.renameSync(tmp, GUARD_FILE);
  } catch (err) {
    console.error("NEXUS TRIAL GUARD save:", err.message);
  }
}
function tokenPayload(req) {
  try {
    const auth = String(req.headers.authorization || "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const part = token.split(".")[1];
    if (!part) return null;
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch (_) { return null; }
}
function clientIp(req) {
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map(x => x.trim()).filter(Boolean);
  if (xff.length) return xff[xff.length - 1].replace(/^::ffff:/, "");
  return String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
}
function coarseIp(ip) {
  const value = String(ip || "").toLowerCase();
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) {
    const p = value.split(".");
    return `${p[0]}.${p[1]}.${p[2]}.0/24`;
  }
  if (value.includes(":")) {
    const p = value.split(":").filter(Boolean);
    return `${p.slice(0, 4).join(":")}::/64`;
  }
  return value;
}
function cleanHeader(value, max = 512) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, max);
}
function riskKeys(req) {
  const ip = clientIp(req);
  const ua = cleanHeader(req.headers["user-agent"]);
  const lang = cleanHeader(req.headers["accept-language"], 128);
  const chUa = cleanHeader(req.headers["sec-ch-ua"], 256);
  const platform = cleanHeader(req.headers["sec-ch-ua-platform"], 64);
  const mobile = cleanHeader(req.headers["sec-ch-ua-mobile"], 16);
  const client = `${ua}|${lang}|${chUa}|${platform}|${mobile}`;
  return {
    strict: hash("strict-risk", `${ip}|${client}`),
    coarse: hash("coarse-risk", `${coarseIp(ip)}|${ua}|${platform}|${mobile}|${lang}`)
  };
}
function uniquePush(arr, value, max = 8) {
  const out = Array.isArray(arr) ? arr.filter(Boolean) : [];
  if (!out.includes(value)) out.push(value);
  return out.slice(-max);
}
function securityLog(event, req, extra = {}) {
  console.warn(JSON.stringify({
    level: "security",
    event,
    at: Date.now(),
    path: req.path || req.url || null,
    ...extra
  }));
}
function recent(rec, windowMs) {
  const at = Number(rec?.lastConsumedAt || rec?.consumedAt || 0);
  return at > 0 && Date.now() - at <= windowMs;
}

// Aproveita os testes já registrados antes deste reforço para não começar do zero
// em UID e chave pública. Dados crus não são copiados para o novo ledger.
(function bootstrapLegacyTrials() {
  try {
    if (!fs.existsSync(LEGACY_TRIAL_FILE)) return;
    const legacy = JSON.parse(fs.readFileSync(LEGACY_TRIAL_FILE, "utf8"));
    let changed = false;
    for (const rec of Object.values(legacy || {})) {
      if (!rec || (!rec.startedAt && !rec.trialConsumedAt)) continue;
      const consumedAt = Number(rec.trialConsumedAt || rec.startedAt || Date.now());
      if (rec.uid) {
        const uidHash = hash("uid", rec.uid);
        if (!ledger.uids[uidHash]) { ledger.uids[uidHash] = { consumedAt }; changed = true; }
      }
      if (rec.publicKey) {
        const keyHash = hash("public-key", String(rec.publicKey).replace(/\s+/g, ""));
        if (!ledger.publicKeys[keyHash]) { ledger.publicKeys[keyHash] = { consumedAt }; changed = true; }
      }
      if (rec.deviceFingerprint) {
        const fp = String(rec.deviceFingerprint);
        if (!ledger.devices[fp]) { ledger.devices[fp] = { consumedAt }; changed = true; }
      }
    }
    if (changed) persist();
  } catch (err) {
    console.error("NEXUS TRIAL GUARD legacy bootstrap:", err.message);
  }
})();

function trialGuard(req, res, next) {
  const payload = tokenPayload(req);
  const uid = String(payload?.sub || "");
  const deviceId = String(req.body?.deviceId || "").trim();
  const publicKey = String(req.body?.publicKey || "").replace(/\s+/g, "");
  if (!uid || !deviceId || !publicKey) return next(); // endpoint oficial ainda fará a validação final

  const uidHash = hash("uid", uid);
  const deviceFp = legacyDeviceHash(deviceId);
  const publicKeyHash = hash("public-key", publicKey);
  const risk = riskKeys(req);

  if (ledger.uids[uidHash]) {
    securityLog("trial_guard_uid_reuse", req, { uidHash: uidHash.slice(0, 12) });
    return res.status(409).json({ ok: false, error: "trial_already_used_account" });
  }
  if (ledger.devices[deviceFp]) {
    securityLog("trial_guard_device_reuse", req, { uidHash: uidHash.slice(0, 12) });
    return res.status(409).json({ ok: false, error: "trial_already_used" });
  }
  if (ledger.publicKeys[publicKeyHash]) {
    securityLog("trial_guard_key_reuse", req, { uidHash: uidHash.slice(0, 12) });
    return res.status(409).json({ ok: false, error: "trial_already_used_device" });
  }

  const strictRec = ledger.strictRisk[risk.strict];
  if (strictRec && recent(strictRec, STRICT_RISK_WINDOW_MS) && !Array.isArray(strictRec.uidHashes)) {
    securityLog("trial_guard_strict_risk", req, { uidHash: uidHash.slice(0, 12) });
    return res.status(409).json({ ok: false, error: "trial_repeat_detected" });
  }
  if (strictRec && recent(strictRec, STRICT_RISK_WINDOW_MS)) {
    const prior = Array.isArray(strictRec.uidHashes) ? strictRec.uidHashes : [];
    if (prior.length && !prior.includes(uidHash)) {
      securityLog("trial_guard_strict_risk", req, { uidHash: uidHash.slice(0, 12) });
      return res.status(409).json({ ok: false, error: "trial_repeat_detected" });
    }
  }

  const coarseRec = ledger.coarseRisk[risk.coarse];
  if (coarseRec && recent(coarseRec, COARSE_RISK_WINDOW_MS)) {
    const prior = Array.isArray(coarseRec.uidHashes) ? coarseRec.uidHashes : [];
    const distinctPrior = new Set(prior.filter(Boolean));
    if (!distinctPrior.has(uidHash) && distinctPrior.size >= COARSE_UID_LIMIT) {
      securityLog("trial_guard_coarse_risk", req, { uidHash: uidHash.slice(0, 12), priorAccounts: distinctPrior.size });
      return res.status(409).json({ ok: false, error: "trial_abuse_detected" });
    }
  }

  const originalJson = res.json.bind(res);
  res.json = function(payloadOut) {
    try {
      if (res.statusCode >= 200 && res.statusCode < 300 && payloadOut?.ok === true) {
        const t = Date.now();
        ledger.uids[uidHash] = { consumedAt: t };
        ledger.devices[deviceFp] = { consumedAt: t };
        ledger.publicKeys[publicKeyHash] = { consumedAt: t };

        const s = ledger.strictRisk[risk.strict] || {};
        ledger.strictRisk[risk.strict] = {
          firstConsumedAt: Number(s.firstConsumedAt || t),
          lastConsumedAt: t,
          uidHashes: uniquePush(s.uidHashes, uidHash, 8)
        };

        const c = ledger.coarseRisk[risk.coarse] || {};
        ledger.coarseRisk[risk.coarse] = {
          firstConsumedAt: Number(c.firstConsumedAt || t),
          lastConsumedAt: t,
          uidHashes: uniquePush(c.uidHashes, uidHash, 12)
        };
        persist();
        securityLog("trial_guard_consumed", req, { uidHash: uidHash.slice(0, 12) });
      }
    } catch (err) {
      console.error("NEXUS TRIAL GUARD record:", err.message);
    }
    return originalJson(payloadOut);
  };
  next();
}

const originalPost = express.application.post;
express.application.post = function(routePath, ...handlers) {
  if (routePath === "/web-api/access/trial/activate" || routePath === "/api/access/trial/activate") {
    return originalPost.call(this, routePath, trialGuard, ...handlers);
  }
  return originalPost.call(this, routePath, ...handlers);
};

