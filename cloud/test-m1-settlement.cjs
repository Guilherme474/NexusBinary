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
 clock+=500;
 assert.equal(resolveOperation(),false,'still pending until the broker confirms the candle');
 assert.equal(resultHistoryRequests.length,2,'retry exact candle history after 500ms');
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
assert.equal(operation.g1.entryAt,clock+M1,'late G1 must use the next future M1 boundary, never the expired boundary');
assert.ok(operation.g1.entryAt>clock,'G1 entry must remain in the future');
leaveEngine();
`,context);
console.log('PASS: immediate confirmed M1 settlement, G1 entry safety, both markets/directions, pending unconfirmed and throttled fetch');
