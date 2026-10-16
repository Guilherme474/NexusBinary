const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const files = new Map();
const routes = new Map();
const app = {
  use(){},
  disable(){},
  get(p,...fns){routes.set('GET '+p,fns.at(-1))},
  post(p,...fns){routes.set('POST '+p,fns.at(-1))},
  listen(){}
};
const express=()=>app;
express.json=()=>()=>{};
class WebSocket { static OPEN=1; }
const fakeFs={
  existsSync:p=>files.has(p),
  mkdirSync(){},
  readFileSync:p=>{if(!files.has(p))throw Error('ENOENT');return files.get(p)},
  writeFileSync:(p,v)=>files.set(p,v),
  renameSync:(a,b)=>{files.set(b,files.get(a));files.delete(a)},
  readdirSync:()=>[],
  unlinkSync:p=>files.delete(p)
};
const context={
  assert,
  process:{env:{DATA_DIR:'/test'},on(){},exit(){}},
  __dirname:'/test',
  Buffer,URL,URLSearchParams,
  setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},
  console:{log(){},warn(){},error(){}},
  require:name=>name==='express'?express:name==='ws'?WebSocket:name==='fs'?fakeFs:require(name)
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname,'server.js'),'utf8'),context);
const run=code=>vm.runInContext(code,context);

run(`
  const {RetracementTracker:RT}=require('./retracement-tracker');
  const tt=1800000000000;
  now=()=>tt+10000;
  connected=true;
  const events=[];
  retracementTracker.records.clear();retracementTracker.legacy=[];
  retracementTracker.log=e=>events.push(e);
  retracementTracker.save=()=>true;
  ACTIVES.clear();ASSET_TO_ID.clear();
  for(let i=0;i<8;i++){const asset='INTEGRATION'+i;ACTIVES.set(i+1,asset);ASSET_TO_ID.set(asset,i+1);market[asset]={isOtc:i%2===0};candles[asset]=[];candlesM5[asset]=[];}
  structureAlerts.analyze=({asset,timeframe,isOtc})=>({status:'ANALYZING',alerts:[{asset,timeframe,isOtc,direction:'CALL',price:100,lower:99.8,upper:100.2,touches:1,formedAt:tt-600000,regionKey:asset+timeframe,observedPrice:101,atr:1,strength:2}]});
  refreshRetracementRadar();
  assert.equal(retracementTracker.active('M1').length,2);
  assert.equal(retracementTracker.active('M5').length,3);
  assert.equal(events.filter(e=>e.event==='published').length,5);
  const before=combinedStructureForUser({timeframe:'M1'});
  assert.equal(before.alerts.length,2);
  assert(before.alerts.some(a=>a.isOtc)&&before.alerts.some(a=>!a.isOtc));
  combinedStructureForUser({timeframe:'M1'});assert.equal(retracementTracker.active().length,5);
  // Isolate conventional calculations while driving the actual broker handler.
  forEachEngineContext=()=>{};
  handleLiveCandle({active_id:1,size:60,from:tt/1000,at:(tt+10000)*1e6,open:101,close:100,max:101,min:100});
  const touched=retracementTracker.active('M1').find(r=>r.asset==='INTEGRATION0');
  assert.equal(touched.status,'TOUCHED');assert.equal(touched.touchedAt,tt+10000);assert.equal(touched.expiryAt,tt+190000);
  now=()=>tt+190000;
  handleLiveCandle({active_id:1,size:60,from:(tt+180000)/1000,at:(tt+190000)*1e6,open:101,close:102,max:102,min:100});
  handleHistory({request_id:'hist-1-retracement',msg:{candles:[{from:tt/1000,open:101,close:102,max:102,min:100}]}});
  const after=combinedStructureForUser({timeframe:'M1'});
  assert.equal(after.retracementHistory.length,1);assert.equal(after.retracementHistory[0].status,'WIN');
  assert.equal(after.alerts.length,1);assert(after.revision>before.revision);
  handleHistory({request_id:'hist-1-retracement',msg:{candles:[{from:tt/1000,open:101,close:99,max:102,min:99}]}});
  assert.equal(combinedStructureForUser({timeframe:'M1'}).retracementHistory[0].status,'WIN');
`);
console.log('PASS autonomous allocation, combined markets, real live/history handlers, timestamps, shared radar/history revision, immutable settlement');
