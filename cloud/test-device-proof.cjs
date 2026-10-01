"use strict";
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DeviceProofAuthority, canonicalRequest, publicKeyId } = require("./device-proof");

function b64(value) { return Buffer.from(value).toString("base64"); }
function sign(privateKey, message) {
  const signer = crypto.createSign("SHA256");
  signer.update(message);
  signer.end();
  return signer.sign(privateKey).toString("base64");
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-proof-"));
const authority = new DeviceProofAuthority({ dataDir, salt: "test", requestSkewMs: 180000 });
const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const publicDer = pair.publicKey.export({ format: "der", type: "spki" });
const publicKey = b64(publicDer);
const uid = "uid-1";
const deviceId = "android-device-123";

const challenge = authority.createChallenge(uid, deviceId, publicKey);
assert.strictEqual(challenge.keyId, publicKeyId(publicKey));
const activated = authority.activate(uid, deviceId, publicKey, challenge.challenge, sign(pair.privateKey, challenge.challenge));
assert.strictEqual(activated.ok, true);

const body = Buffer.from("{\"timeframe\":\"M1\"}");
const bodyHash = crypto.createHash("sha256").update(body).digest("hex");
const timestamp = String(Date.now());
const nonce = "abcdefghijklmnopQRSTUVWX";
const target = "/mobile-api/config";
const canonical = canonicalRequest({
  keyId: activated.keyId, timestamp, nonce, method: "POST", target, bodyHash
});
const signature = sign(pair.privateKey, canonical);

const verified = authority.verifyRequest({
  uid,
  keyId: activated.keyId,
  timestamp,
  nonce,
  signature,
  method: "POST",
  target,
  bodyHash,
  rawBody: body
});
assert.strictEqual(verified.ok, true);

assert.throws(() => authority.verifyRequest({
  uid, keyId: activated.keyId, timestamp, nonce, signature,
  method: "POST", target, bodyHash, rawBody: body
}), err => err.code === "request_replay_detected");

assert.throws(() => authority.verifyRequest({
  uid,
  keyId: activated.keyId,
  timestamp,
  nonce: "abcdefghijklmnopQRSTUVXY",
  signature,
  method: "POST",
  target,
  bodyHash,
  rawBody: Buffer.from("{}")
}), err => err.code === "content_hash_mismatch");

const pair2 = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const publicKey2 = b64(pair2.publicKey.export({ format: "der", type: "spki" }));
assert.throws(() => authority.createChallenge(uid, deviceId, publicKey2), err =>
  err.code === "device_key_changed" && /^[a-f0-9]{64}$/.test(String(err.deviceFingerprint || ""))
);

const reset = authority.reset(activated.deviceFingerprint, uid);
assert.strictEqual(reset.ok, true);
const challenge2 = authority.createChallenge(uid, deviceId, publicKey2);
const activated2 = authority.activate(uid, deviceId, publicKey2, challenge2.challenge, sign(pair2.privateKey, challenge2.challenge));
assert.strictEqual(activated2.ok, true);
assert.notStrictEqual(activated2.keyId, activated.keyId);

console.log("device-proof tests passed");

