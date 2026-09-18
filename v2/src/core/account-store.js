import {ROLES} from "../security/roles.js";
export class AccountStore{
 #accounts=new Map();
 create({uid,email,role=ROLES.USER,commercialUntil=null}){if(!uid)throw new Error("uid_required");if(this.#accounts.has(uid))throw new Error("account_exists");const a={uid,email:String(email||"").toLowerCase(),role,commercialUntil,createdAt:Date.now(),disabled:false};this.#accounts.set(uid,a);return structuredClone(a);}
 get(uid){const a=this.#accounts.get(uid);return a?structuredClone(a):null;}
 list(){return [...this.#accounts.values()].map(structuredClone);}
 setRole(uid,role){const a=this.#accounts.get(uid);if(!a)throw new Error("account_not_found");a.role=role;return structuredClone(a);}
 setDisabled(uid,disabled){const a=this.#accounts.get(uid);if(!a)throw new Error("account_not_found");a.disabled=Boolean(disabled);return structuredClone(a);}
}
