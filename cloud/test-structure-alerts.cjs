'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {StructureAlerts,zones,evaluate,countRegionVisits}=require('./structure-alerts');
const T=1800000000000,z={kind:'SUPPORT',price:100,lower:99.8,upper:100.2,touches:2,formedAt:T-600000};
for(const tf of ['M1','M5'])test(tf+' strong candidate independent of expiry and rejection',()=>{
 const d=tf==='M5'?300000:60000,rows=[{open:101,close:101,high:101.3,low:100.7,from:T-2*d,to:T-d},{open:100.4,close:100.8,high:101,low:100,from:T-d,to:T}];
 const live={open:100.8,close:100.6,high:100.9,low:100.4,from:T,to:T+d};
 const a=evaluate(z,rows,live,'UP',1,T+1000,tf),late=evaluate(z,rows,live,'UP',1,T+d-1,tf);
 assert.equal(a.state,'WATCH');assert.equal(a.expiryAt,null);assert.equal(a.executable,false);assert.equal(a.id,late.id);assert.equal(late.state,'WATCH');assert.equal(evaluate(z,rows,live,'NEUTRAL',1,T+1,tf),null);
 const next=evaluate(z,rows,{...live,from:T+d,to:T+2*d},'UP',1,T+d+1,tf);assert.equal(a.regionKey,next.regionKey);
});
test('confirmed pivots, historical continuity and feed freshness',()=>{
 const d=60000,history=Array.from({length:60},(_,i)=>({from:T-(60-i)*d,to:T-(59-i)*d,open:100+i*.01,close:100+i*.01+.005,low:99.8+i*.01,high:100.2+i*.01,confirmed:true}));
 history[15].low=98;history[25].low=98;
 assert(zones(history,.4).some(z=>z.touches===2));assert(!zones(history.slice(0,27),.4).some(z=>z.touches===2));
 const engine=new StructureAlerts(),input={asset:'TEST',timeframe:'M1',isOtc:false,rows:[...history,{from:T,to:T+d,open:100.6,close:100.6,low:100.5,high:100.7,receivedAt:T+1000}],now:T+1000,available:true};
 assert.equal(engine.analyze(input).status,'ANALYZING');assert.equal(engine.analyze({...input,now:T+12000}).status,'UNAVAILABLE');assert.equal(engine.analyze({...input,available:false}).alerts.length,0);
 assert.equal(engine.analyze({...input,rows:input.rows.filter((_,i)=>i!==40)}).status,'WARMING');
});
test('structural visits are separated by exit, not candle count',()=>{const zone={...z,formedAt:0};const rows=[true,true,false,true,false,true,false,true].map((inside,i)=>({from:i,to:i+1,low:inside?100:101,high:102}));assert.equal(countRegionVisits(zone,rows),4);});
