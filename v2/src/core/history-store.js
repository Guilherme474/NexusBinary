import { strategyKey } from "./contract.js";
export class HistoryStore {
  #rows=[];
  append(row){
    if(!row?.id) throw new Error("history_id_required");
    if(this.#rows.some(x=>x.id===row.id)) return false;
    this.#rows.push(structuredClone(row)); return true;
  }
  query({scope,date,offset=0,limit=250}){
    const key=strategyKey(scope);
    const all=this.#rows.filter(x=>strategyKey(x.scope)===key&&(!date||x.date===date)).sort((a,b)=>b.entryAt-a.entryAt);
    const rows=all.slice(offset,offset+limit);
    const wins=all.filter(x=>String(x.result).startsWith("WIN")).length, losses=all.filter(x=>x.result==="LOSS").length;
    return {scope:{...scope},date:date||null,offset,limit,total:all.length,rows:structuredClone(rows),stats:{wins,losses,total:all.length},hasMore:offset+rows.length<all.length};
  }
}
