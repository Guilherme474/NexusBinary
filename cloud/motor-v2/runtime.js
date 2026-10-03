'use strict';
const EventEmitter=require('events');const {DatasetStore}=require('./dataset');const {enforceIQOptionEvent}=require('./iq-option-policy');const {PaperTrader}=require('./paper-trader');const {ClosedCandleGate}=require('./closed-candle-gate');
const {selectLiveScenario}=require('./scenario-shadow');const {VERSION}=require('./scenario-selector');
class MotorV2Runtime extends EventEmitter{
 constructor({feed,store=new DatasetStore(),paper=new PaperTrader(),gate=new ClosedCandleGate()}={}){super();if(!feed)throw new Error('FEED_REQUIRED');this.feed=feed;this.store=store;this.paper=paper;this.gate=gate;this.scenarioModels=new Map();this.handle=this.handle.bind(this)}
 setScenarioModels(runs){
  this.scenarioModels.clear();
  for(const run of runs)for(const candidate of run.candidates||[]){
   const m=candidate.model;
   // Live shadow uses the already configured one-candle expiry; no OOS expiry selection.
   if(m?.version===VERSION&&m.horizon===1&&m.symbol===run.symbol&&m.timeframe===run.timeframe)
    this.scenarioModels.set([run.symbol,run.timeframe,run.market].join('|'),m);
  }
  return [...this.scenarioModels.values()].map(m=>({symbol:m.symbol,timeframe:m.timeframe,modelId:m.id,routes:Object.keys(m.routes).length}));
 }
 handle(raw){try{const e=enforceIQOptionEvent(raw),g=this.gate.accept(e);if(!g.ok){this.emit('rejected',{reason:g.reason,raw:e});return}this.store.append(e,e.candle);const history=this.store.read(e);const model=this.scenarioModels.get([e.symbol,e.timeframe,e.market].join('|'));if(model){try{this.emit('strategy-selection',selectLiveScenario({event:e,history,model}))}catch(error){this.emit('strategy-selection',{symbol:e.symbol,timeframe:e.timeframe,market:e.market,mode:'SHADOW_RESEARCH_ONLY',execution:'NOT_EXECUTED',reason:'SELECTOR_ERROR',error:String(error.message||error)})}}if(e.candle&&e.candle.recovered===true){const settlement=g.lateRecovery?{decision:'ABSTAIN',reason:'LATE_RECOVERY_STORAGE_ONLY'}:this.paper.onClosedCandle(e,history,{allowEntry:false});this.emit('recovered',{source:'IQ_OPTION',symbol:e.symbol,timeframe:e.timeframe,market:e.market,assetClass:e.assetClass,candleTime:Number(e.candle.t??e.candle.time??e.candle.timestamp),lateRecovery:Boolean(g.lateRecovery),settlement,paper:this.paper.summary()});return}const decision=this.paper.onClosedCandle(e,history);this.emit('decision',{source:'IQ_OPTION',symbol:e.symbol,timeframe:e.timeframe,market:e.market,assetClass:e.assetClass,decision,paper:this.paper.summary()})}catch(error){this.emit('rejected',{error:String(error.message||error),raw})}}
 async start(subscriptions=[]){this.feed.on('candle',this.handle);const assets=await this.feed.connect();for(const s of subscriptions)this.feed.subscribe(s);return assets}
 async stop(){this.feed.off('candle',this.handle);await this.feed.disconnect()}
 status(){return{paper:this.paper.summary()}}
}
module.exports={MotorV2Runtime};
