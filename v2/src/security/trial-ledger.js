import crypto from "node:crypto";
export class TrialLedger{
 #uids=new Set();#devices=new Set();#keys=new Set();
 #hash(kind,v){return crypto.createHash("sha256").update(`${kind}|${String(v)}`).digest("hex");}
 canStart({uid,deviceId,keyFingerprint}){if(!uid||!deviceId||!keyFingerprint)throw new Error("invalid_trial_identity");return !this.#uids.has(this.#hash("u",uid))&&!this.#devices.has(this.#hash("d",deviceId))&&!this.#keys.has(this.#hash("k",keyFingerprint));}
 consume(x){if(!this.canStart(x))throw Object.assign(new Error("trial_already_used"),{statusCode:409});this.#uids.add(this.#hash("u",x.uid));this.#devices.add(this.#hash("d",x.deviceId));this.#keys.add(this.#hash("k",x.keyFingerprint));return true;}
}
