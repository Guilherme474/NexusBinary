'use strict';
const assert=require('node:assert/strict');
const {calculate,csv}=require('./trading-journal-enhancements.js');
const rows=[
 {date:'2026-11-01',profit:100,loss:0,operations:3},
 {date:'2026-11-02',profit:0,loss:40,operations:2},
 {date:'2026-11-03',profit:0,loss:0,operations:0,status:'no-trade'},
 {date:'2026-11-04',profit:30,loss:0,operations:1}
];
const result=calculate(rows,1000);
assert.equal(result.grossProfit,130);assert.equal(result.grossLoss,40);assert.equal(result.net,90);assert.equal(result.currentBalance,1090);
assert.equal(result.positiveDays,2);assert.equal(result.negativeDays,1);assert.equal(result.flatDays,1);
assert.ok(Math.abs(result.positiveRate-200/3)<1e-10);assert.equal(result.maxDrawdown,40);assert.ok(Math.abs(result.maxDrawdownPct-(40/1100*100))<1e-10);
assert.equal(result.bestDay.net,100);assert.equal(result.worstDay.net,-40);assert.match(csv(rows),/Data/);assert.match(csv(rows),/2026-11-02/);assert.match(csv(rows),/Resultado líquido/);
console.log('NEXUS journal analytics tests: OK');
