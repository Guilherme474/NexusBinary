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
  direct:{timeframe:'M5',entryAt:at-40*M1,expiryAt:at-35*M1}};
const activeStale={...stale,id:'active-stale-pending'};
engines.M1.operation={id:'active-stale-pending'};
const recent={...stale,id:'recent-m5-regular',direct:{timeframe:'M5',entryAt:at-5*M1,expiryAt:at-4*M1}};
const missing={...stale,id:'missing-m5-cloud',cloudRecordMissing:true,direct:{timeframe:'M5',entryAt:at-M1,expiryAt:at}};
const otc={...stale,id:'m5-otc',profileKey:'M5:OTC',asset:'TEST-OTC',isOtc:true,market:'OTC'};
const target={...otc,id:'usd-pln-otc-0235',asset:'USD/PLN-OTC',entryAt:at-20*M1,direct:{timeframe:'M5',entryAt:at-40*M1,expiryAt:at-35*M1}};
const m1={...stale,id:'m1-regular',timeframe:'M1',profileKey:'M1:REGULAR',direct:{timeframe:'M1',entryAt:at-12*M1,expiryAt:at-11*M1}};
const m1Otc={...m1,id:'m1-otc',profileKey:'M1:OTC',asset:'TEST-OTC',isOtc:true,market:'OTC'};
const win={...stale,id:'valid-m5-win',result:'WIN_DIRECT'};
const malformed={id:'malformed-m5-pending',timeframe:'M5',profileKey:'M5:REGULAR',result:'PENDING'};
const priceActionPendingRow={...stale,id:'h1-reteste',engine:'PRICE_ACTION',profileKey:'PRICE_ACTION:M5:OTC'};
const finalizedExpired={...stale,id:'finalized-but-pending-expired',status:'FINALIZED'};
assert.equal(isStaleM5RegularPendingHistoryRow(stale,at),true);
assert.equal(isStaleM5RegularPendingHistoryRow(activeStale,at),false,'active engine operations are never hidden');
engines.M1.operation=null;
assert.equal(isStaleM5RegularPendingHistoryRow(recent,at),false,'recent M5 PENDING remains visible');
assert.equal(isStaleM5RegularPendingHistoryRow(missing,at),false,'cloud-missing flag alone cannot hide an unexpired PENDING');
assert.equal(isStaleM5RegularPendingHistoryRow(otc,at),true,'expired M5 OTC PENDING is hidden');
assert.equal(isStaleM5RegularPendingHistoryRow(target,at),true,'expired USD/PLN-OTC M5 PENDING is hidden');
assert.equal(isStaleM5RegularPendingHistoryRow(m1,at),true,'expired M1 regular PENDING is hidden');
assert.equal(isStaleM5RegularPendingHistoryRow(m1Otc,at),true,'expired M1 OTC PENDING is hidden');
assert.equal(isStaleM5RegularPendingHistoryRow(win,at),false,'final results remain visible');
assert.equal(isStaleM5RegularPendingHistoryRow(malformed,at),false,'rows without expiry evidence remain visible');
assert.equal(isStaleM5RegularPendingHistoryRow(priceActionPendingRow,at),false,'PRICE_ACTION/H1 Reteste is exempt');
assert.equal(isStaleM5RegularPendingHistoryRow(finalizedExpired,at),true,'only PENDING plus elapsed expiry/grace is relevant');
const rows=[stale,activeStale,recent,missing,otc,target,m1,m1Otc,win,malformed,priceActionPendingRow,finalizedExpired];
const filtered=filterStaleM5RegularPendingHistory(rows,{timeframe:'ALL',marketMode:'ALL',market:'ALL'});
assert.deepEqual(filtered.map(x=>x.id).sort(),['active-stale-pending','h1-reteste','malformed-m5-pending','missing-m5-cloud','recent-m5-regular','valid-m5-win'].sort());
assert.equal(filterStaleM5RegularPendingHistory([target],{timeframe:'M5',marketMode:'OTC',market:'OTC'}).length,0);
assert.equal(filterStaleM5RegularPendingHistory([m1Otc],{timeframe:'M1',marketMode:'OTC',market:'OTC'}).length,0);
assert.equal(filterStaleM5RegularPendingHistory([priceActionPendingRow],{timeframe:'M5',marketMode:'PRICE_ACTION',market:'OTC'}).length,1);
`,context);
console.log('PASS: expired M1/M5 PENDING hidden across REGULAR/OTC; active, undated, final and PRICE_ACTION rows preserved');

console.log('PASS: stale M1/M5 Mercado/OTC PENDING hidden; recent PENDING and finalized WIN preserved');
