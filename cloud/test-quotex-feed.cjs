"use strict";
const assert = require("assert");
const { QuotexFeed, normalizeAsset, normalizeCandle, tokenFromEnv } = require("./quotex-feed");

assert.equal(normalizeAsset("EURUSD_otc"), "EUR/USD-OTC");
assert.equal(normalizeAsset("GBPUSD"), "GBP/USD");
assert.equal(tokenFromEnv('42["authorization",{"session":"abc123","isDemo":1}]'), "abc123");
assert.equal(tokenFromEnv("plain-token"), "plain-token");

const m1 = normalizeCandle("EURUSD_otc", {timestamp:1000,open:1,high:2,low:.5,close:1.5}, 60);
assert.equal(m1.asset, "EUR/USD-OTC");
assert.equal(m1.from, 1000000);
assert.equal(m1.to, 1060000);
assert.equal(m1.timeframe, "M1");
assert.equal(m1.source, "QUOTEX");

const m5 = normalizeCandle("EURUSD_otc", {timestamp:1000,open:1,high:2,low:.5,close:1.5}, 300);
assert.equal(m5.to, 1300000);
assert.equal(m5.timeframe, "M5");
assert.equal(m5.source, "QUOTEX");

assert.equal(normalizeCandle("EURUSD_otc", {timestamp:1000,open:"x",high:2,low:.5,close:1.5}, 60), null);
console.log("quotex-feed tests: ok");
