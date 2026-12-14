"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const PROTOCOL = "NEXUS-REQ-V1";

function cleanB64(value) {
  return String(value || "").replace(/\s+/g, "");
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function secureEqualText(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function proofError(code, status = 401, extra = {}) {
  const err = new Error(code);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function publicKeyFromB64(publicKeyB64) {
  const clean = cleanB64(publicKeyB64);
  if (clean.length < 32 || clean.length > 4096) throw proofError("invalid_public_key", 400);
  try {
    return crypto.createPublicKey({ key: Buffer.from(clean, "base64"), format: "der", type: "spki" });
  } catch (_) {
    throw proofError("invalid_public_key", 400);
  }
}

function publicKeyId(publicKeyB64) {
  const key = publicKeyFromB64(publicKeyB64);
  const der = key.export({ format: "der", type: "spki" });
  return sha256Hex(der);
}

function verifySignature(publicKeyB64, message, signatureB64) {
  try {
    const key = publicKeyFromB64(publicKeyB64);
    const signature = Buffer.from(cleanB64(signatureB64), "base64");
    if (!signature.length || signature.length > 512) return false;
    for (const dsaEncoding of ["der", "ieee-p1363"]) {
      try {
        const verifier = crypto.createVerify("SHA256");
        verifier.update(String(message), "utf8");
        verifier.end();
        if (verifier.verify({ key, dsaEncoding }, signature)) return true;
      } catch (_) {}
    }
  } catch (_) {}
  return false;
}

function canonicalRequest({ keyId, timestamp, nonce, method, target, bodyHash }) {
  return [
    PROTOCOL,
    String(keyId || "").toLowerCase(),
    String(timestamp || ""),
    String(nonce || ""),
    String(method || "").toUpperCase(),
    String(target || ""),
    String(bodyHash || "").toLowerCase()
  ].join("\n");
}

class DeviceProofAuthority {
  constructor(options = {}) {
    this.dataDir = options.dataDir || path.join(__dirname, "data");
    this.salt = String(options.salt || "nexus-device-v1");
    this.maxDevices = Math.max(1, Math.min(10, Number(options.maxDevices) || 2));
    this.challengeTtlMs = Math.max(30000, Number(options.challengeTtlMs) || 120000);
    this.requestSkewMs = Math.max(30000, Number(options.requestSkewMs) || 180000);
    this.nonceTtlMs = Math.max(this.requestSkewMs * 2, Number(options.nonceTtlMs) || 600000);
    this.file = options.file || path.join(this.dataDir, "nexus-device-proofs.json");
    this.legacyAccountFile = options.legacyAccountFile || path.join(this.dataDir, "nexus-device-accounts.json");
    this.challenges = new Map();
    this.seenNonces = new Map();
    this.devices = {};
    this.lastPersistAt = 0;
    this._load();
    this._recoverStaleApkProof();
    this._completeStaleApkRecovery();
  }

  // One-time, operator-authorized recovery of the confirmed stale APK proof.
  // The newer legacy binding keeps UID ownership and pins the replacement key;
  // activation must still prove possession of that key. No general rotation bypass.
  _recoverStaleApkProof() {
    const fingerprint = "525da247b713a168e51b388b673abfef4ad058c4bf496303c1e8af1078c55094";
    const uid = "HCpOWIetsZbZgidUW28ubjLPe6J3";
    const marker = path.join(this.dataDir, "device-proof-recovery-20260919.json");
    if (fs.existsSync(marker)) return;
    const current = this.devices[fingerprint];
    const legacy = this._legacyBindings()[fingerprint];
    if (current?.uid !== uid || legacy?.uid !== uid || current?.status !== "ACTIVE"
        || current?.keyId !== "cb0997c5f6611758b19751db48f365350422b508e54571af0f9b0cca3efa99db"
        || current?.publicKeyHash !== "ddf4d8abafdae7497157e3d11ae91860c2fcc8aa19cbc90f825d1c2dbe9eb814"
        || legacy?.publicKeyHash !== "1d2eefbc15225e09f09c6d9c94f290d56e8575b3dfca83a6b9fe64e566893377") return;
    const backup = this.file + ".before-recovery-20260919";
    try {
      // Never overwrite the original backup, including after an interrupted restart.
      if (!fs.existsSync(backup)) fs.copyFileSync(this.file, backup, fs.constants.COPYFILE_EXCL);
      delete this.devices[fingerprint];
      this._persist();
      const tmp = marker + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, recoveredAt: Date.now(),
        deviceFingerprint: fingerprint, action: "remove_stale_proof_keep_legacy_key", backup }));
      fs.renameSync(tmp, marker);
      console.log("NEXUS DEVICE PROOF recovery: stale proof removed; replacement key remains pinned");
    } catch (err) {
      // Re-read the durable state if the atomic persistence step failed.
      this._load();
      throw err;
    }
  }

  // Complete the operator-authorized reset after the retained legacy key also
  // rejected the APK. Keep UID ownership; only a signed activation can repin it.
  _completeStaleApkRecovery() {
    const fingerprint = "525da247b713a168e51b388b673abfef4ad058c4bf496303c1e8af1078c55094";
    const uid = "HCpOWIetsZbZgidUW28ubjLPe6J3";
    const prior = path.join(this.dataDir, "device-proof-recovery-20260919.json");
    const marker = path.join(this.dataDir, "device-key-reenrollment-20260919.json");
    if (fs.existsSync(marker) || !fs.existsSync(prior) || this.devices[fingerprint]) return;
    const recovery = JSON.parse(fs.readFileSync(prior, "utf8"));
    if (recovery.deviceFingerprint !== fingerprint
        || recovery.action !== "remove_stale_proof_keep_legacy_key") return;
    const bindings = this._legacyBindings();
    const current = bindings[fingerprint];
    if (current?.uid !== uid
        || current.publicKeyHash !== "1d2eefbc15225e09f09c6d9c94f290d56e8575b3dfca83a6b9fe64e566893377") return;
    const backup = this.legacyAccountFile + ".before-reenrollment-20260919";
    if (!fs.existsSync(backup)) fs.copyFileSync(this.legacyAccountFile, backup, fs.constants.COPYFILE_EXCL);
    // Retain the device slot and owner; the next challenge still requires this UID.
    const next = { ...bindings, [fingerprint]: { ...current } };
    delete next[fingerprint].publicKeyHash;
    const tmp = this.legacyAccountFile + ".recovery.tmp";
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, this.legacyAccountFile);
    fs.writeFileSync(marker + ".tmp", JSON.stringify({ version: 1, recoveredAt: Date.now(),
      deviceFingerprint: fingerprint, action: "reenroll_key_keep_uid", backup }));
    fs.renameSync(marker + ".tmp", marker);
    console.log("NEXUS DEVICE PROOF recovery: one-time key reenrollment ready; UID ownership retained");
  }

  _load() {
    try {
      if (!fs.existsSync(this.file)) return;
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      const devices = raw && typeof raw === "object" && raw.devices && typeof raw.devices === "object" ? raw.devices : raw;
      if (devices && typeof devices === "object") this.devices = devices;
    } catch (err) {
      console.error("NEXUS DEVICE PROOF load:", String(err?.message || err));
      this.devices = {};
    }
  }

  _persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: Date.now(), devices: this.devices }, null, 2));
    fs.renameSync(tmp, this.file);
    this.lastPersistAt = Date.now();
  }

  _legacyBindings() {
    try {
      if (!fs.existsSync(this.legacyAccountFile)) return {};
      const raw = JSON.parse(fs.readFileSync(this.legacyAccountFile, "utf8"));
      return raw && typeof raw === "object" ? raw : {};
    } catch (_) {
      return {};
    }
  }

  deviceFingerprint(deviceId) {
    const value = String(deviceId || "").trim();
    if (value.length < 8 || value.length > 256) throw proofError("invalid_device", 400);
    return sha256Hex(this.salt + "|" + value);
  }

  _cleanup(now = Date.now()) {
    for (const [key, rec] of this.challenges) if (now >= Number(rec.expiresAt || 0)) this.challenges.delete(key);
    for (const [key, expiresAt] of this.seenNonces) if (now >= Number(expiresAt || 0)) this.seenNonces.delete(key);

    if (this.challenges.size > 10000) {
      const entries = [...this.challenges.entries()].sort((a, b) => Number(a[1]?.expiresAt || 0) - Number(b[1]?.expiresAt || 0));
      for (const [key] of entries.slice(0, Math.max(0, entries.length - 5000))) this.challenges.delete(key);
    }
    if (this.seenNonces.size > 50000) {
      const entries = [...this.seenNonces.entries()].sort((a, b) => Number(a[1] || 0) - Number(b[1] || 0));
      for (const [key] of entries.slice(0, Math.max(0, entries.length - 25000))) this.seenNonces.delete(key);
    }
  }

  _legacyPublicKeyHash(publicKeyB64) {
    return sha256Hex(cleanB64(publicKeyB64));
  }

  _assertOwnership(uid, fingerprint, publicKeyB64, keyId) {
    const current = this.devices[fingerprint];
    if (current?.uid && current.uid !== uid) throw proofError("secondary_account_not_allowed", 409, { deviceFingerprint: fingerprint });
    if (current?.status === "REVOKED") throw proofError("device_revoked", 403, { deviceFingerprint: fingerprint });
    if (current?.keyId && current.keyId !== keyId) throw proofError("device_key_changed", 409, { deviceFingerprint: fingerprint });

    const legacy = this._legacyBindings()[fingerprint];
    if (legacy?.uid && legacy.uid !== uid) throw proofError("secondary_account_not_allowed", 409, { deviceFingerprint: fingerprint });
    // The device-proof ledger is authoritative for key rotation. The legacy
    // account ledger still enforces UID ownership, but must not reject a key
    // that the cryptographic proof flow is responsible for validating.
    if (!current?.keyId && legacy?.publicKeyHash && !secureEqualText(legacy.publicKeyHash, this._legacyPublicKeyHash(publicKeyB64))) {
      throw proofError("device_key_changed", 409, { deviceFingerprint: fingerprint });
    }
  }

  _knownFingerprintsForUid(uid) {
    const out = new Set();
    for (const [fp, rec] of Object.entries(this.devices)) {
      if (rec?.uid === uid && rec?.status !== "REVOKED") out.add(fp);
    }
    for (const [fp, rec] of Object.entries(this._legacyBindings())) {
      if (rec?.uid === uid) out.add(fp);
    }
    return out;
  }

  createChallenge(uidValue, deviceId, publicKeyB64, policy = {}) {
    const uid = String(uidValue || "").trim();
    if (!uid) throw proofError("invalid_user", 401);
    const publicKey = cleanB64(publicKeyB64);
    const fingerprint = this.deviceFingerprint(deviceId);
    const keyId = publicKeyId(publicKey);
    this._assertOwnership(uid, fingerprint, publicKey, keyId);

    const known = this._knownFingerprintsForUid(uid);
    const maxDevices = Math.max(1, Math.min(this.maxDevices, Number(policy.maxDevices) || this.maxDevices));
    if (policy.exemptDeviceLimit !== true && !known.has(fingerprint) && known.size >= maxDevices) {
      throw proofError("account_device_limit_reached", 409, { maxDevices });
    }

    const now = Date.now();
    this._cleanup(now);
    const challenge = "nexus-device-proof-v1." + crypto.randomBytes(32).toString("base64url");
    this.challenges.set(uid + "|" + fingerprint, {
      uid, fingerprint, keyId, publicKey, challenge,
      createdAt: now,
      expiresAt: now + this.challengeTtlMs
    });
    return {
      ok: true,
      challenge,
      keyId,
      deviceFingerprint: fingerprint,
      serverTime: now,
      expiresInMs: this.challengeTtlMs,
      maxDevices
    };
  }

  activate(uidValue, deviceId, publicKeyB64, challengeValue, signatureB64, policy = {}) {
    const uid = String(uidValue || "").trim();
    if (!uid) throw proofError("invalid_user", 401);
    const publicKey = cleanB64(publicKeyB64);
    const fingerprint = this.deviceFingerprint(deviceId);
    const keyId = publicKeyId(publicKey);
    const challenge = String(challengeValue || "");
    const pendingKey = uid + "|" + fingerprint;
    const pending = this.challenges.get(pendingKey);
    const now = Date.now();
    this._cleanup(now);

    if (!pending || now >= Number(pending.expiresAt || 0)
        || pending.challenge !== challenge || pending.keyId !== keyId
        || pending.publicKey !== publicKey) {
      throw proofError("challenge_expired", 401);
    }
    if (!verifySignature(publicKey, challenge, signatureB64)) throw proofError("invalid_device_proof", 401);

    this._assertOwnership(uid, fingerprint, publicKey, keyId);
    const known = this._knownFingerprintsForUid(uid);
    const maxDevices = Math.max(1, Math.min(this.maxDevices, Number(policy.maxDevices) || this.maxDevices));
    if (policy.exemptDeviceLimit !== true && !known.has(fingerprint) && known.size >= maxDevices) {
      throw proofError("account_device_limit_reached", 409, { maxDevices });
    }

    const existing = this.devices[fingerprint];
    this.devices[fingerprint] = {
      uid,
      deviceFingerprint: fingerprint,
      keyId,
      publicKey,
      publicKeyHash: this._legacyPublicKeyHash(publicKey),
      status: "ACTIVE",
      createdAt: Number(existing?.createdAt || now),
      activatedAt: Number(existing?.activatedAt || now),
      lastVerifiedAt: Number(existing?.lastVerifiedAt || 0),
      lastSeenAt: now
    };
    this.challenges.delete(pendingKey);
    this._persist();
    return { ok: true, keyId, deviceFingerprint: fingerprint, serverTime: now, maxDevices };
  }

  _recordByKeyId(keyId) {
    for (const rec of Object.values(this.devices)) {
      if (rec?.keyId === keyId && rec?.status === "ACTIVE") return rec;
    }
    return null;
  }

  verifyRequest(input = {}) {
    const uid = String(input.uid || "").trim();
    const keyId = String(input.keyId || "").trim().toLowerCase();
    const timestampText = String(input.timestamp || "").trim();
    const nonce = String(input.nonce || "").trim();
    const signature = cleanB64(input.signature);
    const claimedBodyHash = String(input.bodyHash || "").trim().toLowerCase();
    const method = String(input.method || "").toUpperCase();
    const target = String(input.target || "");
    const rawBody = Buffer.isBuffer(input.rawBody) ? input.rawBody : Buffer.from(input.rawBody || "");
    const now = Date.now();
    this._cleanup(now);

    if (!uid) throw proofError("invalid_user", 401);
    if (!/^[a-f0-9]{64}$/.test(keyId)) throw proofError("device_proof_required", 401);
    if (!/^\d{10,16}$/.test(timestampText)) throw proofError("request_time_invalid", 401);
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) throw proofError("request_nonce_invalid", 401);
    if (!/^[a-f0-9]{64}$/.test(claimedBodyHash)) throw proofError("content_hash_invalid", 401);
    if (!signature) throw proofError("device_proof_required", 401);
    if (!method || !target.startsWith("/mobile-api/")) throw proofError("request_target_invalid", 401);

    const timestamp = Number(timestampText);
    if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > this.requestSkewMs) {
      throw proofError("request_time_invalid", 401, { serverTime: now });
    }

    const record = this._recordByKeyId(keyId);
    if (!record || record.uid !== uid) throw proofError("device_not_registered", 401);

    const actualBodyHash = sha256Hex(rawBody);
    if (!secureEqualText(actualBodyHash, claimedBodyHash)) throw proofError("content_hash_mismatch", 401);

    const nonceKey = uid + "|" + keyId + "|" + nonce;
    if (this.seenNonces.has(nonceKey)) throw proofError("request_replay_detected", 409);

    const canonical = canonicalRequest({ keyId, timestamp: timestampText, nonce, method, target, bodyHash: claimedBodyHash });
    if (!verifySignature(record.publicKey, canonical, signature)) throw proofError("invalid_request_signature", 401);

    this.seenNonces.set(nonceKey, now + this.nonceTtlMs);
    record.lastSeenAt = now;
    record.lastVerifiedAt = now;
    if (now - this.lastPersistAt > 5 * 60000) {
      try { this._persist(); } catch (_) {}
    }
    return { ok: true, keyId, deviceFingerprint: record.deviceFingerprint, serverTime: now };
  }

  revoke(deviceFingerprint, uidValue = "") {
    const fp = String(deviceFingerprint || "").trim();
    const uid = String(uidValue || "").trim();
    const rec = this.devices[fp];
    if (!rec) throw proofError("device_not_found", 404);
    if (uid && rec.uid !== uid) throw proofError("device_not_found", 404);
    rec.status = "REVOKED";
    rec.revokedAt = Date.now();
    this._persist();
    return { ok: true, deviceFingerprint: fp };
  }

  reset(deviceFingerprint, uidValue = "") {
    const fp = String(deviceFingerprint || "").trim().toLowerCase();
    const uid = String(uidValue || "").trim();
    if (!/^[a-f0-9]{64}$/.test(fp)) throw proofError("invalid_device_fingerprint", 400);
    const rec = this.devices[fp];
    if (rec && uid && rec.uid !== uid) throw proofError("device_not_found", 404);
    if (rec) {
      delete this.devices[fp];
      this._persist();
    }
    for (const key of [...this.challenges.keys()]) {
      if (key.endsWith("|" + fp)) this.challenges.delete(key);
    }
    for (const key of [...this.seenNonces.keys()]) {
      if (key.includes("|")) {
        const parts = key.split("|");
        if (rec?.keyId && parts[1] === rec.keyId) this.seenNonces.delete(key);
      }
    }
    return { ok: true, deviceFingerprint: fp, existed: Boolean(rec) };
  }

  summary() {
    const active = Object.values(this.devices).filter(x => x?.status === "ACTIVE");
    return {
      activeDevices: active.length,
      activeAccounts: new Set(active.map(x => x.uid).filter(Boolean)).size,
      maxDevices: this.maxDevices
    };
  }
}

module.exports = {
  DeviceProofAuthority,
  canonicalRequest,
  publicKeyId,
  verifySignature,
  proofError
};



