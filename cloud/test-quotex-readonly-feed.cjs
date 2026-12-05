"use strict";
const assert = require("node:assert/strict");
const { normalizePairs, normalizeTick } = require("./quotex-readonly-feed");

assert.deepEqual(normalizePairs("EURUSD_otc,BTCUSD_otc,EURUSD_otc"), ["EURUSD_otc", "BTCUSD_otc"]);
assert.throws(() => normalizePairs(""), /quotex_pairs_required/);
assert.throws(() => normalizePairs(Array.from({length:21}, (_, i) => "PAIR" + i)), /quotex_max_20_pairs/);
assert.throws(() => normalizePairs("EURUSD;DROP"), /quotex_invalid_pair/);

assert.equal(normalizeTick({type:"ready"}), null);
assert.equal(normalizeTick({type:"tick",symbol:"EURUSD_otc",candle:{open:1,high:0.9,low:0.8,close:0.85,epoch:1}}), null);
const candle = normalizeTick({type:"tick",symbol:"EURUSD_otc",price:1.15,candle:{
  timeframe:"M1",time:"2026-12-05T12:00:00Z",epoch:1796472000,
  open:1.1,high:1.2,low:1.05,close:1.15,seconds_left:20
}});
assert.equal(candle.source, "QUOTEX_READONLY_PROVIDER");
assert.equal(candle.broker, "quotex");
assert.equal(candle.asset, "EURUSD_otc");
assert.equal(candle.timeframe, "M1");
assert.equal(candle.open, 1.1);
assert.equal(candle.close, 1.15);
assert.equal(candle.secondsLeft, 20);
assert.equal(Object.isFrozen(candle), true);

// Explicitly verify the adapter surface exposes no order/trade/balance operation.
const { QuotexReadonlyFeed } = require("./quotex-readonly-feed");
const prototypeMethods = Object.getOwnPropertyNames(QuotexReadonlyFeed.prototype);
assert.deepEqual(prototypeMethods.sort(), ["_connect","_scheduleReconnect","constructor","start","stop"].sort());
console.log("quotex-readonly-feed: all tests passed");
