'use strict';
const assert=require('node:assert/strict');
const EventEmitter=require('events');
const {PythonIQBridge}=require('./python-bridge-client');
const {MotorV2Runtime}=require('./runtime');
const {VERSION}=require('./scenario-selector');
const {direction}=require('./research');

(async()=>{
  const bridge=new PythonIQBridge({timeoutMs:2});
  const processStub={killed:false,stdin:{write(){}},kill(){assert.fail('history timeout killed the shared live session')}};
  bridge.proc=processStub;
  await assert.rejects(bridge.history({symbol:'TEST-OTC',timeframe:'M1'}),/IQ_HISTORY_TIMEOUT/);
  assert.equal(bridge.proc,processStub);
  assert.equal(bridge.pending.size,0);
  const states=[];
  bridge.on('connection-state',m=>states.push(m.type));
  bridge.route({type:'reconnect_wait'});bridge.route({type:'reconnected'});
  assert.deepEqual(states,['reconnect_wait','reconnected']);
  const recoveries=[];
  bridge.on('stream-gap-recovery',m=>recoveries.push(m));
  bridge.route({type:'stream_gap_recovered',symbol:'TEST-OTC',timeframe:'M1',count:2,expected:2,complete:true});
  bridge.route({type:'stream_gap_recovery_error',symbol:'TEST-OTC',timeframe:'M1',message:'fixture'});
  assert.deepEqual(recoveries.map(m=>m.type),['stream_gap_recovered','stream_gap_recovery_error']);

  // An optional shadow model error cannot interrupt storage or existing settlement.
  const t=Date.now()-61000;
  const history=Array.from({length:61},(_,i)=>({t:t-(60-i)*60000,o:10,h:10.02,l:9.99,c:10.01,closed:true}));
  const received=[],paperCalls=[],shadow=[];
  const runtime=new MotorV2Runtime({feed:new EventEmitter(),
    store:{append(e,c){received.push(c)},read(){return history}},
    paper:{onClosedCandle(...args){paperCalls.push(args);return{decision:'ABSTAIN'}},summary(){return{}}}});
  const model={version:VERSION,id:'fixture',symbol:'TEST-OTC',timeframe:'M1',horizon:1,routes:{},trainingEnd:new Date(t-60000).toISOString()};
  assert.equal(runtime.setScenarioModels([{symbol:'TEST-OTC',timeframe:'M1',market:'OTC',candidates:[{model}]}]).length,1);
  Object.defineProperty(model,'routes',{get(){throw new Error('bad shadow fixture')}});
  runtime.on('strategy-selection',e=>shadow.push(e));
  const event={source:'IQ_OPTION',symbol:'TEST-OTC',timeframe:'M1',market:'OTC',assetClass:'FOREX',candle:history.at(-1)};
  runtime.handle(event);
  assert.equal(received.length,1);assert.equal(paperCalls.length,1);
  assert.equal(shadow[0].reason,'SELECTOR_ERROR');
  assert.equal(shadow[0].execution,'NOT_EXECUTED');
  runtime.handle({...event,candle:{...event.candle,t:t+60000,recovered:true}});
  assert.equal(paperCalls[1][2].allowEntry,false);
  runtime.handle({...event,candle:{...event.candle,t:t+180000}});
  const beforeLate=paperCalls.length;
  runtime.handle({...event,candle:{...event.candle,t:t+120000,recovered:true}});
  assert.equal(paperCalls.length,beforeLate,'late recovery must be storage-only');
  assert.equal(received.at(-1).t,t+120000);

  // The EMA/SMA trend guard uses real feature fields, not a missing quant.emaSlope.
  const bullish={maCross:{prevEma5:10,prevSma20:10,ema5:11,sma20:10.1},candlePattern30:{green:18,red:12}};
  assert.equal(direction(bullish,'ma_cross_ema5_sma20_trend',{minMajority:.53}),'CALL');
  assert.equal(direction({...bullish,candlePattern30:{green:12,red:18}},'ma_cross_ema5_sma20_trend',{minMajority:.53}),null);
  assert.equal(direction({maCross:{prevEma5:10,prevSma20:10,ema5:9,sma20:9.9},candlePattern30:{green:12,red:18}},'ma_cross_ema5_sma20_trend',{minMajority:.53}),'PUT');
  console.log('shared-session timeout, shadow isolation, recovered candles and MA trend guards passed');
})().catch(e=>{console.error(e);process.exitCode=1});
