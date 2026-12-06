"use strict";
const assert = require("node:assert/strict");
const { evaluateCandles, marketOf, PERIODS } = require("./quotex-feed");

assert.equal(marketOf("EURUSD_otc"), "OTC");
assert.equal(marketOf("EURUSD"), "REGULAR");
assert.deepEqual(PERIODS, { M1: 60, M5: 300 });

const trend = [];
for (let i = 0; i < 40; i++) {
  const open = 1.1000 + i * 0.0002;
  trend.push({ time: i * 60, open, close: open + 0.00015, high: open + 0.0002, low: open - 0.00005, closed: true });
}
const signal = evaluateCandles(trend);
assert.ok(signal, "strong upward sequence should pass the independent Quotex filter");
assert.equal(signal.direction, "CALL");

const flat = trend.map((c, i) => ({ ...c, open: 1.1, close: 1.1, high: 1.10001, low: 1.09999, time: i * 60 }));
assert.equal(evaluateCandles(flat), null, "flat candles must not create a signal");

console.log("Quotex feed unit tests: OK");
