import {MarketStore} from "./market-store.js";import {StrategyStore} from "./strategy-store.js";import {HistoryStore} from "./history-store.js";import {SnapshotService} from "./snapshot-service.js";import {Engine} from "./engine.js";import {FeedAdapter} from "../feed/feed-adapter.js";import {OperationService} from "./operation-service.js";import {EngineScheduler} from "./scheduler.js";import {nexusSignalEvaluator} from "./signal-evaluator.js";
export function createRuntime({signalEvaluator=nexusSignalEvaluator}={}){
 const marketStore=new MarketStore(),strategyStore=new StrategyStore(),historyStore=new HistoryStore();
 const engine=new Engine({marketStore,strategyStore,signalEvaluator}),operationService=new OperationService({strategyStore,historyStore});
 return {marketStore,strategyStore,historyStore,feed:new FeedAdapter({marketStore}),engine,operationService,scheduler:new EngineScheduler({engine,operationService}),snapshots:new SnapshotService({strategyStore,historyStore})};
}
