'use strict';
class ClosedCandleGate{
 constructor(){this.last=new Map()}
 accept(e){const c=e.candle||{},t=Number(c.t??c.time??c.timestamp);if(!Number.isFinite(t))return{ok:false,reason:'INVALID_TIMESTAMP'};if(c.closed!==true)return{ok:false,reason:'CANDLE_NOT_CLOSED'};const k=[e.symbol,e.timeframe,e.market].join('|'),prev=this.last.get(k);if(prev!==undefined&&t<=prev){if(c.recovered===true&&t<prev)return{ok:true,lateRecovery:true};return{ok:false,reason:t===prev?'DUPLICATE_CANDLE':'OUT_OF_ORDER_CANDLE'}}this.last.set(k,t);return{ok:true,lateRecovery:false}}
}
module.exports={ClosedCandleGate};
