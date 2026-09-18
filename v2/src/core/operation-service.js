import {resolveOperation} from "./result-resolver.js";
export class OperationService{
 constructor({strategyStore,historyStore}){this.strategyStore=strategyStore;this.historyStore=historyStore;}
 open(scope,signal){return this.strategyStore.update(scope,s=>{if(s.operation)return s;s.operation={...signal,status:"OPEN",openedAt:Date.now()};return s;}).operation;}
 settle(scope,{settlements,date}){const state=this.strategyStore.read(scope),op=state.operation;if(!op)return null;const result=resolveOperation({direction:op.direction,entryPrice:op.entryPrice,recovery:scope.recovery,settlements});if(result.status==="PENDING")return result;const row={id:op.id,scope:{...scope},asset:op.asset,direction:op.direction,entryPrice:op.entryPrice,entryAt:op.generatedAt,date,result:result.status};this.historyStore.append(row);this.strategyStore.update(scope,s=>{s.operation=null;return s;});return row;}
}
