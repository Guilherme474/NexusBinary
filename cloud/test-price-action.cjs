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

// Uma quarta aproximação invalida a linha para novas entradas.
const fourTouches=regular.m1.map(c=>({...c}));
const extraIndex=80;
const lineAtExtra=100+(extraIndex-20)*0.1;
fourTouches[extraIndex]={...fourTouches[extraIndex],low:lineAtExtra};
const rejected=evaluateM1Trendline({m1:fourTouches,m5:regular.m5,entryAt});
assert.equal(rejected.ok,false);
assert.ok(["NO_VALID_THIRD_TRENDLINE_TOUCH","TRENDLINE_NO_TRIGGER"].includes(rejected.reason));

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
  engine.ingest("EUR/USD",{from:entryAt,to:entryAt+M,open:108.15,close:108.3,high:108.35,low:108.05,confirmed:true},"M1");
  now=entryAt+M+1000;
  engine.tick();
  const settled=engine.snapshot("M1","REGULAR").history.find(x=>x.id===publicOp.id);
  assert.equal(settled.result,"WIN");
  assert.equal(settled.finalResult,"WIN");
  assert.equal(settled.g1,null);
  assert.equal(settled.g2,null);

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
