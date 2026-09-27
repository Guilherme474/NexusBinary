'use strict';
const {PythonIQBridge}=require('./python-bridge-client');const {IQOptionBridgeTransport}=require('./iq-option-bridge-transport');const {IQOptionUniverse}=require('./iq-option-universe');const {IQOptionFeedAdapter}=require('./iq-option-feed');const {MotorV2Runtime}=require('./runtime');
(async()=>{const bridge=new PythonIQBridge();
bridge.on('stderr',m=>console.error(JSON.stringify({type:'iq_bridge_stderr',message:String(m).trim()})));
bridge.on('bridge-error',m=>console.error(JSON.stringify({type:'iq_bridge_error',message:m.message||'unknown'})));
bridge.on('exit',code=>console.error(JSON.stringify({type:'iq_bridge_exit',code})));
console.log(JSON.stringify({type:'iq_connecting',source:'IQ_OPTION'}));
const transport=new IQOptionBridgeTransport({bridge});const universe=new IQOptionUniverse();const feed=new IQOptionFeedAdapter({transport,universe});const runtime=new MotorV2Runtime({feed});
runtime.on('decision',x=>console.log(JSON.stringify({type:'decision',...x})));runtime.on('rejected',x=>console.error(JSON.stringify({type:'rejected',...x})));
const requested=(process.env.MOTOR_V2_ASSETS||'').split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);
const discovered=await Promise.race([feed.connect(),new Promise((_,reject)=>setTimeout(()=>reject(new Error('IQ_CONNECT_OR_CATALOG_TIMEOUT')),45000))]);
console.log(JSON.stringify({type:'iq_catalog_ready',assets:discovered.length}));
const selected=discovered.filter(a=>a.available&&(!requested.length||requested.includes(a.symbol)));
let firstCandle=false;
feed.on('candle',x=>{if(!firstCandle){firstCandle=true;console.log(JSON.stringify({type:'first_candle',symbol:x.symbol,timeframe:x.timeframe,market:x.market,t:x.candle&&x.candle.t}))}});
for(const a of selected)for(const timeframe of a.timeframes){feed.subscribe({symbol:a.symbol,timeframe});console.log(JSON.stringify({type:'subscribed',symbol:a.symbol,timeframe}));}
console.log(JSON.stringify({type:'started',source:'IQ_OPTION',assets:selected.length,subscriptions:selected.reduce((n,a)=>n+a.timeframes.length,0),paperOnly:true}));
const stop=async()=>{await runtime.stop();process.exit(0)};process.on('SIGINT',stop);process.on('SIGTERM',stop);
})().catch(e=>{console.error(e);process.exit(1)});
