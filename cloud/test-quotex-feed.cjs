"use strict";
const assert = require("assert");
const { QuotexFeed, normalizeAsset, normalizeCandle, tokenFromEnv } = require("./quotex-feed");

assert.equal(normalizeAsset("EURUSD_otc"), "EUR/USD-OTC");
assert.equal(normalizeAsset("GBPUSD"), "GBP/USD");
assert.equal(tokenFromEnv('42["authorization",{"session":"abc123","isDemo":1}]'), "abc123");
assert.equal(tokenFromEnv("plain-token"), "plain-token");
const selectedAssets = new QuotexFeed({enabled:false,ssid:""}).assets;
assert.deepEqual(selectedAssets,["EURUSD_otc","USDJPY_otc","GBPJPY_otc","EURGBP_otc"]);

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
assert.equal(normalizeCandle("EURUSD", {timestamp:1000,open:1,high:2,low:.5,close:1.5}, 60), null);

const missingAssets = new QuotexFeed({enabled:true,ssid:"test",assets:[]});
let status;
missingAssets.on("status", info => { status=info.state; });
missingAssets.start();
assert.equal(status,"WAITING_ASSETS");

const missingCredentials = new QuotexFeed({enabled:true,ssid:"",identifier:"",password:""});
missingCredentials.on("status",info=>{status=info.state});
missingCredentials.start();
assert.equal(status,"WAITING_CREDENTIALS");

const feed = new QuotexFeed({enabled:true,ssid:"test",assets:["EURUSD_otc"]});
const sent=[], emitted=[];
feed.sendRaw = packet => sent.push(packet);
feed.on("candle", candle => emitted.push(candle));
feed.onMessage('0{"sid":"socket-test"}');
assert.deepEqual(sent,["40"],"wait for namespace CONNECT before authorizing");
feed.onMessage('40{"sid":"namespace-test"}');
assert.equal(sent[1],'42["authorization",{"session":"test","isDemo":1,"tournamentId":0}]');
feed.onMessage('42["s_authorization",{"isSuccessful":true}]');
assert.equal(feed.authenticated,true);
assert(sent.some(packet=>packet.includes('"history/load"')));

feed.onMessage('42["realtime_price",[["EURUSD_otc",1800000000,1.2],["EURUSD_otc",1800000010,1.4]]]');
assert.equal(emitted.filter(c=>c.timeframe==='M1'&&!c.confirmed).at(-1).high,1.4);
feed.onMessage('42["realtime_price",["EURUSD_otc",1800000060,1.3]]');
assert.equal(emitted.filter(c=>c.timeframe==='M1'&&c.confirmed).length,1);
assert.equal(emitted.find(c=>c.timeframe==='M1'&&c.confirmed).close,1.4);
const count=emitted.length;
feed.onMessage('42["realtime_price",["EURUSD_otc",1800000005,999]]');
feed.onMessage('42["realtime_price",["EURUSD",1800000070,999]]');
assert.equal(emitted.length,count,"old or regular-market ticks do not mutate Quotex OTC candles");
feed.stop();

const denied = new QuotexFeed({enabled:true,ssid:"test",assets:["EURUSD_otc"]});
denied.on("status", info=>{status=info.state});
denied.onMessage('42["s_authorization",{"isSuccessful":false}]');
assert.equal(denied.authenticated,false);
assert.equal(status,"AUTH_FAILED");
console.log("quotex-feed tests: ok");

(async()=>{
  const viaCredentials = new QuotexFeed({enabled:true,ssid:"",identifier:"user@example.com",
    password:"hidden-password",login:async()=>({ssid:"fresh-session",cookieHeader:"laravel_session=abc"})});
  let connected=false;
  viaCredentials.connect=()=>{connected=true};
  await viaCredentials.start();
  assert.equal(viaCredentials.ssid,"fresh-session");
  assert.equal(viaCredentials.cookieHeader,"laravel_session=abc");
  assert.equal(connected,true);
  viaCredentials.stop();
})().catch(error=>{console.error(error);process.exitCode=1});
