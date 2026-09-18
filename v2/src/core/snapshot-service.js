export class SnapshotService {
  constructor({strategyStore,historyStore}){this.strategyStore=strategyStore;this.historyStore=historyStore;}
  snapshot({scope,date}){
    const state=this.strategyStore.read(scope);
    const history=this.historyStore.query({scope,date,limit:250});
    return {schemaVersion:2,scope:{...scope},revision:state.revision,radar:state.radar,operation:state.operation,score:history.stats,history:{date:history.date,total:history.total},serverTime:Date.now()};
  }
}
