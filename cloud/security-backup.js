"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const BACKUP_DIR = path.join(DATA_DIR, "security-backups");
const RETENTION_DAYS = Math.max(3, Math.min(30, Number(process.env.NEXUS_BACKUP_RETENTION_DAYS) || 14));
const INTERVAL_MS = Math.max(60 * 60 * 1000, Number(process.env.NEXUS_BACKUP_INTERVAL_MS) || 6 * 60 * 60 * 1000);

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function safeFiles() {
  const out = [];
  if (!fs.existsSync(DATA_DIR)) return out;
  for (const name of fs.readdirSync(DATA_DIR)) {
    const full = path.join(DATA_DIR, name);
    if (name === "security-backups") continue;
    try {
      const st = fs.statSync(full);
      if (st.isFile() && /\.json$/i.test(name)) out.push(full);
    } catch (_) {}
  }
  const history = path.join(DATA_DIR, "history-daily");
  if (fs.existsSync(history)) {
    for (const name of fs.readdirSync(history)) {
      if (/\.json$/i.test(name)) out.push(path.join(history, name));
    }
  }
  return out;
}

function snapshot() {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const target = path.join(BACKUP_DIR, stamp);
    fs.mkdirSync(target, { recursive: true });
    const manifest = [];

    for (const source of safeFiles()) {
      const rel = path.relative(DATA_DIR, source);
      const dest = path.join(target, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const data = fs.readFileSync(source);
      fs.writeFileSync(dest, data);
      manifest.push({ file: rel, bytes: data.length, sha256: sha256(data) });
    }

    fs.writeFileSync(path.join(target, "manifest.json"), JSON.stringify({
      createdAt: Date.now(),
      files: manifest
    }, null, 2));

    const cutoff = Date.now() - RETENTION_DAYS * 86400000;
    for (const name of fs.readdirSync(BACKUP_DIR)) {
      const full = path.join(BACKUP_DIR, name);
      try {
        const st = fs.statSync(full);
        if (st.isDirectory() && st.mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true });
      } catch (_) {}
    }
  } catch (err) {
    console.error("NEXUS SECURITY BACKUP:", String(err && err.message || err));
  }
}

setTimeout(snapshot, 15000).unref();
setInterval(snapshot, INTERVAL_MS).unref();

module.exports = { snapshot };
