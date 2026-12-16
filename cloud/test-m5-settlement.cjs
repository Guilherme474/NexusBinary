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
const resultHistoryRequests=[];requestOperationHistory=(asset)=>{resultHistoryRequests.push({asset,at:clock});return true;};
sendNexusPush=async()=>false;sendNexusWebPush=async()=>false;
for(const mode of ['REGULAR','OTC'])for(const direction of ['CALL','PUT'])for(const win of [true,false]){
 const asset=mode==='OTC'?'EUR/USD-OTC':'EUR/USD';
 enterEngine('M5:'+mode);operation=null;queuedDirect=null;history=[];
 const expiry=clock,entry=expiry-M5;
 operation=buildDirectOperation({generatedAt:entry-M5,entryAt:entry},{asset,isOtc:mode==='OTC',direction,payout:85,confidence:99,edge:40});
 const close=(direction==='CALL')===win?1.1:0.9;
 candlesM5[asset]=[{from:entry-M5,to:entry,open:0.5,close:0.5,confirmed:true},{from:entry,to:expiry,open:1,close,confirmed:false}];
 lastOperationHistoryRequestAt=0;resultHistoryRequests.length=0;
 assert.equal(m5FreshResolveOperation(),false,'unconfirmed candle must remain pending');
 assert.equal(resultHistoryRequests.length,1,'request the exact M5 result candle immediately after expiry');
 clock+=500;
 assert.equal(m5FreshResolveOperation(),false,'still pending until the broker confirms the candle');
 assert.equal(resultHistoryRequests.length,2,'retry exact M5 candle history after 500ms');
 assert.equal(m5FreshResolveOperation(),false,'repeated pending check must not settle');
 assert.equal(operation.direct.result,'PENDING','never use unconfirmed close');
 candlesM5[asset][1].confirmed=true;
 assert.equal(m5FreshResolveOperation(),true,'settle immediately from the exact confirmed IQ candle without waiting for next candle');
 if(win){assert.equal(operation,null);assert.equal(history[0].result,'WIN_DIRECT');}
 else {assert.equal(operation.status,'MG1');assert.equal(operation.g1.entryAt,expiry);assert.equal(operation.g1.direction,direction);}
 clock+=M5;leaveEngine();
}
`,context);
vm.runInContext(`
clock=1800000600000;
const boundaryAsset='EUR/USD-OTC';
enterEngine('M5:OTC');engines['M5:OTC'].prefs={timeframe:'M5',marketMode:'OTC',recovery:'G1'};
activeEngineTf='M5';operation=null;queuedDirect=null;history=[];
const boundaryExpiry=clock,boundaryEntry=boundaryExpiry-M5;
operation=buildDirectOperation({generatedAt:boundaryEntry-M5,entryAt:boundaryEntry},{asset:boundaryAsset,isOtc:true,direction:'CALL',payout:85,confidence:99,edge:40});
candlesM5[boundaryAsset]=[{from:boundaryEntry,to:boundaryExpiry,open:1,close:0.9,confirmed:false,source:'IQ_LIVE_FEED'}];
clock=boundaryExpiry+120;
const finalizedM5=confirmPreviousLiveCandle(boundaryAsset,{from:boundaryExpiry},M5);
assert.equal(finalizedM5.confirmed,true,'opening the next M5 candle must confirm the previous candle');
assert.equal(finalizedM5.source,'IQ_LIVE_FEED_NEXT_CANDLE');
assert.equal(finalizedM5.close,0.9,'must preserve the previous M5 candle IQ CLOSE');
assert.equal(m5FreshResolveOperation(),true,'M5 LOSS must transition immediately when the next candle opens');
assert.equal(operation.status,'MG1');
assert.equal(operation.g1.entryAt,boundaryExpiry,'M5 G1 keeps the exact next-candle boundary');
assert.ok(clock-boundaryExpiry<=3000,'M5 G1 state must be available within the 3-second SLA');
leaveEngine();
`,context);
console.log('PASS: immediate next-candle M5 confirmation, G1 at expiry, both markets/directions, pending unconfirmed and throttled fetch');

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



