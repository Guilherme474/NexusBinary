'use strict';
const EventEmitter=require('events');const {DatasetStore}=require('./dataset');const {enforceIQOptionEvent}=require('./iq-option-policy');const {PaperTrader}=require('./paper-trader');const {ClosedCandleGate}=require('./closed-candle-gate');
class MotorV2Runtime extends EventEmitter{
 constructor({feed,store=new DatasetStore(),paper=new PaperTrader(),gate=new ClosedCandleGate()}={}){super();if(!feed)throw new Error('FEED_REQUIRED');this.feed=feed;this.store=store;this.paper=paper;this.gate=gate;this.handle=this.handle.bind(this)}
 handle(raw){try{const e=enforceIQOptionEvent(raw),g=this.gate.accept(e);if(!g.ok){this.emit('rejected',{reason:g.reason,raw:e});return}this.store.append(e,e.candle);const history=this.store.read(e);if(e.candle&&e.candle.recovered===true){const settlement=this.paper.onClosedCandle(e,history,{allowEntry:false});this.emit('recovered',{source:'IQ_OPTION',symbol:e.symbol,timeframe:e.timeframe,market:e.market,assetClass:e.assetClass,candleTime:Number(e.candle.t??e.candle.time??e.candle.timestamp),settlement,paper:this.paper.summary()});return}const decision=this.paper.onClosedCandle(e,history);this.emit('decision',{source:'IQ_OPTION',symbol:e.symbol,timeframe:e.timeframe,market:e.market,assetClass:e.assetClass,decision,paper:this.paper.summary()})}catch(error){this.emit('rejected',{error:String(error.message||error),raw})}}
 async start(subscriptions=[]){this.feed.on('candle',this.handle);const assets=await this.feed.connect();for(const s of subscriptions)this.feed.subscribe(s);return assets}
 async stop(){this.feed.off('candle',this.handle);await this.feed.disconnect()}
 status(){return{paper:this.paper.summary()}}
}
module.exports={MotorV2Runtime};
