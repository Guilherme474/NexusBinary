export class NotificationDeduplicator {
 #sent=new Map();
 shouldSend(key,ttlMs=86400000,at=Date.now()){const prev=this.#sent.get(key);if(prev&&at-prev<ttlMs)return false;this.#sent.set(key,at);for(const [k,t] of this.#sent)if(at-t>ttlMs)this.#sent.delete(k);return true;}
}
