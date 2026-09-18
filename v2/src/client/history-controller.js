import { strategyKey } from "../core/contract.js";
export class HistoryController{
 #request=0;#rows=[];#total=0;
 reset(){this.#request++;this.#rows=[];this.#total=0;return this.#request;}
 begin(scope,date){const id=++this.#request;return {id,key:strategyKey(scope),date};}
 accept(token,payload,currentScope,currentDate){
  if(token.id!==this.#request||token.key!==strategyKey(currentScope)||token.date!==(currentDate||null))return false;
  const seen=new Map(this.#rows.map(x=>[x.id,x]));for(const row of payload.rows||[])seen.set(row.id,row);
  this.#rows=[...seen.values()].sort((a,b)=>b.entryAt-a.entryAt);this.#total=Number(payload.total||this.#rows.length);return true;
 }
 view(){return {rows:structuredClone(this.#rows),total:this.#total};}
}
