const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createPriceAction}=require('./price-action');
const M=60000, M5=5*M, DAY=24*60*M;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-pa-test-'));
try {
  const t=Math.ceil(Date.UTC(2026,10,2,12,0,0)/(3*M))*(3*M);
  const assets={REGULAR:['EUR/USD','GBP/USD'],OTC:['EUR/USD-OTC','GBP/USD-OTC']};
  const minute=Object.create(null),m5=Object.create(null);
  const engine=createPriceAction({
    file:path.join(dir,'state.json'),clock:()=>t,minute,m5,
    available:market=>assets[market]||[],
    metadata:()=>({available:true,payout:90})
  });
  // H1 Reteste now runs only M1, independently for Mercado and OTC.
  for(const tf of ['M1']){
    const entryAt=t;
    for(const market of ['REGULAR','OTC']){
      const asset=assets[market][0];
      engine.ingest(asset,{from:entryAt-M,to:entryAt,open:100,close:101,confirmed:true},'M1');
      for(let d=1;d<=10;d++)engine.ingest(asset,{from:entryAt-d*DAY,to:entryAt-d*DAY+M,open:100,close:101,confirmed:true},'M1');
      for(let i=45;i>=1;i--)engine.ingest(asset,{from:entryAt-i*M5,to:entryAt-(i-1)*M5,open:100,close:100.5,confirmed:true},'M5');
    }
  }
  engine.tick();
  for(const [tf,market] of [['M1','REGULAR'],['M1','OTC']]){
    const snap=engine.snapshot(tf,market);
    assert.ok(snap.operation,tf+' '+market+' must publish a valid signal');
    assert.equal(snap.operation.timeframe,tf);
    assert.equal(snap.operation.market,market);
    assert.equal(snap.operation.internalValidation,false);
    if(tf==='M5'&&market==='OTC')assert.equal(snap.operation.direction,snap.operation.analysis45.direction,'M5 OTC must follow its 45-candle analysis');
  }
  // A marca de envio é persistida para impedir reenvio depois de restart.
  const publishedId=engine.profiles['M1:REGULAR'].operation.id;
  assert.equal(engine.markPublished(publishedId,t,0),true);
  assert.equal(engine.profiles['M1:REGULAR'].operation.signal_sent,true);
  // Resultados que já foram públicos permanecem no histórico, inclusive LOSS consecutivos.
  const persistedPublicId=engine.profiles['M1:OTC'].history[0]?.id;
  const p=engine.profiles['M1:OTC'];
  p.history=[
    {id:'loss-1',entryAt:1,result:'LOSS',finalResult:'PENDING'},
    {id:'loss-2',entryAt:2,result:'LOSS',finalResult:'PENDING'},
    {id:'loss-3',entryAt:3,direct:{result:'LOSS'},finalResult:'PENDING'},
    {id:'win-1',entryAt:4,result:'WIN',finalResult:'PENDING'},
    {id:'loss-4',entryAt:5,result:'LOSS',finalResult:'PENDING'},
    {id:'loss-5',entryAt:6,result:'LOSS',finalResult:'PENDING'},
    {id:'draw-1',entryAt:7,result:'DRAW',finalResult:'PENDING'},
    {id:'loss-6',entryAt:8,result:'LOSS',finalResult:'PENDING'}
  ];
  const cleaned=engine.snapshot('M1','OTC');
  assert.deepEqual(cleaned.history.map(x=>x.id),p.history.map(x=>x.id),
    'H1 Reteste must retain every result that was publicly displayed');
  assert.deepEqual(cleaned.hiddenIds,[]);
  // LOSS público de Mercado M1 permanece no histórico.
  for (const tf of ['M1']) {
    const profile=engine.profiles[tf+':REGULAR'];
    profile.history=[
      {id:tf+'-loss-1',entryAt:11,result:'LOSS'},
      {id:tf+'-loss-2',entryAt:12,result:'LOSS'},
      {id:tf+'-loss-3',entryAt:13,direct:{result:'LOSS'}},
      {id:tf+'-win-1',entryAt:14,result:'WIN'},
      {id:tf+'-loss-4',entryAt:15,result:'LOSS'},
      {id:tf+'-loss-5',entryAt:16,result:'LOSS'}
    ];
    const result=engine.snapshot(tf,'REGULAR');
    assert.deepEqual(result.history.map(x=>x.id),profile.history.map(x=>x.id),
      tf+' Mercado must retain all public LOSS rows');
    assert.deepEqual(result.hiddenIds,[]);
  }
  const restored=createPriceAction({file:path.join(dir,'state.json'),clock:()=>t,available:()=>[],metadata:()=>({available:true})});
  const afterRestart=restored.snapshot('M1','OTC');
  assert.deepEqual(afterRestart.hiddenIds,[],'restart must not restore obsolete LOSS tombstones');
  assert(persistedPublicId&&afterRestart.history.some(x=>x.id===persistedPublicId),
    'a previously published H1 Reteste operation must remain in history after restart');
  assert.equal(restored.profiles['M1:REGULAR'].operation.signal_sent,true,
    'H1 Reteste publication marker must survive restart and prevent resend');
  // A missed close window is consumed permanently: late candle arrival cannot revive it.
  let retryNow=t+40*M;
  const retryEntry=Math.floor(retryNow/(3*M))*(3*M);
  const retryAsset='EUR/USD-OTC',retryMinute=Object.create(null),retryM5=Object.create(null);
  const retry=createPriceAction({clock:()=>retryNow,minute:retryMinute,m5:retryM5,
    available:market=>market==='OTC'?[retryAsset]:[],metadata:()=>({available:true,payout:90})});
  retry.tick(); // First tick is already outside the 5-second publication window.
  assert.equal(retry.snapshot('M1','OTC').operation,null);
  for(let d=1;d<=4;d++)retry.ingest(retryAsset,{from:retryEntry-d*DAY,to:retryEntry-d*DAY+M,open:100,close:101,confirmed:true},'M1');
  retry.ingest(retryAsset,{from:retryEntry-M,to:retryEntry,open:100,close:101,confirmed:true},'M1');
  for(let i=45;i>=1;i--)retry.ingest(retryAsset,{from:retryEntry-i*M5,to:retryEntry-(i-1)*M5,open:100,close:100.5,confirmed:true},'M5');
  retryNow+=6000;retry.tick();
  assert.equal(retry.snapshot('M1','OTC').operation,null,'an expired slot must never be retried or published late');

  // An internal validation LOSS never reaches the public operation, history or callback.
  let callbackCount=0,now=t+20*M;
  const internal=createPriceAction({file:path.join(dir,'internal.json'),clock:()=>now,available:()=>[],onResult:()=>callbackCount++});
  const ip=internal.profiles['M1:OTC'],asset='EUR/USD-OTC',entryAt=now-M;
  internal.ingest(asset,{from:entryAt,to:entryAt+M,open:100,close:99,confirmed:true},'M1');
  ip.qualityWindow=['LOSS','LOSS','LOSS'];ip.qualityPaused=true;ip.validationRequired=true;
  ip.operation={id:'internal-loss',asset,market:'OTC',timeframe:'M1',direction:'CALL',entryAt,expiryAt:entryAt+M,internalValidation:true,status:'DIRECT'};
  now=entryAt+M+1000;internal.tick();
  const hiddenLoss=internal.snapshot('M1','OTC');
  assert.equal(hiddenLoss.operation,null);
  assert.equal(hiddenLoss.history.length,0);
  assert.equal(ip.validationRequired,true);
  assert.equal(callbackCount,0);
  // Internal WINS stay hidden; the gate reopens only when WINS exceed LOSS in the latest four.
  for(let n=1;n<=3;n++){
    const winEntry=now;
    internal.ingest(asset,{from:winEntry,to:winEntry+M,open:100,close:101,confirmed:true},'M1');
    ip.operation={id:'internal-win-'+n,asset,market:'OTC',timeframe:'M1',direction:'CALL',entryAt:winEntry,expiryAt:winEntry+M,internalValidation:true,status:'DIRECT'};
    now=winEntry+M+1000;internal.tick();
    const hiddenWin=internal.snapshot('M1','OTC');
    assert.equal(hiddenWin.operation,null);
    assert.equal(hiddenWin.history.length,0);
    assert.equal(ip.validationRequired,n<3);
  }
  assert.equal(callbackCount,0);
  // Falha em um perfil ou em um único ativo não pode interromper os outros motores.
  let isolatedNow=t+2*DAY;
  const isolatedAssets={REGULAR:['BROKEN/USD','EUR/USD'],OTC:['EUR/USD-OTC','GBP/USD-OTC']};
  const isolated=createPriceAction({
    clock:()=>isolatedNow,
    available:(market,tf)=>{
      if(market==='REGULAR'&&tf==='M1')throw new Error('simulated catalog outage');
      return isolatedAssets[market]||[];
    },
    metadata:(asset)=>{if(asset==='BROKEN/USD')throw new Error('simulated bad asset metadata');return {available:true,payout:90};}
  });
  for(const [tf,market,asset] of [
    ['M1','OTC','EUR/USD-OTC']
  ]){
    const entry=isolatedNow,duration=M;
    isolated.ingest(asset,{from:entry-M,to:entry,open:100,close:101,confirmed:true},'M1');
    for(let d=1;d<=10;d++)isolated.ingest(asset,{from:entry-d*DAY,to:entry-d*DAY+duration,open:100,close:101,confirmed:true},'M1');
    for(let i=45;i>=1;i--)isolated.ingest(asset,{from:entry-i*M5,to:entry-(i-1)*M5,open:100,close:100.5,confirmed:true},'M5');
  }
  isolated.tick();
  assert.equal(isolated.snapshot('M1','REGULAR').operation,null,'failed M1 Mercado catalog must stay isolated');
  assert.ok(isolated.snapshot('M1','OTC').operation,'M1 OTC must run despite M1 Mercado failure');
  // H1 Reteste M1: compare exactly four recent outcomes and keep recovery candidates private.
  for (const [tf,market,asset] of [
    ['M1','REGULAR','EUR/USD'],['M1','OTC','EUR/USD-OTC']
  ]) {
    const duration=tf==='M1'?M:M5;
    let now=t+100*M;
    let resultCallbacks=0;
    const gate=createPriceAction({file:path.join(dir,'gate-'+tf+'-'+market+'.json'),clock:()=>now,
      available:()=>[],metadata:()=>({available:true}),onResult:()=>resultCallbacks++});
    const gp=gate.profiles[tf+':'+market];
    gp.qualityWindow=['LOSS','LOSS','LOSS'];gp.qualityPaused=false;gp.validationRequired=false;
    const publicEntry=now-duration;
    gate.ingest(asset,{from:publicEntry,to:publicEntry+duration,open:100,close:99,confirmed:true},tf);
    const publicOp={id:'public-loss-'+tf+'-'+market,asset,market,marketMode:market,
      timeframe:tf,direction:'CALL',entryAt:publicEntry,expiryAt:publicEntry+duration,status:'DIRECT'};
    gp.operation=publicOp;
    gp.history.unshift({...publicOp,direct:{...publicOp}});
    now=publicEntry+duration+1000;
    gate.tick();
    assert.equal(gp.validationRequired,true,tf+' '+market+' must enter silent validation after public LOSS');
    let snap=gate.snapshot(tf,market);
    assert.equal(snap.operation,null,tf+' '+market+' radar must be hidden during validation');
    assert.equal(snap.radar.signalRejectedReason,'internal_validation');
    assert.equal(snap.history.length,1,'the original public LOSS remains in history');

    const internalLossEntry=now;
    gate.ingest(asset,{from:internalLossEntry,to:internalLossEntry+duration,open:100,close:99,confirmed:true},tf);
    gp.operation={id:'internal-loss-'+tf+'-'+market,asset,market,marketMode:market,
      timeframe:tf,direction:'CALL',entryAt:internalLossEntry,expiryAt:internalLossEntry+duration,
      internalValidation:true,status:'DIRECT'};
    now=internalLossEntry+duration+1000;
    gate.tick();
    snap=gate.snapshot(tf,market);
    assert.equal(gp.validationRequired,true,tf+' '+market+' internal LOSS must keep validation active');
    assert.equal(snap.operation,null);
    assert.equal(snap.history.length,1,'internal LOSS must never enter history');

    for(let n=1;n<=3;n++){
      const internalWinEntry=now;
      gate.ingest(asset,{from:internalWinEntry,to:internalWinEntry+duration,open:100,close:101,confirmed:true},tf);
      gp.operation={id:'internal-win-'+n+'-'+tf+'-'+market,asset,marketMode:market,market,
        timeframe:tf,direction:'CALL',entryAt:internalWinEntry,expiryAt:internalWinEntry+duration,
        internalValidation:true,status:'DIRECT'};
      now=internalWinEntry+duration+1000;
      gate.tick();
      snap=gate.snapshot(tf,market);
      assert.equal(snap.history.length,1,'internal WIN must never enter history');
      assert.equal(snap.operation,null,'validation WIN must never be exposed as an operation');
      assert.equal(gp.validationRequired,n<3,tf+' '+market+' resumes only when WIN exceeds LOSS in the four-result window');
    }
    assert.deepEqual(gp.qualityWindow,['LOSS','WIN','WIN','WIN']);
    assert.equal(resultCallbacks,1,'only the original public LOSS result may trigger callback');

    // Persisted internal state must remain hidden after Cloud restart.
    const stateFile=path.join(dir,'gate-'+tf+'-'+market+'.json');
    fs.writeFileSync(stateFile,JSON.stringify({profiles:{
      [tf+':'+market]:{validationRequired:true,operation:{id:'persisted-internal-'+tf+'-'+market,
        asset,market,marketMode:market,timeframe:tf,direction:'CALL',entryAt:now,
        expiryAt:now+duration,internalValidation:true,status:'DIRECT'},history:[]}
    }}));
    const restored=createPriceAction({file:stateFile,clock:()=>now,
      available:()=>[],metadata:()=>({available:true})});
    const restoredSnapshot=restored.snapshot(tf,market);
    assert.equal(restoredSnapshot.operation,null,tf+' '+market+' restored internal operation must stay hidden');
    assert.equal(restoredSnapshot.radar.signalRejectedReason,'internal_validation');
  }
  // Legacy M5 H1 requests are redirected to the remaining M1 profile.
  assert.equal(engine.snapshot('M5','REGULAR').history.length,engine.snapshot('M1','REGULAR').history.length);
  console.log('PASS: H1 Reteste M1 Mercado/OTC only, 4-day consensus, 20-candle trend, public history preservation, four-result adaptive gate and silent validation');
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
