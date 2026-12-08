"use strict";

// NEXUS v6.7.46 — vínculo persistente 1 dispositivo -> 1 conta Firebase.
// Carregado antes do server.js para adicionar apenas /api/account/device/bind,
// sem alterar o motor de sinais.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const ACCOUNT_LEDGER_FILE = path.join(DATA_DIR, "nexus-device-accounts.json");
let accountBindings = {};
let firebaseCertCache = { expiresAt: 0, certs: {} };

try {
  if (fs.existsSync(ACCOUNT_LEDGER_FILE)) {
    const raw = JSON.parse(fs.readFileSync(ACCOUNT_LEDGER_FILE, "utf8"));
    if (raw && typeof raw === "object") accountBindings = raw;
  }
} catch (err) {
  console.error("NEXUS ACCOUNT BIND load:", err.message);
}

function persistBindings() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = ACCOUNT_LEDGER_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(accountBindings, null, 2));
  fs.renameSync(tmp, ACCOUNT_LEDGER_FILE);
}

function deviceHash(value) {
  const salt = String(process.env.NEXUS_DEVICE_SALT || "nexus-device-v1");
  return crypto.createHash("sha256").update(salt + "|" + String(value || "")).digest("hex");
}

function readFirebaseProjectId() {
  try {
    const raw = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
    const b64 = String(process.env.FIREBASE_SERVICE_ACCOUNT_B64 || "").trim();
    const sa = raw ? JSON.parse(raw) : b64 ? JSON.parse(Buffer.from(b64, "base64").toString("utf8")) : null;
    return String(sa?.project_id || "nexus-binary").trim();
  } catch (_) {
    return "nexus-binary";
  }
}

function b64urlJson(part) {
  const normalized = String(part || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = "=".repeat((4 - normalized.length % 4) % 4);
  return JSON.parse(Buffer.from(normalized + pad, "base64").toString("utf8"));
}

function httpsGetJson(urlString) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    https.get({ hostname: url.hostname, path: url.pathname + url.search }, res => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`HTTP ${res.statusCode}`));
        try { resolve({ json: JSON.parse(data), headers: res.headers }); }
        catch (e) { reject(e); }
      });
    }).on("error", reject);
  });
}

async function firebasePublicCerts() {
  if (Date.now() < firebaseCertCache.expiresAt && Object.keys(firebaseCertCache.certs).length) return firebaseCertCache.certs;
  const result = await httpsGetJson("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com");
  let maxAge = 3600;
  const cc = String(result.headers["cache-control"] || "");
  const m = cc.match(/max-age=(\d+)/i);
  if (m) maxAge = Math.max(60, Number(m[1]) || 3600);
  firebaseCertCache = { certs: result.json || {}, expiresAt: Date.now() + maxAge * 1000 };
  return firebaseCertCache.certs;
}

async function verifyFirebaseIdToken(token) {
  const projectId = readFirebaseProjectId();
  if (!projectId) throw new Error("firebase_project_missing");
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("invalid_token");
  const header = b64urlJson(parts[0]);
  const payload = b64urlJson(parts[1]);
  const nowSec = Math.floor(Date.now() / 1000);
  if (header.alg !== "RS256" || !header.kid) throw new Error("invalid_header");
  if (payload.aud !== projectId) throw new Error("invalid_aud");
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error("invalid_iss");
  if (!payload.sub || typeof payload.sub !== "string") throw new Error("invalid_sub");
  if (Number(payload.exp || 0) <= nowSec) throw new Error("expired_token");
  if (Number(payload.iat || 0) > nowSec + 60) throw new Error("invalid_iat");

  const certs = await firebasePublicCerts();
  const cert = certs[header.kid];
  if (!cert) throw new Error("unknown_kid");
  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  const sig = parts[2].replace(/-/g, "+").replace(/_/g, "/");
  const pad = "=".repeat((4 - sig.length % 4) % 4);
  if (!verifier.verify(cert, Buffer.from(sig + pad, "base64"))) throw new Error("bad_signature");
  return payload;
}

function installAccountBindRoute(app) {
  app.post("/api/account/device/bind", async (req, res) => {
    try {
      const auth = String(req.headers.authorization || "");
      const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (!token) return res.status(401).json({ ok:false, error:"firebase_token_required" });

      let user;
      try { user = await verifyFirebaseIdToken(token); }
      catch (_) { return res.status(401).json({ ok:false, error:"invalid_firebase_token" }); }

      const deviceId = String(req.body?.deviceId || "").trim();
      const publicKey = String(req.body?.publicKey || "").replace(/\s+/g, "");
      if (!deviceId || deviceId.length < 8 || deviceId.length > 256 || !publicKey) {
        return res.status(400).json({ ok:false, error:"invalid_device" });
      }

      const fp = deviceHash(deviceId);
      const existing = accountBindings[fp];
      if (existing?.uid && String(existing.uid) !== String(user.sub)) {
        return res.status(409).json({ ok:false, error:"secondary_account_not_allowed" });
      }

      const nowMs = Date.now();
      accountBindings[fp] = {
        uid: String(user.sub),
        deviceFingerprint: fp,
        publicKeyHash: crypto.createHash("sha256").update(publicKey).digest("hex"),
        firstBoundAt: Number(existing?.firstBoundAt || nowMs),
        lastSeenAt: nowMs
      };
      persistBindings();
      res.set("Cache-Control", "no-store");
      return res.json({ ok:true, deviceFingerprint:fp });
    } catch (err) {
      console.error("NEXUS ACCOUNT BIND:", err.message);
      return res.status(500).json({ ok:false, error:"device_bind_failed" });
    }
  });
}

// Injeta a rota no mesmo app Express criado pelo server.js. A instalação ocorre
// imediatamente antes do listen(), depois do express.json() e do apiAuth.
const expressPath = require.resolve("express");
const originalExpress = require(expressPath);
function wrappedExpress(...args) {
  const app = originalExpress(...args);
  const originalListen = app.listen.bind(app);
  let installed = false;
  app.listen = (...listenArgs) => {
    if (!installed) {
      installed = true;
      installAccountBindRoute(app);
    }
    return originalListen(...listenArgs);
  };
  return app;
}
Object.assign(wrappedExpress, originalExpress);
require.cache[expressPath].exports = wrappedExpress;
