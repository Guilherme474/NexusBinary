'use strict';
const assert=require('node:assert/strict');
const {RetracementTracker}=require('./retracement-tracker');
function run(direction,closes,touch,expected){
 const tracker=new RetracementTracker(),t=1800000000000,price=100,expiry=t+60000;
 const alert={id:'zone',price,direction,expiryAt:expiry};
 const row=(close,confirmed=false)=>({from:t,to:expiry,close,confirmed});
 tracker.update({asset:'TEST',timeframe:'M1',isOtc:false,alerts:[alert],rows:[row(closes[0])],now:t+1000});
 if(touch)tracker.update({asset:'TEST',timeframe:'M1',isOtc:false,alerts:[],rows:[row(100)],now:t+2000});
 const result=tracker.update({asset:'TEST',timeframe:'M1',isOtc:false,alerts:[],rows:[row(closes[1],true)],now:expiry+1000});
 assert.equal(result[0].status,expected);
 assert.equal(result[0].touchedAt!==null,touch);
}
run('CALL',[101,102],true,'WIN');
run('CALL',[101,99],true,'LOSS');
run('PUT',[99,98],true,'WIN');
run('PUT',[99,101],true,'LOSS');
run('CALL',[101,100],true,'DRAW');
run('CALL',[101,102],false,'NOT_REACHED');
console.log('PASS retracement: WIN/LOSS/DRAW/NOT_REACHED without Gale');
