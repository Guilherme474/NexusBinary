'use strict';
const {PythonIQBridge}=require('./python-bridge-client');const {IQOptionBridgeTransport}=require('./iq-option-bridge-transport');const {IQOptionUniverse}=require('./iq-option-universe');const {IQOptionFeedAdapter}=require('./iq-option-feed');const {MotorV2Runtime}=require('./runtime');
(async()=>{const bridge=new PythonIQBridge();const transport=new IQOptionBridgeTransport({bridge});const universe=new IQOptionUniverse();const feed=new IQOptionFeedAdapter({transport,universe});const runtime=new MotorV2Runtime({feed});
runtime.on('decision',x=>console.log(JSON.stringify({type:'decision',...x})));runtime.on('rejected',x=>console.error(JSON.stringify({type:'rejected',...x})));
const assets=await feed.connect();const requested=(process.env.MOTOR_V2_ASSETS||'').split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);const selected=assets.filter(a=>a.available&&(!requested.length||requested.includes(a.symbol)));for(const a of selected)for(const timeframe of a.timeframes)feed.subscribe({symbol:a.symbol,timeframe});console.log(JSON.stringify({type:'started',source:'IQ_OPTION',assets:selected.length,subscriptions:selected.length*2,paperOnly:true}));
process.on('SIGINT',async()=>{await runtime.stop();process.exit(0)});process.on('SIGTERM',async()=>{await runtime.stop();process.exit(0)});
})().catch(e=>{console.error(e);process.exit(1)});
