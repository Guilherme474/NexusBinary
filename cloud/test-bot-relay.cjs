const assert=require('node:assert/strict');
const {createBotRelay}=require('./bot-relay');
const url='https://nexus-bot-production-6b40.up.railway.app/api/signal';
const now=Date.UTC(2026,9,5,12,0),calls=[],logs=[];
const options={url,token:'test-secret',clock:()=>now,log:{info:(...x)=>logs.push(x),warn:(...x)=>logs.push(x)},wait:async()=>{},fetchImpl:async(u,o)=>{calls.push({url:u,...o,body:JSON.parse(o.body)});return {ok:true,status:200};}};
(async()=>{
  const relay=createBotRelay(options);
  for(const tf of ['M1','M5'])for(const m of ['REGULAR','OTC']){
    const e={stage:'ENTRY',asset:m==='OTC'?'EUR/USD-OTC':'EUR/USD',direction:'CALL',entryAt:now+60000,timeframe:tf,marketMode:m,profileKey:tf+':'+m};
    assert.equal(await relay.entry(e),true);
    const last=calls.at(-1);assert.equal(last.body.time,'09:01');assert.equal(last.body.expiry,tf);assert.equal(last.body.market,m==='REGULAR'?'MERCADO':'OTC');assert.equal(last.body.signal_id,'OP-'+e.profileKey+'-'+e.entryAt);
    assert.equal(await relay.entry(e),false);assert.equal(await relay.entry({...e,stage:'G1'}),false);assert.equal(await relay.entry({...e,stage:'G2'}),false);
    assert.equal(await relay.result({...e,result:'WIN_G1'}),true);assert.equal(calls.at(-1).body.signal_id,last.body.signal_id);assert.equal(calls.at(-1).url,url.replace('/signal','/nexus-result'));
  }
  const base={stage:'ENTRY',asset:'USD/JPY',direction:'PUT',entryAt:now+60000,timeframe:'M1',marketMode:'REGULAR',profileKey:'other'};
  const count=calls.length;assert.equal(await relay.entry({...base,entryAt:now}),false);assert.equal(await relay.entry({...base,entryAt:now+500}),false);assert.equal(await relay.entry({...base,entryAt:now+60001}),false);assert.equal(await relay.entry({...base,marketMode:'BOTH'}),false);assert.equal(calls.length,count);
  assert.equal(await createBotRelay({...options,url:'https://evil.test/api/signal'}).entry(base),false);assert.equal(calls.length,count);
  let retries=0;const bodies=[];const retry=createBotRelay({...options,fetchImpl:async(u,o)=>{bodies.push(o.body);return {ok:++retries===2,status:retries===2?200:503};}});assert.equal(await retry.entry(base),true);assert.equal(retries,2);assert.equal(bodies[0],bodies[1]);
  retries=0;const denied=createBotRelay({...options,fetchImpl:async()=>{retries++;return {ok:false,status:401};}});assert.equal(await denied.entry(base),false);assert.equal(retries,1);
  // NOVO: falha total (3x 503) não pode bloquear um reenvio posterior do mesmo sinal.
  retries=0;let up=false;const flaky=createBotRelay({...options,fetchImpl:async()=>{retries++;return up?{ok:true,status:200}:{ok:false,status:503};}});
  assert.equal(await flaky.entry(base),false);assert.equal(retries,3);
  up=true;assert.equal(await flaky.entry(base),true);assert.equal(await flaky.entry(base),false);
  // NOVO: 4xx continua sem reenvio automático.
  retries=0;assert.equal(await denied.entry(base),false);assert.equal(retries,0);
  assert(!JSON.stringify(logs).includes('test-secret'));
  console.log('PASS: M1/M5 and Mercado/OTC delivery; stable IDs; confirmed result relay; no G1/G2 duplicate entry; expired/misaligned signals blocked; origin restriction; retry idempotence; auth failure; failed delivery can be resent; no credentials in logs.');
})().catch(e=>{console.error(e);process.exitCode=1;});
