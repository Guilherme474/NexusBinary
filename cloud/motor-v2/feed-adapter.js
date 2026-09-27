'use strict';
const EventEmitter=require('events');
class CandleFeedAdapter extends EventEmitter{
 constructor({name,market='OTC'}={}){super();this.name=String(name||'UNNAMED');this.market=String(market).toUpperCase()}
 async connect(){throw new Error('FEED_CONNECT_NOT_IMPLEMENTED')}
 async disconnect(){}
 subscribe({symbol,timeframe}){if(!symbol||!['M1','M5'].includes(String(timeframe).toUpperCase()))throw new Error('INVALID_SUBSCRIPTION');}
 emitCandle({symbol,timeframe,candle}){this.emit('candle',{source:this.name,market:this.market,symbol:String(symbol).toUpperCase(),timeframe:String(timeframe).toUpperCase(),candle})}
}
module.exports={CandleFeedAdapter};
