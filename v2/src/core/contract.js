export const TIMEFRAMES = Object.freeze(["M1","M5"]);
export const MARKETS = Object.freeze(["REGULAR","OTC"]);
export const RECOVERIES = Object.freeze(["NONE","G1","G2"]);

export function strategyKey({timeframe, market, recovery}) {
  if (!TIMEFRAMES.includes(timeframe)) throw new Error("invalid_timeframe");
  if (!MARKETS.includes(market)) throw new Error("invalid_market");
  if (!RECOVERIES.includes(recovery)) throw new Error("invalid_recovery");
  return `${timeframe}:${market}:${recovery}`;
}

export function emptyStrategyState(scope) {
  return {
    scope: {...scope},
    revision: 0,
    radar: { monitored: 0, candidates: [], generatedAt: 0 },
    operation: null,
    score: { wins: 0, losses: 0, total: 0 },
    updatedAt: 0
  };
}
