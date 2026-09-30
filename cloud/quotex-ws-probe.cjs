"use strict";

// A single, read-only, unauthenticated Socket.IO connection. No orders or credentials.
const WebSocket = require("ws");
const url = "wss://ws2.qxbroker.com/socket.io/?EIO=3&transport=websocket";
const seen = new Set();
let opened = false;
let subscribed = false;
let quoteFrames = 0;
let httpStatus = null;
let mitigated = false;
let closeCode = null;
let errorType = null;

const ws = new WebSocket(url, {
  handshakeTimeout: 12000,
  headers: {
    Origin: "https://qxbroker.com",
    Referer: "https://qxbroker.com/en/trade",
    "User-Agent": "NexusBinary-Quotex-Feed/1.0"
  }
});
ws.on("open", () => { opened = true; });
ws.on("unexpected-response", (_request, response) => {
  httpStatus = response.statusCode;
  mitigated = response.headers["cf-mitigated"] === "challenge";
  response.resume();
});
ws.on("error", error => { errorType = error.name; });
ws.on("close", code => { closeCode = code; });
ws.on("message", data => {
  const raw = String(data);
  if (raw === "2") return ws.send("3");
  if (raw.startsWith("0")) return ws.send("40");
  if (raw === "40" || raw.startsWith("40{")) {
    if (subscribed) return;
    subscribed = true;
    ws.send('42["instruments/update",{"asset":"EURUSD_otc","period":60}]');
    return;
  }
  if (raw.startsWith("42")) {
    try {
      const frame = JSON.parse(raw.slice(2));
      if (typeof frame[0] === "string") seen.add(frame[0].slice(0, 60));
    } catch {}
  } else if (raw.startsWith("[")) {
    quoteFrames++;
  }
});

setTimeout(() => {
  console.log("QUOTEX_WS_PROBE " + JSON.stringify({
    opened, subscribed, httpStatus, mitigated, closeCode, errorType,
    events: [...seen].sort(), quoteFrames
  }));
  ws.terminate();
}, 16000);
