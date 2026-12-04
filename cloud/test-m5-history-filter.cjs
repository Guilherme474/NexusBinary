const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const app={use(){},disable(){},get(){},post(){},patch(){},delete(){},listen(){}};
const express=()=>app;express.json=()=>()=>{};
class WebSocket {static OPEN=1;}
const fakeFs={existsSync:()=>false,mkdirSync(){},readFileSync(){throw Error('ENOENT')},writeFileSync(){},renameSync(){},readdirSync:()=>[],unlinkSync(){}};
const context={assert,process:{env:{DATA_DIR:'/test'},on(){},exit(){}},__dirname:'/test',Buffer,URL,URLSearchParams,
  setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},console:{log(){},warn(){},error(){}},
  require:n=>n==='express'?express:n==='ws'?WebSocket:n==='fs'?fakeFs:require(n)};
vm.createContext(context);
const serverSource=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
assert.equal((serverSource.match(/\.\.\.staleHistoryIds/g)||[]).length,2,'web and mobile APIs return stale IDs to clear local caches');
vm.runInContext(serverSource,context);
vm.runInContext(`
const at=1800000000000;
now=()=>at;
const stale={id:'stale-m5-regular',timeframe:'M5',profileKey:'M5:REGULAR',asset:'TEST',isOtc:false,market:'REGULAR',result:'PENDING',
  direct:{timeframe:'M5',entryAt:at-12*M1,expiryAt:at-11*M1}};
const recent={...stale,id:'recent-m5-regular',direct:{timeframe:'M5',entryAt:at-5*M1,expiryAt:at-4*M1}};
const missing={...stale,id:'missing-m5-cloud',cloudRecordMissing:true,direct:{timeframe:'M5',entryAt:at-M1,expiryAt:at}};
const otc={...stale,id:'m5-otc',profileKey:'M5:OTC',asset:'TEST-OTC',isOtc:true,market:'OTC'};
const m1={...stale,id:'m1-regular',timeframe:'M1',profileKey:'M1:REGULAR',direct:{timeframe:'M1',entryAt:at-12*M1,expiryAt:at-11*M1}};
const win={...stale,id:'valid-m5-win',result:'WIN_DIRECT'};
const malformed={id:'malformed-m5-pending',timeframe:'M5',profileKey:'M5:REGULAR',result:'PENDING'};
const finalizedWithoutResult={...stale,id:'finalized-without-result',status:'FINALIZED',result:'PENDING'};
assert.equal(isStaleM5RegularPendingHistoryRow(stale,at),true);
assert.equal(isStaleM5RegularPendingHistoryRow(missing,at),true);
assert.equal(isStaleM5RegularPendingHistoryRow(recent,at),false);
assert.equal(isStaleM5RegularPendingHistoryRow(otc,at),true,'stale M5 OTC pending rows are released');
assert.equal(isStaleM5RegularPendingHistoryRow(m1,at),true,'stale M1 regular pending rows are released');
assert.equal(isStaleM5RegularPendingHistoryRow(win,at),false);
assert.equal(isStaleM5RegularPendingHistoryRow(malformed,at),true);
assert.equal(isStaleM5RegularPendingHistoryRow(finalizedWithoutResult,at),true);
const filtered=filterStaleM5RegularPendingHistory([stale,recent,missing,otc,m1,win,malformed,finalizedWithoutResult],{timeframe:'M5',marketMode:'REGULAR'});
assert.equal(filtered.length,2);
assert.equal(filtered.some(x=>['stale-m5-regular','missing-m5-cloud','m5-otc','m1-regular','malformed-m5-pending','finalized-without-result'].includes(x.id)),false);
assert.equal(filtered.some(x=>x.id==='recent-m5-regular'),true);
assert.equal(filtered.some(x=>x.id==='valid-m5-win'),true);
assert.equal(filterStaleM5RegularPendingHistory([otc],{timeframe:'M5',marketMode:'OTC'}).length,0);
assert.equal(filterStaleM5RegularPendingHistory([m1],{timeframe:'M1',marketMode:'REGULAR'}).length,0);
`,context);
console.log('PASS: stale M1/M5 Mercado/OTC PENDING hidden; recent PENDING and finalized WIN preserved');
