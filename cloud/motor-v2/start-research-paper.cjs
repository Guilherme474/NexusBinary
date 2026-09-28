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
  // EURAUD history repeatedly times out; it remains opt-in via MOTOR_V2_RESEARCH_ASSETS.
  const researchRequested=(process.env.MOTOR_V2_RESEARCH_ASSETS||'').split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);
  const minOtcPairs=Math.max(12,Number(process.env.MOTOR_V2_MIN_OTC_PAIRS||12));
  const researchCountFor=timeframe=>Math.max(1200,Math.min(12000,Number(
    process.env['MOTOR_V2_RESEARCH_'+timeframe+'_CANDLES']||process.env.MOTOR_V2_RESEARCH_CANDLES||
    (timeframe==='M5'?9600:7200))));
  // First live paper candles started after this timestamp. Keep their final replication untouched.
  const researchCutoffUnix=Math.floor(Date.parse('2026-09-28T06:40:00Z')/1000);
  const historyBridge=new PythonIQBridge();
  wireBridge(historyBridge,'historical');
  const historyTransport=new IQOptionBridgeTransport({bridge:historyBridge});
  const historical=new HistoricalValidator({transport:historyTransport});
  const liveBridge=new PythonIQBridge();
  wireBridge(liveBridge,'live');
  liveBridge.on('stream-started',m=>console.log('[MOTOR_V2] STREAM_STARTED '+JSON.stringify({symbol:m.symbol,timeframe:m.timeframe,size:m.size,depth:m.depth})));
  liveBridge.on('stream-gap',m=>console.error('[MOTOR_V2] STREAM_GAP '+JSON.stringify({symbol:m.symbol,timeframe:m.timeframe,after:m.after,before:m.before,missing:m.missing})));
  const transport=new IQOptionBridgeTransport({bridge:liveBridge});
  const universe=new IQOptionUniverse(),feed=new IQOptionFeedAdapter({transport,universe});
  const runtime=new MotorV2Runtime({feed});
  const verifiedEurAud=new Set();
  feed.on('candle',runtime.handle);
  const port=Number(process.env.PORT||3000);
  const http=createDashboard({runtime,historical}).listen(port,'0.0.0.0',()=>console.log('[MOTOR_V2] DASHBOARD_READY port='+port));
  runtime.on('decision',x=>console.log(JSON.stringify({type:'decision',...x})));
  runtime.on('recovered',x=>console.log(JSON.stringify({type:'recovered_candle',...x})));
  runtime.on('rejected',x=>console.error(JSON.stringify({type:'rejected',...x})));

  let historySessionFailed=false;
  try{
    await historyTransport.connect();
    const otcForex=(await historyTransport.listAssets()).filter(a=>a.available&&a.market===marketFocus&&a.assetClass==='FOREX'&&a.timeframes.includes('M1')&&(!requested.length||requested.includes(a.symbol)));
    const assets=(researchRequested.length?otcForex.filter(a=>researchRequested.includes(a.symbol)):otcForex).slice(0,Math.max(minOtcPairs,researchRequested.length));
    if(assets.length<minOtcPairs)throw new Error('OTC_FOREX_UNIVERSE_BELOW_'+minOtcPairs+'_'+assets.length);
    console.log('[MOTOR_V2] RESEARCH_START assets='+assets.length+' M1='+researchCountFor('M1')+' mode=OTC_M1_3MIN_SCORE80_G1 cutoff='+new Date(researchCutoffUnix*1000).toISOString());
    // Finish known pairs before probing the newly added one. A failed history
    // request must not trigger repeated broker logins for unrelated pairs.
    const ordered=[...assets].sort((a,b)=>(a.symbol==='EURAUD-OTC')-(b.symbol==='EURAUD-OTC'));
    researchLoop:for(const asset of ordered)for(const timeframe of ['M1']){
      try{
        if(asset.symbol==='EURAUD-OTC'){
          const probe=await historyTransport.history({symbol:asset.symbol,timeframe,count:120,end:researchCutoffUnix});
          if(probe.length<100)throw new Error('EURAUD_HISTORY_PROBE_INSUFFICIENT');
          console.log('[MOTOR_V2] EURAUD_HISTORY_PROBE_OK tf='+timeframe+' candles='+probe.length);
        }
        const candles=await collectHistory({transport:historyTransport,symbol:asset.symbol,timeframe,count:researchCountFor(timeframe),endTime:researchCutoffUnix,
          maxRetries:asset.symbol==='EURAUD-OTC'?0:2,
          pageSize:asset.symbol==='EURAUD-OTC'?400:800,
          onProgress:event=>{if(event.type==='retry')console.error('[MOTOR_V2] HISTORY_RETRY '+JSON.stringify(event))}});
        const result=historical.runResearch(asset,timeframe,candles);
        if(asset.symbol==='EURAUD-OTC'&&result.status==='OK')verifiedEurAud.add(timeframe);
        console.log('[MOTOR_V2] RESEARCH_COMPLETE '+JSON.stringify({symbol:asset.symbol,timeframe,candles:result.totalCandles,
          fingerprint:result.fingerprint,candidates:result.candidates.filter(c=>c.status!=='INSUFFICIENT_TRAIN')
            .map(c=>({strategy:c.strategy,expiryMinutes:c.expiryMinutes,validationSignals:c.validation.signals,
              validationRate:c.validation.assertividade,confidenceLow:c.validation.confidence95.low,status:c.status}))}));
      }catch(error){
        console.error('[MOTOR_V2] RESEARCH_ERROR symbol='+asset.symbol+' tf='+timeframe+' error='+error.message);
        if(/IQ_HISTORY_TIMEOUT|IQ_BRIDGE_EXIT|EURAUD_HISTORY_PROBE/.test(error.message)){
          historySessionFailed=true;
          break researchLoop;
        }
      }
    }
  }catch(error){historySessionFailed=true;console.error('[MOTOR_V2] HISTORY_SESSION_ERROR '+error.message)}
  finally{await historyTransport.disconnect();console.log('[MOTOR_V2] HISTORICAL_SESSION_CLOSED')}
  await sleep(historySessionFailed?60000:1000);

  let liveRetry=0;
  while(true){
    try{
      const discovered=await feed.connect();
      const livePool=discovered.filter(a=>a.available&&a.market===marketFocus&&a.assetClass==='FOREX'&&a.timeframes.includes('M1')&&(!requested.length||requested.includes(a.symbol)));
      const selected=(researchRequested.length?livePool.filter(a=>researchRequested.includes(a.symbol)):livePool).slice(0,Math.max(minOtcPairs,researchRequested.length));
      for(const a of selected)for(const timeframe of ['M1']){
        try{
          const history=await transport.history({symbol:a.symbol,timeframe,count:120});
          for(const candle of history)runtime.store.append({source:'IQ_OPTION',market:a.market,symbol:a.symbol,timeframe,assetClass:a.assetClass},candle);
          feed.subscribe({symbol:a.symbol,timeframe});
          console.log('[MOTOR_V2] SUBSCRIBED symbol='+a.symbol+' tf='+timeframe+' candles='+history.length);
        }catch(error){console.error('[MOTOR_V2] SUBSCRIPTION_ERROR symbol='+a.symbol+' tf='+timeframe+' error='+error.message)}
      }
      console.log('[MOTOR_V2] LIVE_PAPER_READY assets='+selected.length);
      break;
    }catch(error){
      const delay=Math.min(300000,30000*2**Math.min(liveRetry++,4));
      console.error('[MOTOR_V2] LIVE_CONNECT_RETRY '+error.message+' afterMs='+delay);
      await feed.disconnect();await sleep(delay);
    }
  }
  const stop=async()=>{http.close();feed.off('candle',runtime.handle);await runtime.stop();process.exit(0)};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
})().catch(error=>{console.error('[MOTOR_V2] START_ERROR '+error.stack);process.exit(1)});
