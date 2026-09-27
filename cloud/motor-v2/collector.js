'use strict';
const {DatasetStore}=require('./dataset');const {enforceIQOptionEvent}=require('./iq-option-policy');
class MotorV2Collector{
 constructor({feed,store=new DatasetStore()}={}){if(!feed)throw new Error('FEED_REQUIRED');this.feed=feed;this.store=store;this.onCandle=this.onCandle.bind(this)}
 onCandle(raw){const e=enforceIQOptionEvent(raw);this.store.append({source:e.source,market:e.market,symbol:e.symbol,timeframe:e.timeframe,assetClass:e.assetClass},e.candle)}
 async start(subscriptions=[]){this.feed.on('candle',this.onCandle);await this.feed.connect();for(const s of subscriptions)this.feed.subscribe(s);return true}
 async stop(){this.feed.off('candle',this.onCandle);await this.feed.disconnect()}
}
module.exports={MotorV2Collector};
