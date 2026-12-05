"use strict";
const assert = require("node:assert/strict");
const {
  QuotexDirectReadonlyFeed, normalizeDepth, parseSocketIoEvent, ALLOWED_OUTBOUND_EVENTS
} = require("./quotex-direct-readonly-ws");

assert.deepEqual([...ALLOWED_OUTBOUND_EVENTS].sort(), ["authorization", "depth/follow", "depth/unfollow"]);
assert.equal(parseSocketIoEvent('42["depth",{"asset":"EURUSD_otc"}]').event, "depth");
assert.equal(parseSocketIoEvent("2"), null);
assert.equal(normalizeDepth({asset:"EURUSD_otc",time:1700000000,open:1,high:2,low:0.5,close:1.5}).asset, "EURUSD_otc");
assert.equal(normalizeDepth({asset:"EURUSD_otc",time:1700000000,open:1,high:0.5,low:0.4,close:1.5}), null);
assert.throws(() => new QuotexDirectReadonlyFeed({pairs:["EURUSD_otc"]}), /ssid_required/);
assert.throws(() => new QuotexDirectReadonlyFeed({ssid:"x",pairs:[]}), /pairs_required/);

class FakeSocket {
  static OPEN = 1;
  constructor() { this.readyState = 0; this.sent = []; this.handlers = {}; FakeSocket.instance = this; }
  on(name, fn) { this.handlers[name] = fn; }
  send(value) { this.sent.push(value); }
  close() { this.readyState = 3; }
  emit(name, ...args) { this.handlers[name]?.(...args); }
}
const feed = new QuotexDirectReadonlyFeed({ssid:"test-session",pairs:["EURUSD_otc"],WebSocketImpl:FakeSocket});
const starting = feed.start();
const socket = FakeSocket.instance;
socket.readyState = 1;
socket.emit("message", "0{}");
socket.emit("message", "40");
assert.match(socket.sent[0], /^42\["authorization",/);
assert.equal(socket.sent.some(x => /orders\/open|trade|balance/i.test(x)), false);
socket.emit("message", '42["s_authorization",{"ok":true}]');
starting.then(() => {
  assert.equal(feed.authenticated, true);
  assert.ok(socket.sent.some(x => x === '42["depth/follow","EURUSD_otc"]'));
  socket.emit("message", '42["depth",{"asset":"EURUSD_otc","time":1700000000,"open":1,"high":2,"low":0.5,"close":1.5}]');
  feed.stop();
  console.log("Quotex direct read-only WebSocket tests passed.");
}).catch(error => { console.error(error); process.exitCode = 1; });
