const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {createPriceAction}=require("./price-action");
const {CONFIG,evaluateM1Trendline}=require("./h1-retest-m1-strategy");
const M=60000,M5=5*M;

function fixture(asset,entryAt){
  const m1=[];
  for(let i=0;i<100;i++){
    const from=entryAt-(100-i)*M,close=100+i*0.1;
    m1.push({asset,from,to:from+M,open:close-0.05,close,high:close+0.2,low:close-0.25,confirmed:true});
  }
  // Dois fundos ascendentes que definem a LTA.
  m1[20]={...m1[20],open:101.9,close:102,high:102.2,low:100};
  m1[50]={...m1[50],open:104.9,close:105,high:105.2,low:103};
  // Terceiro toque atual com pavio inferior e fechamento acima da linha.
  m1[99]={...m1[99],open:108.1,close:108.15,high:108.25,low:107.9};
  const m5=[];
  for(let i=0;i<60;i++){
    const from=entryAt-(60-i)*M5,close=104+i*0.1;
    m5.push({asset,from,to:from+M5,open:close-0.05,close,high:close+0.1,low:close-0.1,confirmed:true});
  }
  return {m1,m5};
}

const entryAt=Date.UTC(2026,11,6,12,0,0);
const regular=fixture("EUR/USD",entryAt);
const evaluated=evaluateM1Trendline({m1:regular.m1,m5:regular.m5,entryAt});
assert.equal(CONFIG.pivotN,3);
assert.equal(CONFIG.lookback,100);
assert.equal(CONFIG.channelEnabled,false);
assert.equal(evaluated.ok,true,JSON.stringify(evaluated));
assert.equal(evaluated.direction,"CALL");
assert.equal(evaluated.strategyType,"TENDENCIA");
assert.equal(evaluated.lineTouches,3);
assert.ok(evaluated.rsi>40);
assert.equal(evaluated.triggerType,"PAVIO_REJEICAO");

// Um fechamento além da LTA invalida a linha e impede o sinal.
const brokenLine=regular.m1.map(c=>({...c}));
brokenLine[99]={...brokenLine[99],open:108.1,close:107.85,high:108.25,low:107.75};
const rejected=evaluateM1Trendline({m1:brokenLine,m5:regular.m5,entryAt});
assert.equal(rejected.ok,false);
assert.equal(rejected.reason,"NO_VALID_THIRD_TRENDLINE_TOUCH");

// O motor roda Mercado e OTC separadamente, com um único resultado e sem Gale.
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"nexus-h1-m1-"));
try{
  let now=entryAt+1000;
  const assets={REGULAR:["EUR/USD"],OTC:["EUR/USD-OTC"]};
  const engine=createPriceAction({file:path.join(dir,"state.json"),clock:()=>now,
    available:market=>assets[market]||[],metadata:()=>({available:true,payout:90})});
  for(const asset of [...assets.REGULAR,...assets.OTC]){
    const data=fixture(asset,entryAt);
    engine.ingestHistory(asset,data.m1,"M1");
    engine.ingestHistory(asset,data.m5,"M5");
  }
  engine.tick();
  for(const market of ["REGULAR","OTC"]){
    const op=engine.snapshot("M1",market).operation;
    assert.ok(op,market+" must produce the third-touch signal");
    assert.equal(op.timeframe,"M1");
    assert.equal(op.entryAt,entryAt+M);
    assert.equal(op.detected_at,entryAt);
    assert.equal(op.market,market);
    assert.equal(op.recoveryMode,"NONE");
    assert.equal(op.strategyType,"TENDENCIA");
    assert.equal(op.lineTouches,3);
    assert.equal(op.expiryCandles,1);
    assert.equal(op.direction,"CALL");
  }
  const publicOp=engine.profiles["M1:REGULAR"].operation;
  assert.equal(engine.markPublished(publicOp.id,now,1),true);
  assert.equal(engine.profiles["M1:REGULAR"].operation.signal_sent,true);

  // A entrada é a abertura do candle seguinte; o fechamento determina WIN/LOSS.
  engine.ingest("EUR/USD",{from:entryAt+M,to:entryAt+2*M,open:108.15,close:108.3,high:108.35,low:108.05,confirmed:true},"M1");
  now=entryAt+2*M+1000;
  engine.tick();
  const settled=engine.snapshot("M1","REGULAR").history.find(x=>x.id===publicOp.id);
  assert.equal(settled.result,"WIN");
  assert.equal(settled.finalResult,"WIN");
  assert.equal(settled.g1,null);
  assert.equal(settled.g2,null);
  assert.equal(settled.aiRisk,undefined,"H1 Reteste must not attach historical AI risk scores");
  assert.equal(engine.profiles["M1:REGULAR"].postLossValidationPending,false);

  // Legacy adaptive-AI pauses from saved state must not survive migration.
  const legacyFile=path.join(dir,"legacy-ai-state.json");
  fs.writeFileSync(legacyFile,JSON.stringify({version:2,profiles:{
    "M1:REGULAR":{qualityPaused:true,validationRequired:true,qualityWindow:["LOSS","LOSS","LOSS","LOSS"],
      aiLearning:{outcomes:["LOSS","LOSS","LOSS","LOSS","LOSS","LOSS"],lossStreak:6},history:[]}
  }}));
  const migrated=createPriceAction({file:legacyFile,clock:()=>now,available:()=>[],metadata:()=>({})});
  assert.equal(migrated.profiles["M1:REGULAR"].postLossValidationPending,false,
    "old AI/history pauses must be cleared instead of blocking signals after restart");
  assert.equal(migrated.profiles["M1:REGULAR"].validationRequired,false);

  // Um tick fora da janela de 5 segundos consome o minuto e não publica atrasado.
  let lateNow=entryAt+6000;
  const late=createPriceAction({clock:()=>lateNow,available:()=>["EUR/USD"],metadata:()=>({available:true})});
  const lateData=fixture("EUR/USD",entryAt);
  late.ingestHistory("EUR/USD",lateData.m1,"M1");
  late.ingestHistory("EUR/USD",lateData.m5,"M5");
  late.tick();
  assert.equal(late.snapshot("M1","REGULAR").operation,null);
  console.log("PASS: H1 Reteste M1 trendline third-touch, M5 EMA50, RSI, one-shot result, REGULAR/OTC isolation and late-signal rejection");
}finally{
  fs.rmSync(dir,{recursive:true,force:true});
}


// H1 Reteste M5: quatro candles históricos do mesmo horário e publicação 2 min antes.
{
  const testDir=fs.mkdtempSync(path.join(os.tmpdir(),"nexus-h1-m5-"));
  try{
    const m5Asset="EUR/USD-OTC";
    const m5EntryAt=Date.UTC(2026,11,6,12,0,0);
    const analysisAt=m5EntryAt-10*M;
    const rows=[];
    for(let day=1;day<=4;day++){
      const from=analysisAt-day*86400000;
      rows.push({asset:m5Asset,from,to:from+M5,open:1.1,close:1.101,high:1.102,low:1.099,confirmed:true});
    }
    let m5Now=m5EntryAt-2*M+1000;
    const m5StateFile=path.join(testDir,"state.json");
    const m5Engine=createPriceAction({file:m5StateFile,clock:()=>m5Now,
      available:market=>market==="OTC"?[m5Asset]:[],metadata:()=>({available:true,payout:90})});
    m5Engine.ingestHistory(m5Asset,rows,"M5");
    m5Engine.tick();
    const m5Op=m5Engine.snapshot("M5","OTC").operation;
    assert.ok(m5Op,"M5 OTC should publish from four same-color historical candles");
    assert.equal(m5Op.strategyType,"CONSENSO_4_DIAS");
    assert.deepEqual(m5Op.historicalColors,["CALL","CALL","CALL","CALL"]);
    assert.equal(m5Op.entryAt,m5EntryAt);
    assert.equal(m5Op.detected_at,m5EntryAt-2*M);
    assert.equal(m5Op.expiryAt,m5EntryAt+M5);
    assert.equal(m5Op.recoveryMode,"NONE");
    m5Engine.setHistoryProgress({M5:{OTC:{loadedAssets:1,totalAssets:1,progressPct:100}}});
    assert.equal(m5Engine.snapshot("M5","OTC").historyProgress.M5.OTC.progressPct,100);
    const restarted=createPriceAction({file:m5StateFile,clock:()=>m5Now,
      available:market=>market==="OTC"?[m5Asset]:[],metadata:()=>({available:true})});
    assert.equal(restarted.stores.M5[m5Asset].length,4,"M5 candle cache must restore from disk after restart");

    // Um dos quatro candles pode chegar com até 60s de desvio do mesmo minuto.
    const shiftedRows=rows.map((row,i)=>i===1?{...row,from:row.from+60000,to:row.to+60000}:row);
    const shiftedHistory=createPriceAction({clock:()=>m5Now,available:market=>market==="OTC"?[m5Asset]:[],metadata:()=>({available:true})});
    shiftedHistory.ingestHistory(m5Asset,shiftedRows,"M5");
    shiftedHistory.tick();
    assert.ok(shiftedHistory.snapshot("M5","OTC").operation,"previousFour accepts nearest same-minute candle within 60s");

    // A candle-color mismatch among the four days must block the candidate.
    const mismatchRows=rows.map((row,i)=>i===2?{...row,open:1.102,close:1.101}:row);
    let mismatchNow=m5EntryAt-2*M+1000;
    const mismatch=createPriceAction({clock:()=>mismatchNow,available:market=>market==="OTC"?[m5Asset]:[],metadata:()=>({available:true})});
    mismatch.ingestHistory(m5Asset,mismatchRows,"M5");
    mismatch.tick();
    assert.equal(mismatch.snapshot("M5","OTC").operation,null);
    assert.equal(mismatch.snapshot("M5","OTC").radar.signalRejectedReason,"no_asset_passed_all_rules");
  }finally{
    fs.rmSync(testDir,{recursive:true,force:true});
  }
}


// H1 M1 accepts the latest actually closed candle when the feed clock differs slightly from the scheduled detection slot.
{
  const shiftedAt=Date.UTC(2026,11,6,12,0,0);
  const shiftedAsset="EUR/USD-OTC";
  let shiftedNow=shiftedAt+1000;
  const shifted=createPriceAction({clock:()=>shiftedNow,available:market=>market==="OTC"?[shiftedAsset]:[],metadata:()=>({available:true,payout:90})});
  const shiftedData=fixture(shiftedAsset,shiftedAt-1000);
  shifted.ingestHistory(shiftedAsset,shiftedData.m1,"M1");
  shifted.ingestHistory(shiftedAsset,shiftedData.m5,"M5");
  shifted.tick();
  const shiftedOp=shifted.snapshot("M1","OTC").operation;
  assert.ok(shiftedOp,"H1 M1 must use the latest confirmed candle despite a 1s timestamp skew");
  assert.equal(shiftedOp.detected_at,shiftedAt);
  assert.equal(shiftedOp.entryAt,shiftedAt+M);
}
