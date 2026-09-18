import { MARKETS, TIMEFRAMES } from "./contract.js";

const candleMs={M1:60_000,M5:300_000};
export class MarketStore {
  #assets=new Map();
  upsertAsset(asset,{market,activeId}){
    if(!MARKETS.includes(market)) throw new Error("invalid_market");
    const prev=this.#assets.get(asset)||{asset,market,activeId:null,candles:{M1:[],M5:[]},meta:{}};
    this.#assets.set(asset,{...prev,market,activeId:activeId??prev.activeId});
  }
  updateMeta(asset,meta){
    const row=this.#require(asset);
    row.meta={...row.meta,...meta,updatedAt:Date.now()};
  }
  pushCandle(asset,timeframe,candle){
    if(!TIMEFRAMES.includes(timeframe)) throw new Error("invalid_timeframe");
    const row=this.#require(asset), list=row.candles[timeframe];
    const normalized={from:Number(candle.from),to:Number(candle.to),open:Number(candle.open),close:Number(candle.close),min:Number(candle.min??candle.low),max:Number(candle.max??candle.high),low:Number(candle.low??candle.min),high:Number(candle.high??candle.max)};
    const i=list.findIndex(x=>x.from===normalized.from);
    if(i>=0) list[i]=normalized; else list.push(normalized);
    list.sort((a,b)=>a.from-b.from);
    if(list.length>600) list.splice(0,list.length-600);
  }
  isFresh(asset,timeframe,at=Date.now()){
    const row=this.#require(asset), last=row.candles[timeframe].at(-1);
    return Boolean(last&&Number(last.to)>0&&at-Number(last.to)<=candleMs[timeframe]*2);
  }
  eligible({market,timeframe},at=Date.now()){
    return [...this.#assets.values()].filter(x=>x.market===market&&this.isFresh(x.asset,timeframe,at)).map(x=>x.asset);
  }
  candles(asset,timeframe,count=200){ return structuredClone(this.#require(asset).candles[timeframe].slice(-count)); }
  snapshot(){ return structuredClone([...this.#assets.values()]); }
  #require(asset){const row=this.#assets.get(asset);if(!row)throw new Error("unknown_asset");return row;}
}
