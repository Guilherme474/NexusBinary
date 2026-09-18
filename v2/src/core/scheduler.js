import {TIMEFRAMES,MARKETS,RECOVERIES} from "./contract.js";
export class EngineScheduler{
 #timer=null;
 constructor({engine,operationService,intervalMs=1000}){this.engine=engine;this.operationService=operationService;this.intervalMs=intervalMs;}
 tick(at=Date.now()){for(const timeframe of TIMEFRAMES)for(const market of MARKETS)for(const recovery of RECOVERIES){const scope={timeframe,market,recovery};const scan=this.engine.scan(scope,at);if(scan.candidates[0])this.operationService.open(scope,scan.candidates[0]);}}
 start(){if(this.#timer)return;this.#timer=setInterval(()=>this.tick(),this.intervalMs);}
 stop(){if(this.#timer){clearInterval(this.#timer);this.#timer=null;}}
}
