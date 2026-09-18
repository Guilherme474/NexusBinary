export class DeviceStore{
 #byUser=new Map();
 bind(uid,{deviceId,keyFingerprint},limit=1){if(!uid||!deviceId||!keyFingerprint)throw new Error("invalid_device");const devices=this.#byUser.get(uid)||new Map();const current=devices.get(deviceId);if(current&&current.keyFingerprint!==keyFingerprint)throw new Error("device_key_changed");if(!current&&devices.size>=limit)throw new Error("account_device_limit");devices.set(deviceId,{deviceId,keyFingerprint,boundAt:current?.boundAt||Date.now(),lastSeenAt:Date.now()});this.#byUser.set(uid,devices);return [...devices.values()].map(structuredClone);}
 touch(uid,deviceId){const d=this.#byUser.get(uid)?.get(deviceId);if(d)d.lastSeenAt=Date.now();}
}
