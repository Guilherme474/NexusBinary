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
let clock=1800000000000;now=()=>clock;
for(const v of [null,undefined,'','  ',false,true,'bad',-1,101]) {
 assert.equal(parseReportedPayout(v),null);assert.equal(payoutFromCommission(v),null);
}
assert.equal(payoutFromCommission(11),89);assert.equal(payoutFromCommission(0.11),89);
assert.equal(parseReportedPayout(0.89),89);assert.equal(parseReportedPayout(0.01),1);
const asset='EUR/USD-OTC';registerActive(76,asset);
emitInitialization({turbo:{actives:{76:{name:'EURUSD-OTC',enabled:true,option:{profit:{commission:11}},schedule:[{open:clock/1000-60,close:clock/1000+3600}]}}}});
let product=market[asset].products['turbo-option'];assert.equal(product.open,true);assert.equal(product.payout,89);
emitInitialization({binary:{actives:{76:{name:'EURUSD-OTC',enabled:true,is_enabled:false,option:{profit:{commission:null}}}}}});
assert.equal(product.listedNow,true,'partial response must not erase turbo listing');
assert.equal(market[asset].products['binary-option'].payout,null);
assert.equal(productTradeabilityDiagnostic(market[asset].products['binary-option']).reason,'disabled');
emitDigitalUnderlyings({underlying:[{active_id:76,is_enabled:false,payout:null}]});
assert.equal(market[asset].products['digital-option'].open,false);
assert.equal(market[asset].products['digital-option'].payout,null);
emitDigitalUnderlyings({underlying:[{active_id:76,is_enabled:true,payout:0.01}]});
assert.equal(market[asset].products['digital-option'].payout,1,'normalize once');
emitInitialization({turbo:{actives:{76:{name:'EURUSD-OTC',enabled:true,option:{profit:{commission:11}},schedule:[{open:clock/1000-120,close:clock/1000-60}]}}}});
assert.equal(productTradeabilityDiagnostic(product).reason,'schedule_closed');
assert.equal(productTradeableNow(product),false,'closed schedule stays blocked');
`,context);
console.log('PASS: null payouts, commission bounds, enabled flags, partial catalogues, schedule diagnostics');
