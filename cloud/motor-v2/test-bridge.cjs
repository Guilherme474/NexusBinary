'use strict';const assert=require('assert');const {normalize}=require('./iq-option-bridge-transport');const {ClosedCandleGate}=require('./closed-candle-gate');
const c=normalize({from:1700000000,open:1,max:2,min:.5,close:1.5,volume:10,complete:true});assert.equal(c.t,1700000000000);assert.equal(c.closed,true);
const g=new ClosedCandleGate(),e={symbol:'EURUSD-OTC',timeframe:'M1',market:'OTC',candle:c};assert(g.accept(e).ok);assert.equal(g.accept(e).reason,'DUPLICATE_CANDLE');console.log('bridge contract ok');
