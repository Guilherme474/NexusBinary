import {MarketStore} from "./market-store.js";import {StrategyStore} from "./strategy-store.js";import {HistoryStore} from "./history-store.js";import {SnapshotService} from "./snapshot-service.js";import {Engine} from "./engine.js";import {FeedAdapter} from "../feed/feed-adapter.js";
export function createRuntime({signalEvaluator=()=>null}={}){
 const marketStore=new MarketStore(),strategyStore=new StrategyStore(),historyStore=new HistoryStore();
 return {marketStore,strategyStore,historyStore,feed:new FeedAdapter({marketStore}),engine:new Engine({marketStore,strategyStore,signalEvaluator}),snapshots:new SnapshotService({strategyStore,historyStore})};
}
