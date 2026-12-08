const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const app={use(){},disable(){},get(){},post(){},patch(){},delete(){},listen(){}};
const express=()=>app;express.json=()=>()=>{};
class WebSocket {static OPEN=1;}
const fakeFs={existsSync:()=>false,mkdirSync(){},readFileSync(){throw Error('ENOENT')},writeFileSync(){},renameSync(){},readdirSync:()=>[],unlinkSync(){}};
const context={assert,process:{env:{DATA_DIR:'/test'},on(){},exit(){}},__dirname:'/test',Buffer,URL,URLSearchParams,
  setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},console:{log(){},warn(){},error(){}},
  require:n=>n==='express'?express:n==='ws'?WebSocket:n==='fs'?fakeFs:require(n)};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname,'server.js'),'utf8'),context);
vm.runInContext(`
let clock=1800000000000;now=()=>clock;connected=true;
requestOperationHistory=()=>false;
sendNexusPush=async()=>false;sendNexusWebPush=async()=>false;
for(const mode of ['REGULAR','OTC'])for(const direction of ['CALL','PUT'])for(const win of [true,false]){
 const asset=mode==='OTC'?'EUR/USD-OTC':'EUR/USD';
 enterEngine('M5:'+mode);operation=null;queuedDirect=null;history=[];
 const expiry=clock,entry=expiry-M5;
 operation=buildDirectOperation({generatedAt:entry-M5,entryAt:entry},{asset,isOtc:mode==='OTC',direction,payout:85,confidence:99,edge:40});
 const close=(direction==='CALL')===win?1.1:0.9;
 candlesM5[asset]=[{from:entry-M5,to:entry,close:1,confirmed:true},{from:entry,to:expiry,close,confirmed:false}];
 lastOperationHistoryRequestAt=0;
 assert.equal(m5FreshResolveOperation(),false,'unconfirmed candle must remain pending');
 assert.equal(m5FreshResolveOperation(),false,'repeated pending check must not settle');
 assert.equal(operation.direct.result,'PENDING','never use unconfirmed close');
 candlesM5[asset][1].confirmed=true;
 assert.equal(m5FreshResolveOperation(),true,'settle at exact expiry without fixed delay');
 if(win){assert.equal(operation,null);assert.equal(history[0].result,'WIN_DIRECT');}
 else {assert.equal(operation.status,'MG1');assert.equal(operation.g1.entryAt,expiry);assert.equal(operation.g1.direction,direction);}
 clock+=M5;leaveEngine();
}
`,context);
console.log('PASS: immediate confirmed M5 settlement, G1 at expiry, both markets/directions, pending unconfirmed and throttled fetch');

// Exact post-result schedule: DIRECT WIN at 15:05 -> 15:10; G1 WIN/LOSS at 15:10 -> 15:15.
vm.runInContext(`
{
  const base=Date.UTC(2026,11,8,15,0,0);
  enterEngine('M5:OTC');
  operation=null;queuedDirect=null;
  lastTimedEntryAt=base;
  lastSequenceEndAt=base+M5;
  assert.equal(m5FreshNextEntryAt(base+M5),base+2*M5,'DIRECT WIN 15:05 -> next 15:10');
  lastSequenceEndAt=base+2*M5;
  assert.equal(m5FreshNextEntryAt(base+2*M5),base+3*M5,'G1 WIN/LOSS 15:10 -> next 15:15');
  leaveEngine();
}
`,context);



// M1 must evaluate the last closed candle at entryAt - M1, not the future entry candle.
vm.runInContext(`
{
  const asset='EUR/USD',entryAt=now()+M1,boundary=entryAt-M1;
  enterEngine('M1:REGULAR');
  engines['M1:REGULAR'].rotation={cursor:0,usedAssets:[],nextDirection:'CALL',sequence:0};
  market[asset]={asset,isOtc:false,payout:90};
  candles[asset]=[];
  for(let i=0;i<40;i++){
    const from=boundary-(40-i)*M1,open=1+i*0.001,close=open+0.0005;
    candles[asset].push({asset,from,to:from+M1,open,close,high:close+0.0002,low:open-0.0002,confirmed:true});
  }
  const selected=autonomousRotationCandidate([asset],entryAt,'M1');
  assert.ok(selected,'M1 must accept the last closed candle one minute before entry');
  assert.equal(selected.detected_at,boundary);
  assert.equal(selected.entry_time,entryAt);
  assert.equal(engines['M1:REGULAR'].lastCycleDiagnostics.passedHistory,1);
  assert.equal(engines['M1:REGULAR'].lastCycleDiagnostics.passedTrigger,1);
  assert.equal(engines['M1:REGULAR'].lastCycleDiagnostics.passedTrend,1);
  leaveEngine();
}
`,context);
// M5 OTC rotation must admit a valid 20-candle trend without changing direction logic.
vm.runInContext(`
{
  const asset='EUR/USD-OTC',entryAt=1800000000000+M5;
  enterEngine('M5:OTC');
  engines['M5:OTC'].rotation={cursor:0,usedAssets:[],sequence:0};
  market[asset]={asset,isOtc:true,payout:90};
  candlesM5[asset]=[];
  for(let i=0;i<20;i++){
    const from=entryAt-(21-i)*M5,close=1+i*0.001;
    candlesM5[asset].push({asset,from,to:from+M5,open:close-0.0005,close,high:close+0.0002,low:close-0.0007,confirmed:true});
  }
  const selected=autonomousRotationCandidate([asset],entryAt,'M5');
  assert.ok(selected,'M5 OTC should select a trend-confirmed pair with 20 candles');
  assert.equal(selected.analyzedCandles,20);
  assert.equal(selected.direction,'CALL');
  assert.equal(selected.executionMode,'ROTATION_DIRECTION_THEN_TREND_FILTER');

  // Direction is chosen first: PUT rejects the bullish first pair, then
  // selects the next bearish pair without changing the direction mid-scan.
  const down='GBP/USD-OTC';
  market[down]={asset:down,isOtc:true,payout:90};
  candlesM5[down]=[];
  for(let i=0;i<20;i++){
    const from=entryAt-(21-i)*M5,open=1.5-i*0.001,close=open-0.0005;
    candlesM5[down].push({asset:down,from,to:from+M5,open,close,high:open+0.0002,low:close-0.0002,confirmed:true});
  }
  engines['M5:OTC'].rotation={cursor:0,usedAssets:[],nextDirection:'PUT',sequence:0};
  const putSelected=autonomousRotationCandidate([asset,down],entryAt,'M5');
  assert.ok(putSelected,'rotation should find a bearish pair for the preselected PUT');
  assert.equal(putSelected.asset,down,'bullish pair must be rejected before trying next pair');
  assert.equal(putSelected.direction,'PUT','pair rejection must not flip the selected direction');
  leaveEngine();
}
`,context);
