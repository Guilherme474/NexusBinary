'use strict';
const {PythonIQBridge}=require('./python-bridge-client');
const {IQOptionBridgeTransport}=require('./iq-option-bridge-transport');
const {IQOptionUniverse}=require('./iq-option-universe');
const {IQOptionFeedAdapter}=require('./iq-option-feed');
const {MotorV2Runtime}=require('./runtime');
const {createDashboard}=require('./dashboard');
const {HistoricalValidator}=require('./historical-validator');
const {collectHistory}=require('./history-collector');
const {collectionPlan,timeframesFor}=require('./collection-plan');
const {summarizeCandles}=require('./dataset-quality');
const {summarizeResearchRun}=require('./research-log');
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
  const probeRequested=(process.env.MOTOR_V2_PROBE_ASSETS||'USDMXN-OTC,USDBRL-OTC,CADCHF-OTC,NZDJPY-OTC,GBPCAD-OTC,USDCAD-OTC,GBPCHF-OTC,AUDNZD-OTC,USDNGN-OTC,USDCLP-OTC,PEPE-OTC,RIPPLE-OTC,XAUUSDGOTC,SHIBUSD-OTC').split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);
  const minOtcPairs=Math.max(1,Number(process.env.MOTOR_V2_MIN_OTC_PAIRS||1));
  const prospectiveStart=Date.parse(process.env.MOTOR_V2_PROSPECTIVE_START||'2026-10-01T03:04:36Z');
  const researchCountFor=timeframe=>Math.max(1200,Math.min(12000,Number(
    process.env['MOTOR_V2_RESEARCH_'+timeframe+'_CANDLES']||process.env.MOTOR_V2_RESEARCH_CANDLES||
    (timeframe==='M5'?9600:7200))));
  // First live paper candles started after this timestamp. Keep their final replication untouched.
  const researchCutoffUnix=Math.floor(Date.parse('2026-09-28T06:40:00Z')/1000);
  // Reuse the authenticated connection for history and live paper data.
  // A second login on every restart can trip the broker's request limit.
  const liveBridge=new PythonIQBridge();
  wireBridge(liveBridge,'shared');
  liveBridge.on('connection-state',m=>console.log('[MOTOR_V2] IQ_CONNECTION_STATE '+JSON.stringify(m)));
  const historyTransport=new IQOptionBridgeTransport({bridge:liveBridge});
  const historical=new HistoricalValidator({transport:historyTransport});
  liveBridge.on('stream-started',m=>console.log('[MOTOR_V2] STREAM_STARTED '+JSON.stringify({symbol:m.symbol,timeframe:m.timeframe,size:m.size,depth:m.depth})));
  liveBridge.on('stream-gap',m=>console.error('[MOTOR_V2] STREAM_GAP '+JSON.stringify({symbol:m.symbol,timeframe:m.timeframe,after:m.after,before:m.before,missing:m.missing})));
  liveBridge.on('stream-gap-recovery',m=>{
    const detail={symbol:m.symbol,timeframe:m.timeframe,count:m.count,recoveredTotal:m.recoveredTotal,expected:m.expected,complete:m.complete,final:m.final,phase:m.phase,attempts:m.attempts,nextRetrySeconds:m.nextRetrySeconds,unresolved:m.unresolved,error:m.message,errors:m.errors};
    const log=m.type==='stream_gap_recovery_error'||(m.complete===false&&m.final!==false)?console.error:console.log;
    log('[MOTOR_V2] STREAM_GAP_RECOVERY '+JSON.stringify(detail));
  });
  const transport=new IQOptionBridgeTransport({bridge:liveBridge});
  const universe=new IQOptionUniverse(),feed=new IQOptionFeedAdapter({transport,universe});
  const runtime=new MotorV2Runtime({feed});
  const verifiedEurAud=new Set();
  feed.on('candle',runtime.handle);
  const port=Number(process.env.PORT||3000);
  const http=createDashboard({runtime,historical}).listen(port,'0.0.0.0',()=>console.log('[MOTOR_V2] DASHBOARD_READY port='+port));
  runtime.on('decision',x=>console.log(JSON.stringify({type:'decision',...x})));
  runtime.on('strategy-selection',x=>console.log(JSON.stringify({type:'strategy_selection',...x})));
  runtime.on('recovered',x=>console.log(JSON.stringify({type:'recovered_candle',...x})));
  runtime.on('rejected',x=>console.error(JSON.stringify({type:'rejected',...x})));

  let qualityTimer=null;
  const logDataQuality=plans=>{
    const datasets=plans.map(({asset,timeframe})=>({symbol:asset.symbol,...summarizeCandles(
      runtime.store.read({market:asset.market,symbol:asset.symbol,timeframe}),{timeframe,since:prospectiveStart})}));
    console.log('[MOTOR_V2] DATA_QUALITY '+JSON.stringify({prospectiveStart:new Date(prospectiveStart).toISOString(),datasets}));
  };

  // LIVE must start before historical research so prospective collection is never blocked.
    let liveRetry=0,rateLimitRetry=0;
    while(true){
      try{
        const discovered=await feed.connect();
        const livePool=discovered.filter(a=>a.available&&a.market===marketFocus&&timeframesFor(a).length&&(!requested.length||requested.includes(a.symbol)));
        const selected=researchRequested.length?livePool.filter(a=>researchRequested.includes(a.symbol)):livePool;
        const activePlans=[],unsupportedSymbols=new Set();
        for(const {asset:a,timeframe} of collectionPlan(selected)){
          try{
            const history=await transport.history({symbol:a.symbol,timeframe,count:120});
            for(const candle of history)runtime.store.append({source:'IQ_OPTION',market:a.market,symbol:a.symbol,timeframe,assetClass:a.assetClass},candle);
            feed.subscribe({symbol:a.symbol,timeframe});
            activePlans.push({asset:a,timeframe});
            console.log('[MOTOR_V2] SUBSCRIBED symbol='+a.symbol+' tf='+timeframe+' candles='+history.length);
          }catch(error){
            if(/Unknown active name|KeyError/.test(error.message))unsupportedSymbols.add(a.symbol);
            console.error('[MOTOR_V2] SUBSCRIPTION_ERROR symbol='+a.symbol+' tf='+timeframe+' error='+error.message);
          }
        }
        const activeAssets=new Set(activePlans.map(plan=>plan.asset.symbol));
        console.log('[MOTOR_V2] LIVE_PAPER_READY assets='+activeAssets.size+' subscriptions='+activePlans.length+' timeframes=M1,M5');
        logDataQuality(activePlans);
        qualityTimer=setInterval(()=>logDataQuality(activePlans),60*60*1000);
        qualityTimer.unref?.();
        runtime.unsupportedLiveSymbols=unsupportedSymbols;
        break;
      }catch(error){
        const rateLimited=/HTTP 429|requests_limit_exceeded/.test(error.message);
        const delay=rateLimited
          ?Math.min(7200000,1800000*2**Math.min(rateLimitRetry++,2))
          :Math.min(300000,30000*2**Math.min(liveRetry++,4));
        console.error('[MOTOR_V2] LIVE_CONNECT_RETRY '+error.message+' afterMs='+delay);
        await feed.disconnect();await sleep(delay);
      }
    }
  
  console.log('[MOTOR_V2] LIVE_COLLECTION_ACTIVE research=background');

  // Historical research runs only after LIVE subscriptions are active.
  let historySessionFailed=false,historyRateLimited=false;
  try{
    await historyTransport.connect();
    const otcForex=(await historyTransport.listAssets()).filter(a=>a.available&&a.market===marketFocus&&timeframesFor(a).length&&
      !runtime.unsupportedLiveSymbols?.has(a.symbol)&&(!requested.length||requested.includes(a.symbol)));
    const discoveredBySymbol=new Map(otcForex.map(a=>[a.symbol,a]));
    const probeAssets=probeRequested.filter(s=>!discoveredBySymbol.has(s)).map(symbol=>({symbol,available:true,market:'OTC',assetClass:'FOREX',timeframes:['M1','M5'],source:'IQ_OPTION_PROBE'}));
    const expanded=[...otcForex,...probeAssets];
    const assets=researchRequested.length?expanded.filter(a=>researchRequested.includes(a.symbol)):expanded;
    console.log('[MOTOR_V2] OTC_PROBE_REQUESTED '+JSON.stringify(probeRequested));

    console.log('[MOTOR_V2] RESEARCH_START assets='+assets.length+' M1='+researchCountFor('M1')+' M5='+researchCountFor('M5')+' mode=OTC_M1_M5_MAX_G1 cutoff='+new Date(researchCutoffUnix*1000).toISOString());
    // Finish known pairs before probing the newly added one. A failed history
    // request must not trigger repeated broker logins for unrelated pairs.
    const ordered=[...assets].sort((a,b)=>(a.symbol==='EURAUD-OTC')-(b.symbol==='EURAUD-OTC'));
    let consecutiveHistoryFailures=0;
    researchLoop:for(const asset of ordered)for(const timeframe of ['M5','M1'].filter(tf=>timeframesFor(asset).includes(tf))){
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
        consecutiveHistoryFailures=0;
        if(asset.symbol==='EURAUD-OTC'&&result.status==='OK')verifiedEurAud.add(timeframe);
        console.log('[MOTOR_V2] RESEARCH_COMPLETE '+JSON.stringify(summarizeResearchRun(result)));
      }catch(error){
        console.error('[MOTOR_V2] RESEARCH_ERROR symbol='+asset.symbol+' tf='+timeframe+' error='+error.message);
        const rateLimited=/HTTP 429|requests_limit_exceeded/.test(error.message);
        const sessionFailure=/IQ_HISTORY_TIMEOUT|IQ_BRIDGE_EXIT|EURAUD_HISTORY_PROBE/.test(error.message);
        if(rateLimited){
          historySessionFailed=true;
          historyRateLimited=true;
          break researchLoop;
        }
        if(sessionFailure){
          historySessionFailed=true;
          consecutiveHistoryFailures++;
          if(consecutiveHistoryFailures>=3)break researchLoop;
          await sleep(5000);
        }
      }
    }
  }catch(error){
    historySessionFailed=true;
    historyRateLimited=/HTTP 429|requests_limit_exceeded/.test(error.message);
    console.error('[MOTOR_V2] HISTORY_SESSION_ERROR '+error.message);
  }
  finally{
    // History and live share the session: a research failure must not stop live data.
    console.log('[MOTOR_V2] '+(historySessionFailed?'HISTORICAL_DEGRADED_LIVE_PRESERVED':'HISTORICAL_SESSION_REUSED'));
  }
  console.log('[MOTOR_V2] SCENARIO_MODELS_READY '+JSON.stringify(runtime.setScenarioModels(historical.researchLatest())));
  if(historyRateLimited)console.error('[MOTOR_V2] AUTH_RATE_LIMIT_COOLDOWN minutes=30');
  await sleep(historyRateLimited?1800000:historySessionFailed?60000:1000);

  const stop=async()=>{if(qualityTimer)clearInterval(qualityTimer);http.close();feed.off('candle',runtime.handle);await runtime.stop();process.exit(0)};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
})().catch(error=>{console.error('[MOTOR_V2] START_ERROR '+error.stack);process.exit(1)});
