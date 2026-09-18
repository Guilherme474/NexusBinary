export class PushRegistry{
 #tokens=new Map();
 register(uid,token){if(!uid||String(token).length<16)throw Error("invalid_push_token");const a=this.#tokens.get(uid)||[];this.#tokens.set(uid,[token,...a.filter(x=>x!==token)].slice(0,5));}
 unregister(uid,token){const a=(this.#tokens.get(uid)||[]).filter(x=>x!==token);if(a.length)this.#tokens.set(uid,a);else this.#tokens.delete(uid);}
 targets(uid){return [...(this.#tokens.get(uid)||[])];}
 users(){return [...this.#tokens.keys()];}
}
