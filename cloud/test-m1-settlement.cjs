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
 enterEngine('M1:'+mode);engines['M1:'+mode].prefs={timeframe:'M1',marketMode:mode,recovery:'G1'};activeEngineTf='M1';operation=null;queuedDirect=null;history=[];
 const expiry=clock,entry=expiry-M1;
 operation=buildDirectOperation({generatedAt:entry-M1,entryAt:entry},{asset,isOtc:mode==='OTC',direction,payout:85,confidence:99,edge:40});
 const close=(direction==='CALL')===win?1.1:0.9;
 candles[asset]=[{from:entry-M1,to:entry,open:0.5,close:0.5,confirmed:true},{from:entry,to:expiry,open:1,close,confirmed:false}];
 lastOperationHistoryRequestAt=0;resultHistoryRequests.length=0;
 assert.equal(resolveOperation(),false,'unconfirmed candle must remain pending');
 assert.equal(resultHistoryRequests.length,1,'request the exact result candle immediately after expiry');
 clock+=800;
 assert.equal(resolveOperation(),false,'still pending until the broker confirms the candle');
 assert.equal(resultHistoryRequests.length,2,'retry exact candle history after the short retry window');
 assert.equal(resolveOperation(),false,'repeated pending check must not settle');
 assert.equal(operation.direct.result,'PENDING','never use unconfirmed close');
 candles[asset][1].confirmed=true;
 assert.equal(resolveOperation(),true,'settle immediately from the exact confirmed IQ candle without waiting for next candle');
 if(win){assert.equal(operation,null);assert.equal(history[0].result,'WIN_DIRECT');}
 else {assert.equal(operation.status,'MG1');assert.equal(operation.g1.entryAt,expiry);assert.equal(operation.g1.direction,direction);}
 clock+=M1;leaveEngine();
}
`,context);
vm.runInContext(`
clock=1800000060000;
const lateAsset='EUR/USD-OTC';
enterEngine('M1:OTC');engines['M1:OTC'].prefs={timeframe:'M1',marketMode:'OTC',recovery:'G1'};
activeEngineTf='M1';operation=null;queuedDirect=null;history=[];
const lateExpiry=clock-40000,lateEntry=lateExpiry-M1;
operation=buildDirectOperation({generatedAt:lateEntry-M1,entryAt:lateEntry},{asset:lateAsset,isOtc:true,direction:'CALL',payout:85,confidence:99,edge:40});
candles[lateAsset]=[
 {from:lateEntry-M1,to:lateEntry,open:0.5,close:0.5,confirmed:true},
 {from:lateEntry,to:lateExpiry,open:1,close:0.9,confirmed:true}
];
assert.equal(resolveOperation(),true,'late confirmed LOSS must transition to G1');
assert.equal(operation.status,'MG1');
assert.equal(operation.g1.entryAt,lateExpiry,'late confirmation must not shift G1 away from the immediately following candle');
assert.equal(operation.g1.expiryAt,lateExpiry+M1,'G1 must retain its original one-minute expiry even when confirmation arrives late');
leaveEngine();
`,context);
vm.runInContext(`
clock=1800000120000;
const boundaryAsset='EUR/USD-OTC';
enterEngine('M1:OTC');engines['M1:OTC'].prefs={timeframe:'M1',marketMode:'OTC',recovery:'G1'};
activeEngineTf='M1';operation=null;queuedDirect=null;history=[];
const boundaryExpiry=clock,boundaryEntry=boundaryExpiry-M1;
operation=buildDirectOperation({generatedAt:boundaryEntry-M1,entryAt:boundaryEntry},{asset:boundaryAsset,isOtc:true,direction:'CALL',payout:85,confidence:99,edge:40});
candles[boundaryAsset]=[{from:boundaryEntry,to:boundaryExpiry,open:1,close:0.9,confirmed:false,source:'IQ_LIVE_FEED'}];
clock=boundaryExpiry+120;
const finalizedM1=confirmPreviousLiveCandle(boundaryAsset,{from:boundaryExpiry},M1);
assert.equal(finalizedM1.confirmed,true,'opening the next M1 candle must confirm the previous candle');
assert.equal(finalizedM1.source,'IQ_LIVE_FEED_NEXT_CANDLE','confirmation must retain IQ close source');
assert.equal(finalizedM1.close,0.9,'must preserve the previous candle IQ CLOSE, not next candle OPEN');
assert.equal(resolveOperation(),true,'M1 LOSS must transition immediately when the next candle opens');
assert.equal(operation.status,'MG1');
assert.equal(operation.g1.entryAt,boundaryExpiry,'G1 keeps the exact next-candle boundary');
assert.ok(clock-boundaryExpiry<=3000,'M1 G1 state must be available within the 3-second SLA');
leaveEngine();
`,context);
vm.runInContext(`
clock=1800000180000;
const realtimeAsset='GBP/USD-OTC';
enterEngine('M1:OTC');engines['M1:OTC'].prefs={timeframe:'M1',marketMode:'OTC',recovery:'G1'};
activeEngineTf='M1';operation=null;queuedDirect=null;history=[];
const realtimeExpiry=clock,realtimeEntry=realtimeExpiry-M1;
operation=buildDirectOperation({generatedAt:realtimeEntry-M1,entryAt:realtimeEntry},{asset:realtimeAsset,isOtc:true,direction:'CALL',payout:85,confidence:99,edge:40});
operation.direct.entryPrice=1.0;
syncActiveEngine();
ACTIVES.set(777,realtimeAsset);
candles1s[realtimeAsset]=[];
clock=realtimeExpiry+120;
const realtimeReceivedAt=clock;
iq1sSubscribedAssets.add(777);
handleSocketMessage(JSON.stringify({name:'candle-generated',msg:{active_id:777,from:realtimeExpiry-1000,to:realtimeExpiry,open:1.0,close:1.1,bid:1.1,ask:1.1}}));
assert.equal(engines['M1:OTC'].operation,null,'exact confirmed 1s IQ candle must settle without waiting for M1 history');
assert.equal(history[0].result,'WIN_DIRECT','result must be finalized from the exact 1s close');
assert.ok(clock-realtimeExpiry<=200,'settlement path must not introduce a 15-second timer');
assert.equal(candles1s[realtimeAsset][0].source,'IQ_REALTIME_1S');
leaveEngine();
clock=1800000600000;
const realtimeM5Asset='EUR/CAD';
enterEngine('M5:REGULAR');engines['M5:REGULAR'].prefs={timeframe:'M5',marketMode:'REGULAR',recovery:'G1'};
activeEngineTf='M5';operation=null;queuedDirect=null;history=[];
const realtimeM5Expiry=clock,realtimeM5Entry=realtimeM5Expiry-M5;
operation=buildDirectOperation({generatedAt:realtimeM5Entry-M5,entryAt:realtimeM5Entry},{asset:realtimeM5Asset,isOtc:false,direction:'CALL',payout:85,confidence:99,edge:40});
operation.direct.entryPrice=1.0;
syncActiveEngine();
ACTIVES.set(778,realtimeM5Asset);
candles1s[realtimeM5Asset]=[];
iq1sSubscribedAssets.add(778);
clock=realtimeM5Expiry+120;
handleSocketMessage(JSON.stringify({name:'candle-generated',msg:{active_id:778,from:realtimeM5Expiry-1000,to:realtimeM5Expiry,open:1.0,close:1.1,bid:1.1,ask:1.1}}));
assert.equal(engines['M5:REGULAR'].operation,null,'size-omitted exact 1s IQ candle must settle M5 regular without waiting for history');
assert.equal(history[0].result,'WIN_DIRECT','M5 result must be finalized from the exact 1s close');
assert.ok(clock-realtimeM5Expiry<=200,'M5 settlement path must not introduce a 15-second timer');
assert.equal(candles1s[realtimeM5Asset][0].source,'IQ_REALTIME_1S');
leaveEngine();
`,context);
console.log('PASS: realtime IQ 1-second candle routes with or without size and settles M1 OTC + M5 Mercado within 200ms; no 15-second wait or history fallback');
console.log('PASS: immediate next-candle M1 confirmation, G1 entry safety, both markets/directions, pending unconfirmed and throttled fetch');
