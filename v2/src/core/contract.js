export const TIMEFRAMES=Object.freeze(["M1","M5"]);export const MARKETS=Object.freeze(["REGULAR","OTC"]);export const RECOVERIES=Object.freeze(["NONE","G1","G2"]);
export function engineKey({timeframe,market}){if(!TIMEFRAMES.includes(timeframe))throw Error("invalid_timeframe");if(!MARKETS.includes(market))throw Error("invalid_market");return `${timeframe}:${market}`;}
export function strategyKey(scope){if(!RECOVERIES.includes(scope.recovery))throw Error("invalid_recovery");return `${engineKey(scope)}:${scope.recovery}`;}
export function emptyStrategyState(scope){return {scope:{timeframe:scope.timeframe,market:scope.market},revision:0,radar:{monitored:0,candidates:[],generatedAt:0},operation:null,score:{wins:0,losses:0,total:0},updatedAt:0};}
