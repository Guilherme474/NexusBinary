import fs from "node:fs";import path from "node:path";
export class NotificationDeduplicator {
 #sent=new Map();#file;
 constructor({file=null}={}){this.#file=file;if(file)try{this.#sent=new Map(Object.entries(JSON.parse(fs.readFileSync(file,"utf8"))||{}).map(([k,v])=>[k,Number(v)]));}catch{}}
 #save(){if(!this.#file)return;fs.mkdirSync(path.dirname(this.#file),{recursive:true});const tmp=this.#file+".tmp";fs.writeFileSync(tmp,JSON.stringify(Object.fromEntries(this.#sent)));fs.renameSync(tmp,this.#file);}
 shouldSend(key,ttlMs=86400000,at=Date.now()){const prev=this.#sent.get(key);if(prev&&at-prev<ttlMs)return false;this.#sent.set(key,at);for(const [k,t] of this.#sent)if(at-t>ttlMs)this.#sent.delete(k);this.#save();return true;}
}