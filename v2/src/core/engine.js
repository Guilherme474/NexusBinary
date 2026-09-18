import { strategyKey } from "./contract.js";
export class Engine {
  constructor({marketStore,strategyStore,signalEvaluator}){this.marketStore=marketStore;this.strategyStore=strategyStore;this.signalEvaluator=signalEvaluator;}
  scan(scope,at=Date.now()){
    const assets=this.marketStore.eligible(scope,at);
    const candidates=[];
    for(const asset of assets){
      const candles=this.marketStore.candles(asset,scope.timeframe,240);
      const signal=this.signalEvaluator({asset,scope,candles,at});
      if(signal) candidates.push({...signal,asset,scope:{...scope}});
    }
    this.strategyStore.update(scope,s=>{s.radar={monitored:assets.length,candidates,generatedAt:at};return s;});
    return {key:strategyKey(scope),monitored:assets.length,candidates};
  }
}
