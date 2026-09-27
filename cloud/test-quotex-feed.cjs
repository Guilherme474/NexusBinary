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
const sent=[], emitted=[], histories=[], states=[];
feed.sendRaw = packet => sent.push(packet);
feed.on("candle", candle => emitted.push(candle));
feed.on("history", history => histories.push(history));
feed.on("status", info => states.push(info.state));
feed.onMessage('0{"sid":"socket-test"}');
assert.deepEqual(sent,["40"],"wait for namespace CONNECT before authorizing");
feed.onMessage('40{"sid":"namespace-test"}');
assert.equal(sent[1],'42["authorization",{"session":"test","isDemo":1,"tournamentId":0}]');
feed.onMessage('42["s_authorization",{"isSuccessful":true}]');
assert.equal(feed.authenticated,true);
assert.equal(states.at(-1),"WAITING_DATA","auth alone does not claim a live feed");
assert(sent.some(packet=>packet.includes('"history/load"')));
const historyRequests = sent.filter(packet=>packet.includes('"history/load"'))
  .map(packet=>JSON.parse(packet.slice(2))[1]);
assert.equal(historyRequests.length,2);
assert.equal(String(historyRequests[0].index).length,12);
assert.notEqual(historyRequests[0].index,historyRequests[1].index);

const historyRow={from:1800000000,open:1,high:2,low:.5,close:1.5};
feed.onMessage(JSON.stringify({asset:"EURUSD_otc",index:historyRequests[1].index,data:[historyRow]}));
assert.equal(histories.length,1);
assert.equal(histories[0].timeframe,300,"raw history keeps the requested M5 period");
feed.onMessage(JSON.stringify({asset:"EURUSD_otc",data:[historyRow]}));
assert.equal(histories.length,1,"unidentified history cannot be assigned to M1 by default");
feed.onMessage(JSON.stringify({asset:"GBPUSD_otc",index:historyRequests[0].index,data:[historyRow]}));
assert.equal(histories.length,1,"history for another asset is ignored");

feed.onMessage('42["realtime_price",[["EURUSD_otc",1800000000,1.2],["EURUSD_otc",1800000010,1.4]]]');
assert.equal(emitted.filter(c=>c.timeframe==='M1'&&!c.confirmed).at(-1).high,1.4);
feed.onMessage('[["EURUSD_otc",1800000020,1.6,0]]');
assert.equal(emitted.filter(c=>c.timeframe==='M1'&&!c.confirmed).at(-1).close,1.6);
feed.onMessage('42["realtime_price",["EURUSD_otc",1800000060,1.3]]');
assert.equal(emitted.filter(c=>c.timeframe==='M1'&&c.confirmed).length,1);
assert.equal(emitted.find(c=>c.timeframe==='M1'&&c.confirmed).close,1.6);
const count=emitted.length;
feed.onMessage('42["realtime_price",["EURUSD_otc",1800000005,999]]');
feed.onMessage('42["realtime_price",["EURUSD",1800000070,999]]');
feed.onMessage('[["GBPUSD_otc",1800000070,999,0]]');
assert.equal(emitted.length,count,"old or regular-market ticks do not mutate Quotex OTC candles");
feed.lastTickAt.clear();
feed.liveBuckets.clear();
feed.onMessage(JSON.stringify([["EURUSD_otc",Math.floor(Date.now()/1000),1.3,0]]));
assert.equal(states.at(-1),"READY","the selected broker supplies a recent live quote");
let staleSocketCloses=0;
feed.ws={close:()=>{staleSocketCloses++}};
feed.lastQuoteAt=Date.now()-120001;
feed.heartbeatTick();
assert.equal(states.at(-1),"FEED_STALE");
assert.equal(staleSocketCloses,1);
feed.stop();

const denied = new QuotexFeed({enabled:true,ssid:"test",assets:["EURUSD_otc"]});
denied.on("status", info=>{status=info.state});
denied.onMessage('42["s_authorization",{"isSuccessful":false}]');
assert.equal(denied.authenticated,false);
assert.equal(status,"AUTH_FAILED");
denied.onMessage('42["authorization/reject",{"reason":"expired"}]');
assert.equal(denied.authRejected,true);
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
