"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const source=fs.readFileSync(__dirname+"/server.js","utf8");
const segment=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
function load(parts,context){vm.createContext(context);vm.runInContext(parts.join("\n"),context);return context;}

// M5 pairs remain blocked past the old 45-minute timeout until a virtual WIN is confirmed.
{
  const ctx=load([
    segment("function pairIsQuarantined","function quarantinePair"),
    segment("function quarantinePair","function releasePair"),
    segment("function releasePair","function nextTimedEntryAt")
  ],{
    pairRecovery:{},activeEngineTf:"M5",market:{"EUR/USD":{isOtc:false}},
    now:()=>10_000_000,saveState(){},console
  });
  ctx.quarantinePair("EUR/USD","loss");
  assert.equal(ctx.pairRecovery["EUR/USD"].blocked,true);
  assert.equal(ctx.pairRecovery["EUR/USD"].timeframe,"M5");
  assert.equal(ctx.pairRecovery["EUR/USD"].blockedUntil,0);
  assert.equal(ctx.pairIsQuarantined("EUR/USD"),true);
  ctx.now=()=>10_000_000+46*60_000;
  assert.equal(ctx.pairIsQuarantined("EUR/USD"),true,"M5 cannot auto-release after the legacy cooldown");
}

// One M5 WIN releases the pair; LOSS/DRAW keep it blocked.
{
  let released=0,stateRef=null;
  const ctx=load([
    segment("function finishRecoveryVirtualSignal","function resolveRecoveryTests")
  ],{
    pairRecovery:{M5:{blocked:true,timeframe:"M5",winStreak:0}},
    releasePair(){released++;delete stateRef.M5;},saveState(){},console
  });
  stateRef=ctx.pairRecovery;
  ctx.finishRecoveryVirtualSignal("M5","WIN");
  assert.equal(released,1);
  assert.equal(ctx.pairRecovery.M5,undefined);
  const state={blocked:true,timeframe:"M5",winStreak:0};
  ctx.pairRecovery.LOSS=state;
  ctx.finishRecoveryVirtualSignal("LOSS","LOSS");
  assert.equal(state.blocked,true);
  assert.equal(state.winStreak,0);
}

// Recovery validation schedules a hidden M5 virtual operation using native M5 candles for Mercado and OTC.
for(const [asset,isOtc,mode] of [["EUR/USD",false,"REGULAR"],["EUR/USD-OTC",true,"OTC"]]){
  let analyzed="";
  const state={blocked:true,timeframe:"M5",pending:null};
  const ctx=load([
    segment("function scheduleRecoveryTests","function marketIsFresh")
  ],{
    activeEngineTf:"M5",M5:300000,M1:60000,
    pairRecovery:{[asset]:state},
    currentEnginePrefs:()=>({marketMode:mode}),
    market:{[asset]:{isOtc}},
    marketUsable:()=>true,
    candlesM5:{[asset]:[{from:300000,to:600000,open:1,close:1.1,high:1.2,low:.9,confirmed:true}]},
    candles:{},
    SignalScheduler:{
      analyzeM5Candles:(rows,boundary,opts)=>{analyzed="M5";return {candidate:{direction:"CALL"}};},
      analyzeM1Candles:()=>{throw new Error("M1 analyzer must not run for M5 recovery");}
    },
    saveState(){},console
  });
  ctx.scheduleRecoveryTests(600000,900000);
  assert.equal(analyzed,"M5");
  assert.equal(state.pending.stage,"DIRECT");
  assert.equal(state.pending.entryAt,900000);
  assert.equal(state.pending.expiryAt,1200000);
}

// Internal recovery settles from the exact confirmed result candle, without waiting for another candle.
{
  const ctx=load([
    segment("function virtualResultForEntry","function finishRecoveryVirtualSignal")
  ],{
    M1:60000,M5:300000,
    candles:{ASSET:[
      {from:60000,to:120000,open:1.0,close:1.1,confirmed:true}
    ]},
    candlesM5:{ASSET:[
      {from:300000,to:600000,open:1.0,close:1.2,confirmed:true}
    ]},
    finite:v=>Number.isFinite(Number(v))?Number(v):null,
    tradeResult:(direction,entry,exit)=>direction==="CALL"&&exit>entry?"WIN":"LOSS"
  });
  assert.equal(ctx.virtualResultForEntry("ASSET","CALL",60000,"M1"),"WIN",
    "M1 internal recovery must settle on its confirmed result candle");
  assert.equal(ctx.virtualResultForEntry("ASSET","CALL",300000,"M5"),"WIN",
    "M5 internal recovery must settle on its confirmed result candle");
  ctx.candles.ASSET[0].confirmed=false;
  assert.equal(ctx.virtualResultForEntry("ASSET","CALL",60000,"M1"),null,
    "unconfirmed candle must never produce an internal result");
}

// The live IQ candle event must run hidden recovery settlement immediately after storing the candle.
{
  const liveHandler=segment("function handleLiveCandle","function handleSocketMessage");
  assert(liveHandler.includes("resolveRecoveryTests();"),
    "handleLiveCandle must resolve internal recovery from the live confirmed candle event");
  assert(liveHandler.indexOf("upsertCandle(asset, c)") < liveHandler.indexOf("resolveRecoveryTests();"),
    "recovery must run after the incoming candle has been stored");
}

// A direct virtual LOSS may continue through the configured hidden G1; one WIN at either stage releases M5.
{
  const calls=[];
  const state={blocked:true,timeframe:"M5",pending:{stage:"DIRECT",direction:"CALL",entryAt:600000}};
  const ctx=load([
    segment("function resolveRecoveryTests","function scheduleRecoveryTests")
  ],{
    pairRecovery:{ASSET:state},config:{mg1:true},M5:300000,M1:60000,
    virtualResultForEntry:(asset,direction,entryAt,tf)=>{calls.push({entryAt,tf});return entryAt===600000?"LOSS":"WIN";},
    finishRecoveryVirtualSignal:(asset,result)=>{state.blocked=false;state.lastVirtualResult=result;},
    saveState(){}
  });
  ctx.resolveRecoveryTests();
  assert.equal(state.pending.stage,"MG1");
  assert.equal(state.pending.entryAt,900000);
  assert.equal(state.pending.expiryAt,1200000);
  ctx.resolveRecoveryTests();
  assert.equal(state.blocked,false);
  assert.deepEqual(calls,[{entryAt:600000,tf:"M5"},{entryAt:900000,tf:"M5"}]);
}

assert(source.includes('if (tf === "M1" || tf === "M5") resolveRecoveryTests();'),
  "M5 engine must resolve its hidden recovery tests");
console.log("PASS: M5 Mercado/OTC remain hidden after LOSS until one confirmed internal WIN; native M5 candles and optional hidden G1 validated.");
