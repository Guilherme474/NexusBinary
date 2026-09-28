'use strict';
const {PythonIQBridge}=require('./python-bridge-client');
const {IQOptionBridgeTransport}=require('./iq-option-bridge-transport');
const {IQOptionUniverse}=require('./iq-option-universe');
const {IQOptionFeedAdapter}=require('./iq-option-feed');
const {MotorV2Runtime}=require('./runtime');
const {createDashboard}=require('./dashboard');
const {HistoricalValidator}=require('./historical-validator');
const {collectHistory}=require('./history-collector');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function wireBridge(bridge,label){
  let errors=0;
  bridge.on('stderr',message=>{
    if(!/ERROR|Traceback/i.test(message)||errors++>=8)return;
    console.error('[MOTOR_V2] IQ_BRIDGE_STDERR session='+label+' message='+String(message).trim().slice(0,240));
  });
  bridge.on('bridge-error',m=>console.error('[MOTOR_V2] IQ_BRIDGE_ERROR session='+label+' message='+String(m.message).slice(0,240)));
}
(async()=>{
  const marketFocus='OTC';
  const requested=(process.env.MOTOR_V2_ASSETS||'').split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);
  const researchRequested=(process.env.MOTOR_V2_RESEARCH_ASSETS||'EURAUD-OTC,EURJPY-OTC,EURUSD-OTC,EURGBP-OTC,GBPUSD-OTC,USDJPY-OTC').split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);
  const researchCountFor=timeframe=>Math.max(1200,Math.min(12000,Number(
    process.env['MOTOR_V2_RESEARCH_'+timeframe+'_CANDLES']||process.env.MOTOR_V2_RESEARCH_CANDLES||
    (timeframe==='M5'?9600:7200))));
  const historyBridge=new PythonIQBridge();
  wireBridge(historyBridge,'historical');
  const historyTransport=new IQOptionBridgeTransport({bridge:historyBridge});
  const historical=new HistoricalValidator({transport:historyTransport});
  const liveBridge=new PythonIQBridge();
  wireBridge(liveBridge,'live');
  const transport=new IQOptionBridgeTransport({bridge:liveBridge});
  const universe=new IQOptionUniverse(),feed=new IQOptionFeedAdapter({transport,universe});
  const runtime=new MotorV2Runtime({feed});
  feed.on('candle',runtime.handle);
  const port=Number(process.env.PORT||3000);
  const http=createDashboard({runtime,historical}).listen(port,'0.0.0.0',()=>console.log('[MOTOR_V2] DASHBOARD_READY port='+port));
  runtime.on('decision',x=>console.log(JSON.stringify({type:'decision',...x})));
  runtime.on('rejected',x=>console.error(JSON.stringify({type:'rejected',...x})));

  try{
    await historyTransport.connect();
    const assets=(await historyTransport.listAssets()).filter(a=>a.available&&a.market===marketFocus&&
      (!requested.length||requested.includes(a.symbol))&&researchRequested.includes(a.symbol));
    console.log('[MOTOR_V2] RESEARCH_START assets='+assets.length+' M5='+researchCountFor('M5')+' M1='+researchCountFor('M1'));
    // The M5 branch was most promising. Process it before M1, with no LIVE session active.
    for(const timeframe of ['M5','M1'])for(const asset of assets){
      try{
        const candles=await collectHistory({transport:historyTransport,symbol:asset.symbol,timeframe,count:researchCountFor(timeframe),
          onProgress:event=>{if(event.type==='retry')console.error('[MOTOR_V2] HISTORY_RETRY '+JSON.stringify(event))}});
        const result=historical.runResearch(asset,timeframe,candles);
        console.log('[MOTOR_V2] RESEARCH_COMPLETE '+JSON.stringify({symbol:asset.symbol,timeframe,candles:result.totalCandles,
          fingerprint:result.fingerprint,candidates:result.candidates.filter(c=>c.status!=='INSUFFICIENT_TRAIN')
            .map(c=>({strategy:c.strategy,expiryMinutes:c.expiryMinutes,validationSignals:c.validation.signals,
              validationRate:c.validation.assertividade,confidenceLow:c.validation.confidence95.low,status:c.status}))}));
      }catch(error){console.error('[MOTOR_V2] RESEARCH_ERROR symbol='+asset.symbol+' tf='+timeframe+' error='+error.message)}
    }
  }catch(error){console.error('[MOTOR_V2] HISTORY_SESSION_ERROR '+error.message)}
  finally{await historyTransport.disconnect();console.log('[MOTOR_V2] HISTORICAL_SESSION_CLOSED')}
  await sleep(1000);

  while(true){
    try{
      const discovered=await feed.connect();
      const selected=discovered.filter(a=>a.available&&a.market===marketFocus&&(!requested.length?researchRequested.includes(a.symbol):requested.includes(a.symbol)));
      for(const a of selected)for(const timeframe of a.timeframes){
        try{
          const history=await transport.history({symbol:a.symbol,timeframe,count:120});
          for(const candle of history)runtime.store.append({source:'IQ_OPTION',market:a.market,symbol:a.symbol,timeframe,assetClass:a.assetClass},candle);
          feed.subscribe({symbol:a.symbol,timeframe});
          console.log('[MOTOR_V2] SUBSCRIBED symbol='+a.symbol+' tf='+timeframe+' candles='+history.length);
        }catch(error){console.error('[MOTOR_V2] SUBSCRIPTION_ERROR symbol='+a.symbol+' tf='+timeframe+' error='+error.message)}
      }
      console.log('[MOTOR_V2] LIVE_PAPER_READY assets='+selected.length);
      break;
    }catch(error){console.error('[MOTOR_V2] LIVE_CONNECT_RETRY '+error.message);await feed.disconnect();await sleep(10000)}
  }
  const stop=async()=>{http.close();feed.off('candle',runtime.handle);await runtime.stop();process.exit(0)};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
})().catch(error=>{console.error('[MOTOR_V2] START_ERROR '+error.stack);process.exit(1)});
