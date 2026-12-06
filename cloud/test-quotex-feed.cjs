"use strict";
const assert = require("node:assert/strict");
const { QuotexFeed, evaluateCandles, marketOf, PERIODS } = require("./quotex-feed");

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

const feed = new QuotexFeed({ WebSocket: class FakeWebSocket {} });
assert.deepEqual([...feed.profiles.keys()].sort(), ["M1:OTC", "M5:OTC"]);
assert.equal(feed.snapshot("M1", "REGULAR").config.marketMode, "OTC", "Quotex snapshots must always be OTC");
feed.candles.M1.set("EURUSD_otc", trend);
const published = [];
feed.on("signal", item => published.push(item));
feed._evaluate("M1", "OTC", "EURUSD_otc", trend, 2400, trend[39].close);
assert.equal(published.length, 1, "only an accepted visible signal is published");
assert.equal(published[0].source, "QUOTEX");
assert.equal(published[0].market, "OTC");
assert.equal(published[0].isOtc, true);

const nextTrend = trend.map(c => ({ ...c, time: c.time + 60 }));
const profile = feed.profiles.get("M1:OTC");
profile.operation = null;
profile.validationRequired = true;
feed.candles.M1.set("EURUSD_otc", nextTrend);
feed._evaluate("M1", "OTC", "EURUSD_otc", nextTrend, 2460, nextTrend[39].close);
assert.equal(published.length, 1, "post-loss validation must not be emitted as a visible signal");
assert.ok(profile.internalOperation?.internalValidation, "post-loss candidate remains internal");
assert.equal(profile.operation, null);

console.log("Quotex feed unit tests: OK");
