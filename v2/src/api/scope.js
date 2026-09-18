import { TIMEFRAMES,MARKETS,RECOVERIES } from "../core/contract.js";
export function parseScope(input={}){
 const scope={timeframe:String(input.timeframe||"M1").toUpperCase(),market:String(input.market||"REGULAR").toUpperCase(),recovery:String(input.recovery||"NONE").toUpperCase()};
 if(!TIMEFRAMES.includes(scope.timeframe)||!MARKETS.includes(scope.market)||!RECOVERIES.includes(scope.recovery)) throw Object.assign(new Error("invalid_scope"),{statusCode:400});
 return scope;
}
