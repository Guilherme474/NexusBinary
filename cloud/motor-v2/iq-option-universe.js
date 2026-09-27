'use strict';
class IQOptionUniverse{
 constructor(){this.assets=new Map();this.updatedAt=0}
 update(items=[]){const next=new Map();for(const raw of items){const symbol=String(raw.symbol||raw.name||'').trim().toUpperCase();if(!symbol)continue;const timeframe=(raw.timeframes||['M1','M5']).map(x=>String(x).toUpperCase()).filter(x=>x==='M1'||x==='M5');next.set(symbol,{symbol,available:raw.available!==false,market:String(raw.market||'UNKNOWN').toUpperCase(),assetClass:String(raw.assetClass||raw.type||'UNKNOWN').toUpperCase(),timeframes:timeframe,source:'IQ_OPTION'})}this.assets=next;this.updatedAt=Date.now();return this.list()}
 get(symbol){return this.assets.get(String(symbol||'').toUpperCase())||null}
 allows(symbol,timeframe){const a=this.get(symbol);return Boolean(a&&a.available&&a.timeframes.includes(String(timeframe).toUpperCase()))}
 list(){return [...this.assets.values()]}
}
module.exports={IQOptionUniverse};
