// H1 Reteste M1 OTC: após LOSS público, o próximo candidato é validado só internamente.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {createPriceAction}=require('./price-action');
const {createBotRelay}=require('./bot-relay');
const M=60000,M5=5*M,DAY=86400000;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-h1-postloss-'));
const ASSET='EUR/USD-OTC';

function harness(name,{market='OTC',tf='M1',asset=ASSET}={}){
  const h={now:Date.UTC(2026,10,10,12,0,5),results:[],file:path.join(dir,name+'.json')};
  const make=()=>createPriceAction({file:h.file,clock:()=>h.now,available:m=>m===market?[asset]:[],
    metadata:()=>({available:true,payout:90}),onResult:r=>h.results.push({id:r.operation.id,result:r.result})});
  h.pa=make();
  h.restart=()=>{h.pa=make();h.feed();};
  h.profile=()=>h.pa.profiles[tf+':'+market];
  h.feed=()=>{
    const dur=tf==='M5'?M5:M;
    for(let s=0;s<80;s++){const e=Math.floor(h.now/dur)*dur+s*dur;
      for(let d=1;d<=4;d++)h.pa.ingest(asset,{from:e-d*DAY,to:e-d*DAY+dur,open:100,close:101,confirmed:true},tf);}
    const b=Math.floor(h.now/M5)*M5;
    for(let i=0;i<30;i++){const f=b-i*M5;h.pa.ingest(asset,{from:f,to:f+M5,open:100+(30-i)*.01,close:100.5+(30-i)*.01,confirmed:true},'M5');}
  };
  h.outcomes=[];h.decided=new Map();
  // Confirma o candle de cada operação vencida com o resultado programado (W/L).
  h.settleCandles=()=>{
    const p=h.profile(),dur=tf==='M5'?M5:M;
    for(const op of [p.operation,p.queuedOperation]){
      if(!op||h.now<op.expiryAt)continue;
      if((h.pa.stores[tf][asset]||[]).some(c=>c.from===op.entryAt&&c.confirmed))continue;
      if(!h.decided.has(op.id))h.decided.set(op.id,h.outcomes.shift()||'W');
      const loss=h.decided.get(op.id)==='L',up=op.direction==='CALL'?!loss:loss;
      h.pa.ingest(asset,{from:op.entryAt,to:op.entryAt+dur,open:100,close:up?101:99,confirmed:true},tf);
    }
  };
  h.step=(ms=5000)=>{h.now+=ms;h.settleCandles();h.pa.tick();};
  // Avança até a condição, devolvendo o snapshot público.
  h.until=(cond,limit=3*3600*1000)=>{for(let t=0;t<limit;t+=5000){h.step();if(cond())return true;}throw new Error('condition not reached');};
  h.snap=()=>h.pa.snapshot(tf,market);
  h.feed();
  return h;
}
// Nada do candidato interno pode ser visto por nenhuma saída pública do motor.
function assertNoPublicLeak(h,label){
  const s=h.snap(),p=h.profile(),op=p.operation;
  assert.ok(op&&op.internalValidation===true,label+': esperado candidato interno');
  assert.equal(s.operation,null,label+': operação pública');
  assert.equal(s.radar.best,null,label+': radar.best');
  assert.deepEqual(s.radar.opportunities,[],label+': radar.opportunities');
  assert.equal(s.profiles['M1:OTC'].operation,null,label+': perfis');
  assert.equal(s.profiles['M1:OTC'].radar.best,null,label+': perfis.radar');
  for(const id of [op.id,p.queuedOperation?.id].filter(Boolean))
    assert.ok(!s.history.some(r=>r.id===id),label+': histórico público '+id);
  assert.equal(h.pa.isPublicOperation(p,op),false,label+': isPublicOperation');
}

try{
  // (1) LOSS público -> próximo candidato fica interno em radar/histórico/saídas.
  const a=harness('loss');
  a.outcomes=Array(30).fill('L');
  a.until(()=>a.profile().operation&&a.profile().operation.internalValidation===false);
  const first=a.profile().operation;
  assert.equal(a.snap().operation.id,first.id);
  assert.ok(a.snap().radar.best||a.snap().radar.opportunities.length,'sinal normal inicial aparece no radar');
  a.until(()=>a.profile().operation&&a.profile().operation.internalValidation===true);
  assert.deepEqual(a.results,[{id:first.id,result:'LOSS'}]);
  assert.equal(a.profile().validationRequired,true);
  assertNoPublicLeak(a,'após LOSS público');
  const publicIds=a.snap().history.map(r=>r.id);
  assert.deepEqual(publicIds,[first.id],'histórico público só tem o sinal LOSS original');

  // (2) validação interna LOSS continua oculta, ciclo após ciclo, sem callback/bot/push.
  const seenInternal=new Set();
  for(let cycle=0;cycle<4;cycle++){
    const id=a.profile().operation.id;seenInternal.add(id);
    a.until(()=>a.profile().operation?.id!==id||!a.profile().operation);
    if(a.profile().operation)assertNoPublicLeak(a,'ciclo '+cycle);
    else a.until(()=>a.profile().operation);
    assert.equal(a.profile().validationRequired,true);
    assert.deepEqual(a.snap().history.map(r=>r.id),publicIds);
    assert.equal(a.results.length,1,'resultado interno não chama onResult');
  }
  assert.ok(seenInternal.size>=4);

  // Estado persiste entre reinícios: continua oculto.
  a.restart();
  assert.equal(a.profile().validationRequired,true);
  assert.equal(a.snap().operation,null);
  assert.deepEqual(a.snap().history.map(r=>r.id),publicIds);
  a.step();
  if(a.profile().operation)assertNoPublicLeak(a,'após reinício');

  // Saídas do servidor: push e Nexus Bot nunca recebem candidato interno.
  const calls=[];
  const relay=createBotRelay({url:'https://nexus-bot-production-6b40.up.railway.app/api/signal',token:'x',clock:()=>a.now,
    log:{info(){},warn(){}},wait:async()=>{},fetchImpl:async(u,o)=>{calls.push(JSON.parse(o.body));return {ok:true,status:200};}});
  const internalOp=a.profile().operation||{asset:ASSET,direction:'CALL',timeframe:'M1',market:'OTC',entryAt:a.now+120000-(a.now%M),internalValidation:true};
  const entryPayload={stage:'ENTRY',asset:ASSET,direction:'CALL',entryAt:Math.ceil((a.now+120000)/M)*M,timeframe:'M1',marketMode:'OTC',profileKey:'PRICE_ACTION:M1:OTC'};
  (async()=>{
    assert.equal(await relay.entry({...entryPayload,internalValidation:true}),false);
    assert.equal(await relay.result({...entryPayload,result:'LOSS',internalValidation:true}),false);
    assert.equal(calls.length,0,'Nexus Bot não recebeu nada interno');
    assert.equal(await relay.entry(entryPayload),true,'sinal público normal continua chegando ao Bot');
    assert.equal(calls.length,1);
  })().catch(e=>{console.error(e);process.exitCode=1;});
  void internalOp;

  // Integração com server.js: publishPriceActionEntries não emite push/Bot para operação interna.
  const app={use(){},disable(){},get(){},post(){},patch(){},delete(){},listen(){}};
  const express=()=>app;express.json=()=>()=>{};
  class WebSocket{static OPEN=1;}
  const fakeFs={existsSync:()=>false,mkdirSync(){},readFileSync(){throw Error('ENOENT')},writeFileSync(){},renameSync(){},readdirSync:()=>[],unlinkSync(){}};
  const ctx={assert,process:{env:{DATA_DIR:'/test'},on(){},exit(){}},__dirname:'/test',Buffer,URL,URLSearchParams,
    setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},console:{log(){},warn(){},error(){}},
    require:n=>n==='express'?express:n==='ws'?WebSocket:n==='fs'?fakeFs:require(n)};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'server.js'),'utf8'),ctx);
  vm.runInContext(`
    var __entries=[],__pushes=[];
    botRelay.entry=e=>{__entries.push(e);return Promise.resolve(false);};
    sendPriceActionWebPush=async op=>{__pushes.push(op.id);};
    const mk=(id,internal)=>({id,asset:'EUR/USD-OTC',direction:'CALL',timeframe:'M1',market:'OTC',entryAt:Date.now()+120000,internalValidation:internal});
    const p=priceAction.profiles['M1:OTC'];
    p.validationRequired=true;
    p.operation=mk('internal-1',true);
    publishPriceActionEntries();
    assert.equal(__entries.length,0);assert.equal(__pushes.length,0);
    p.validationRequired=false;
    p.operation=mk('public-1',false);
    publishPriceActionEntries();
    assert.deepEqual(__pushes,['public-1']);assert.equal(__entries.length,1);
    p.operation=null;
  `,ctx);

  // (3) validação interna positiva libera somente o sinal subsequente.
  const w=harness('win');
  w.outcomes=['L','W','L','L'];
  w.until(()=>w.profile().operation&&w.profile().operation.internalValidation===false);
  const lost=w.profile().operation;
  w.until(()=>w.profile().operation?.internalValidation===true);
  const validation=w.profile().operation;
  assertNoPublicLeak(w,'validação em curso');
  w.until(()=>w.profile().validationRequired===false);
  assert.ok(!w.snap().history.some(r=>r.id===validation.id),'validação positiva nunca vira histórico');
  assert.equal(w.results.length,1,'validação positiva não chama onResult');
  // O primeiro sinal público depois da validação é o subsequente (entrada posterior à validação).
  w.until(()=>w.profile().operation&&w.profile().operation.internalValidation===false);
  const released=w.profile().operation;
  assert.ok(released.entryAt>validation.entryAt&&released.id!==validation.id&&released.id!==lost.id);
  assert.equal(w.snap().operation.id,released.id);
  assert.deepEqual(w.snap().history.map(r=>r.id).sort(),[lost.id,released.id].sort());
  // E se esse sinal público der LOSS, o gate volta a fechar.
  w.until(()=>w.profile().validationRequired===true);
  assert.equal(w.results.length,2);
  w.until(()=>w.profile().operation);
  assertNoPublicLeak(w,'novo ciclo após segundo LOSS');

  // Estado legado (sem a flag) com último resultado LOSS reconstrói o gate; candidato pendente não é público.
  const legacyFile=path.join(dir,'legacy.json');
  const t0=Date.UTC(2026,10,10,12,0,0);
  const row=(id,result,at)=>({id,asset:ASSET,market:'OTC',timeframe:'M1',entryAt:at,expiryAt:at+M,result,finalResult:result,direct:{result}});
  const pending={...row('H1R-M1:OTC-pending','PENDING',t0+M),internalValidation:false,direction:'CALL'};
  fs.writeFileSync(legacyFile,JSON.stringify({version:2,profiles:{'M1:OTC':{key:'M1:OTC',history:[pending,row('l1','LOSS',t0-10*M),row('w0','WIN',t0-20*M)],operation:pending}}}));
  const restored=createPriceAction({file:legacyFile,clock:()=>t0,available:()=>[]});
  assert.equal(restored.profiles['M1:OTC'].validationRequired,true,'gate reconstruído do histórico');
  const rs=restored.snapshot('M1','OTC');
  assert.equal(rs.operation,null);
  assert.ok(!rs.history.some(r=>r.id==='H1R-M1:OTC-pending'));

  // (4) Demais perfis inalterados: sem reconstrução de gate legado, sem filtros do M1 OTC.
  for(const [tf,market] of [['M1','REGULAR'],['M5','REGULAR'],['M5','OTC']]){
    const key=tf+':'+market,f=path.join(dir,'other-'+tf+market+'.json');
    fs.writeFileSync(f,JSON.stringify({version:2,historyInversionApplied:true,profiles:{[key]:{key,history:[{...pending,id:'p-'+key,timeframe:tf,market},row('l-'+key,'LOSS',t0-10*M)],operation:null}}}));
    const other=createPriceAction({file:f,clock:()=>t0,available:()=>[]});
    assert.equal(other.profiles[key].validationRequired,false,key+' mantém comportamento anterior');
    assert.ok(other.snapshot(tf,market).history.some(r=>r.id==='p-'+key),key+' histórico intacto');
    // radar e operação públicos passam sem filtro
    const prof=other.profiles[key];
    prof.latestScan={event:'scan',best:{asset:'X'},opportunities:[{asset:'X'}],signalAccepted:true};
    prof.operation={id:'op-'+key,asset:'X',timeframe:tf,market,direction:'CALL',entryAt:t0,expiryAt:t0+M,internalValidation:false};
    const snap=other.snapshot(tf,market);
    assert.equal(snap.operation.id,'op-'+key);assert.equal(snap.radar.best.asset,'X');
    assert.equal(other.isPublicOperation(prof,prof.operation),true);
  }
  // M1 Mercado e M5 OTC continuam publicando sinais normalmente e a direção M5 OTC segue invertida.
  for(const [tf,market,asset] of [['M1','REGULAR','EUR/USD'],['M5','OTC',ASSET]]){
    const o=harness('norm-'+tf+market,{market,tf,asset});
    o.outcomes=['W','W'];
    o.until(()=>o.profile().operation);
    assert.equal(o.snap().operation.internalValidation,false);
    assert.equal(o.snap().operation.direction,tf==='M5'&&market==='OTC'?'PUT':'CALL');
  }
  console.log('PASS: H1 Reteste M1 OTC post-LOSS gate: candidate hidden from radar/history/push/Nexus Bot, internal LOSS stays hidden, internal WIN releases only the next signal, state survives restart, other profiles unchanged');
}finally{
  setTimeout(()=>fs.rmSync(dir,{recursive:true,force:true}),500);
}
