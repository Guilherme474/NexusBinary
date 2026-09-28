'use strict';
const {PythonIQBridge}=require('./python-bridge-client');const {IQOptionBridgeTransport}=require('./iq-option-bridge-transport');const {IQOptionUniverse}=require('./iq-option-universe');const {IQOptionFeedAdapter}=require('./iq-option-feed');const {MotorV2Runtime}=require('./runtime');const {createDashboard}=require('./dashboard');const {HistoricalValidator}=require('./historical-validator');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function wireBridge(bridge,label){bridge.on('stderr',m=>console.error(JSON.stringify({type:'iq_bridge_stderr',session:label,message:String(m).trim()})));bridge.on('bridge-error',m=>console.error(JSON.stringify({type:'iq_bridge_error',session:label,message:m.message||'unknown'})));bridge.on('exit',code=>console.error('[MOTOR_V2] BRIDGE_EXIT session='+label+' code='+code))}
(async()=>{
 console.log('[MOTOR_V2] HISTORICAL_SESSION_CONNECTING');
 const historyBridge=new PythonIQBridge();wireBridge(historyBridge,'historical');
 const historyTransport=new IQOptionBridgeTransport({bridge:historyBridge});await historyTransport.connect();
 const historical=new HistoricalValidator({transport:historyTransport});
 const assets=await historyTransport.listAssets();const requested=(process.env.MOTOR_V2_ASSETS||'').split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);const selected=assets.filter(a=>a.available&&(!requested.length||requested.includes(a.symbol)));
 console.log('[MOTOR_V2] HISTORICAL_SESSION_READY assets='+selected.length);
 for(const a of selected)for(const timeframe of a.timeframes){try{const r=await historical.runAsset(a,timeframe,{count:Number(process.env.MOTOR_V2_BACKTEST_CANDLES||1000)});console.log(`[MOTOR_V2] BACKTEST symbol=${a.symbol} tf=${timeframe} market=${a.market} candles=${r.totalCandles}/${r.requestedCandles} signals=${r.signals} accuracy=${r.accuracy==null?'NA':(r.accuracy*100).toFixed(2)+'%'}`);await sleep(750)}catch(e){console.error(`[MOTOR_V2] BACKTEST_ERROR symbol=${a.symbol} tf=${timeframe} error=${e.message}`);await sleep(1500)}}
 await historyTransport.disconnect();console.log('[MOTOR_V2] HISTORICAL_SESSION_CLOSED');await sleep(1500);

 console.log('[MOTOR_V2] LIVE_SESSION_CONNECTING');
 const bridge=new PythonIQBridge();wireBridge(bridge,'live');bridge.on('stream-started',m=>console.log(`[MOTOR_V2] STREAM_STARTED symbol=${m.symbol} tf=${m.timeframe}`));
 let emptySeen=new Set();bridge.on('stream-empty',m=>{const k=m.symbol+':'+m.timeframe;if(!emptySeen.has(k)){emptySeen.add(k);console.log(`[MOTOR_V2] STREAM_EMPTY symbol=${m.symbol} tf=${m.timeframe}`)}});
 const transport=new IQOptionBridgeTransport({bridge});const universe=new IQOptionUniverse();const feed=new IQOptionFeedAdapter({transport,universe});const runtime=new MotorV2Runtime({feed});feed.on('candle',runtime.handle);
 const port=Number(process.env.PORT||3000);const http=createDashboard({runtime,historical}).listen(port,'0.0.0.0',()=>console.log('[MOTOR_V2] DASHBOARD_READY port='+port));
 runtime.on('decision',x=>console.log(JSON.stringify({type:'decision',...x})));runtime.on('rejected',x=>console.error(JSON.stringify({type:'rejected',...x})));
 const discovered=await Promise.race([feed.connect(),new Promise((_,reject)=>setTimeout(()=>reject(new Error('IQ_CONNECT_TIMEOUT')),45000))]);console.log(`[MOTOR_V2] UNIVERSE_READY assets=${discovered.length}`);
 const liveSelected=discovered.filter(a=>a.available&&(!requested.length||requested.includes(a.symbol)));let firstCandle=false;feed.on('candle',x=>{if(!firstCandle){firstCandle=true;console.log(`[MOTOR_V2] FIRST_CANDLE symbol=${x.symbol} tf=${x.timeframe} market=${x.market} t=${x.candle&&x.candle.t}`)}});
 for(const a of liveSelected)for(const timeframe of a.timeframes){try{const history=await transport.history({symbol:a.symbol,timeframe,count:120});for(const candle of history)runtime.store.append({source:'IQ_OPTION',market:a.market,symbol:a.symbol,timeframe,assetClass:a.assetClass},candle);console.log(`[MOTOR_V2] HISTORY_LOADED symbol=${a.symbol} tf=${timeframe} candles=${history.length}`)}catch(e){console.error(`[MOTOR_V2] HISTORY_ERROR symbol=${a.symbol} tf=${timeframe} error=${e.message}`)}feed.subscribe({symbol:a.symbol,timeframe});console.log(`[MOTOR_V2] SUBSCRIBED symbol=${a.symbol} tf=${timeframe}`)}
 console.log(`[MOTOR_V2] STARTED assets=${liveSelected.length} subscriptions=${liveSelected.reduce((n,a)=>n+a.timeframes.length,0)} paperOnly=true`);
 const stop=async()=>{http.close();feed.off('candle',runtime.handle);await runtime.stop();process.exit(0)};process.on('SIGINT',stop);process.on('SIGTERM',stop);
})().catch(e=>{console.error(e);process.exit(1)});