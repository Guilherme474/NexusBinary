import { TIMEFRAMES, MARKETS, RECOVERIES, strategyKey, emptyStrategyState } from "./contract.js";

export class StrategyStore {
  #states = new Map();
  constructor() {
    for (const timeframe of TIMEFRAMES)
      for (const market of MARKETS)
        for (const recovery of RECOVERIES) {
          const scope={timeframe,market,recovery};
          this.#states.set(strategyKey(scope), emptyStrategyState(scope));
        }
  }
  read(scope) {
    return structuredClone(this.#states.get(strategyKey(scope)));
  }
  update(scope, producer) {
    const key=strategyKey(scope);
    const current=this.#states.get(key);
    const next=producer(structuredClone(current));
    next.scope={...scope};
    next.revision=current.revision+1;
    next.updatedAt=Date.now();
    this.#states.set(key,next);
    return structuredClone(next);
  }
}
