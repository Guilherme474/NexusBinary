import {TIMEFRAMES,MARKETS,RECOVERIES} from "./contract.js";
export class UserPreferences{
 #map=new Map();
 get(uid){return structuredClone(this.#map.get(uid)||{timeframe:"M1",market:"REGULAR",recovery:"NONE",notifications:true});}
 set(uid,patch){const x=this.get(uid);if(patch.timeframe!==undefined){const v=String(patch.timeframe).toUpperCase();if(!TIMEFRAMES.includes(v))throw Error("invalid_timeframe");x.timeframe=v;}if(patch.market!==undefined){const v=String(patch.market).toUpperCase();if(!MARKETS.includes(v))throw Error("invalid_market");x.market=v;}if(patch.recovery!==undefined){const v=String(patch.recovery).toUpperCase();if(!RECOVERIES.includes(v))throw Error("invalid_recovery");x.recovery=v;}if(typeof patch.notifications==="boolean")x.notifications=patch.notifications;this.#map.set(uid,x);return structuredClone(x);}
}
