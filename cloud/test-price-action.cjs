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


// H1 Reteste M5 now uses the Prompt 2 evaluator; the four-day color rule is retired.
{
  const {evaluateM5Retest,aggregate}=require("./h1-retest-m5-strategy");
  const asset="EUR/USD-OTC",entry=Date.UTC(2026,11,6,12,0,0);
  const shortRows=Array.from({length:4},(_,i)=>({asset,from:entry-(4-i)*M5,to:entry-(3-i)*M5,open:1.1,close:1.101,high:1.102,low:1.099,confirmed:true}));
  assert.equal(aggregate(shortRows,15*M).length,0,"incomplete M15 buckets are not accepted");
  const insufficient=evaluateM5Retest({m5:shortRows,asset,market:"OTC",entryAt:entry});
  assert.equal(insufficient.ok,false);
  assert.equal(insufficient.reason,"M5_HISTORY_INSUFFICIENT");
  const testDir=fs.mkdtempSync(path.join(os.tmpdir(),"nexus-h1-m5-prompt2-"));
  try{
    let now=entry+1000;
    const engine=createPriceAction({file:path.join(testDir,"state.json"),clock:()=>now,
      available:market=>market==="OTC"?[asset]:[],metadata:()=>({available:true,payout:90})});
    engine.ingestHistory(asset,shortRows,"M5");
    engine.tick();
    const state=engine.snapshot("M5","OTC");
    assert.equal(state.operation,null,"M5 must not signal from the retired four-day rule");
    assert.ok(state.radar.rejectionCounts.M5_HISTORY_INSUFFICIENT>=1);
    assert.equal(state.radar.scannerId,"NEXUS_H1_RETEST_M5_PROMPT2_V1");
    assert.equal(engine.profiles["M5:OTC"].timeframe,"M5");
  }finally{fs.rmSync(testDir,{recursive:true,force:true});}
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
