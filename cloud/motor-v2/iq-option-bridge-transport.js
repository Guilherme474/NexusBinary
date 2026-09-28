'use strict';
const EventEmitter=require('events');
class IQOptionBridgeTransport extends EventEmitter{
 constructor({bridge,staleMs=15000}={}){super();if(!bridge)throw new Error('BRIDGE_REQUIRED');this.bridge=bridge;this.staleMs=staleMs;this.connected=false;this.assets=[];this.unsubs=[]}
 async connect(){const health=await this.bridge.health();if(!health||health.source!=='IQ_OPTION')throw new Error('INVALID_IQ_OPTION_BRIDGE');
const configured=(process.env.MOTOR_V2_ASSETS||'EURUSD,GBPUSD,USDJPY,EURJPY,EURGBP,AUDUSD,BTCUSD,ETHUSD,EURUSD-OTC,GBPUSD-OTC,USDJPY-OTC,EURJPY-OTC,EURGBP-OTC,EURAUD-OTC,BTCUSD-OTC,ETHUSD-OTC').split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);
this.assets=configured.map(symbol=>({symbol,available:true,market:symbol.endsWith('-OTC')?'OTC':'REGULAR',assetClass:/^(BTC|ETH|LTC|XRP)/.test(symbol)?'CRYPTO':'FOREX',timeframes:['M1','M5']}));
this.connected=true;return true}
 async listAssets(){if(!this.connected)throw new Error('BRIDGE_NOT_CONNECTED');return this.assets}
 async history({symbol,timeframe,count=120,end}){if(!this.connected)throw new Error('BRIDGE_NOT_CONNECTED');return this.bridge.history({symbol,timeframe,count,end})}
 subscribeCandles({symbol,timeframe,onCandle}){if(!this.connected)throw new Error('BRIDGE_NOT_CONNECTED');const tf=String(timeframe).toUpperCase(),seconds=tf==='M5'?300:60;const unsub=this.bridge.subscribe({symbol,timeframe:tf},raw=>{const c=normalize(raw.candle??raw);const now=Date.now();if(!c.closed)return;if(now-c.t>seconds*1000+this.staleMs&&!c.recovered)return;onCandle(c)});if(typeof unsub==='function')this.unsubs.push(unsub);return unsub}
 async disconnect(){for(const f of this.unsubs.splice(0))try{f()}catch(_){}if(this.bridge.disconnect)await this.bridge.disconnect();this.connected=false}
}
function normalize(c={}){const t0=Number(c.t??c.time??c.timestamp??c.from);const t=t0<1e12?t0*1000:t0;return{t,o:Number(c.o??c.open),h:Number(c.h??c.high??c.max),l:Number(c.l??c.low??c.min),c:Number(c.c??c.close),v:Number(c.v??c.volume??0),closed:c.closed===true||c.complete===true||c.isClosed===true,recovered:c.recovered===true||c.backfill===true}}
module.exports={IQOptionBridgeTransport,normalize};
