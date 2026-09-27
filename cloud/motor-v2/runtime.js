'use strict';
const EventEmitter=require('events');const {DatasetStore}=require('./dataset');const {enforceIQOptionEvent}=require('./iq-option-policy');const {PaperTrader}=require('./paper-trader');
class MotorV2Runtime extends EventEmitter{
 constructor({feed,store=new DatasetStore(),paper=new PaperTrader()}={}){super();if(!feed)throw new Error('FEED_REQUIRED');this.feed=feed;this.store=store;this.paper=paper;this.handle=this.handle.bind(this)}
 handle(raw){try{const e=enforceIQOptionEvent(raw);this.store.append(e,e.candle);const history=this.store.read(e);const decision=this.paper.onClosedCandle(e,history);this.emit('decision',{...e,decision,paper:this.paper.summary()})}catch(error){this.emit('rejected',{error:String(error.message||error),raw})}}
 async start(subscriptions=[]){this.feed.on('candle',this.handle);const assets=await this.feed.connect();for(const s of subscriptions)this.feed.subscribe(s);return assets}
 async stop(){this.feed.off('candle',this.handle);await this.feed.disconnect()}
 status(){return{paper:this.paper.summary()}}
}
module.exports={MotorV2Runtime};
