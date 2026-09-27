'use strict';
const {CandleFeedAdapter}=require('./feed-adapter');
class IQOptionFeedAdapter extends CandleFeedAdapter{
 constructor({transport,universe}={}){super({name:'IQ_OPTION',market:'DYNAMIC'});if(!transport)throw new Error('IQ_OPTION_TRANSPORT_REQUIRED');if(!universe)throw new Error('IQ_OPTION_UNIVERSE_REQUIRED');this.transport=transport;this.universe=universe;this.unsubs=[]}
 async connect(){if(this.transport.connect)await this.transport.connect();const assets=await this.transport.listAssets();this.universe.update(assets);return this.universe.list()}
 subscribe({symbol,timeframe}){super.subscribe({symbol,timeframe});if(!this.universe.allows(symbol,timeframe))throw new Error('ASSET_NOT_AVAILABLE_IQ_OPTION');const asset=this.universe.get(symbol);const unsub=this.transport.subscribeCandles({symbol:asset.symbol,timeframe,onCandle:candle=>this.emit('candle',{source:'IQ_OPTION',market:asset.market,symbol:asset.symbol,timeframe:String(timeframe).toUpperCase(),assetClass:asset.assetClass,candle})});if(typeof unsub==='function')this.unsubs.push(unsub)}
 async disconnect(){for(const f of this.unsubs.splice(0))try{f()}catch(_){}if(this.transport.disconnect)await this.transport.disconnect()}
}
module.exports={IQOptionFeedAdapter};
