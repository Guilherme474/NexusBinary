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
assert.equal(normalizeUserPrefs({marketMode:'PRICE_ACTION',timeframe:'M5',recovery:'G2'}).timeframe,'M5');
assert.equal(normalizeUserPrefs({marketMode:'PRICE_ACTION',timeframe:'M1',recovery:'G2'}).timeframe,'M1');
assert.equal(normalizeUserPrefs({marketMode:'PRICE_ACTION'}).recovery,'NONE');
const m1=userSnapshot({marketMode:'PRICE_ACTION',timeframe:'M1',recovery:'G1'});
assert.equal(m1.config.marketMode,'PRICE_ACTION');
assert.equal(m1.config.timeframe,'M1');
assert.equal(m1.config.expirationTimeframe,'M1');
assert.equal(m1.config.analysisTimeframe,'M1+M5');
assert.equal(m1.config.recovery,'NONE');
assert.equal(m1.radar.timeframe,'M1');
assert.equal(m1.radar.marketMode,'REGULAR');
assert.equal(m1.operation,null);
assert.equal(m1.history.length,0);
const m5=userSnapshot({marketMode:'PRICE_ACTION',timeframe:'M5',recovery:'G1'});
assert.equal(m5.config.timeframe,'M5');
assert.equal(m5.config.expirationTimeframe,'M5');
assert.equal(m5.radar.timeframe,'M5');
assert.equal(runnableEngineKeys().includes('M1:PRICE_ACTION'),false);
assert.equal(normalizeUserPrefs({marketMode:'OTC',timeframe:'M5',recovery:'G2'}).timeframe,'M5');
`,context);
console.log('PASS: Price Action snapshot, mode normalization and isolation from existing engines');
