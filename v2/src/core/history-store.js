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
    const winDirect=all.filter(x=>x.result==="WIN_DIRECT").length,winG1=all.filter(x=>x.result==="WIN_G1").length,winG2=all.filter(x=>x.result==="WIN_G2").length,losses=all.filter(x=>x.result==="LOSS").length,draws=all.filter(x=>x.result==="DRAW").length,resolved=winDirect+winG1+winG2+losses,wins=winDirect+winG1+winG2;
    return {scope:{...scope},date:date||null,offset,limit,total:all.length,rows:structuredClone(rows),stats:{wins,losses,winDirect,winG1,winG2,draws,resolved,accuracy:resolved?Number((wins/resolved*100).toFixed(1)):0,total:all.length},hasMore:offset+rows.length<all.length};
  }
}
