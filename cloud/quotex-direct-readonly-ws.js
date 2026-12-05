"use strict";

// Unofficial direct Quotex Socket.IO feed. Read-only by construction:
// the only outbound application events are authorization, depth/follow and
// depth/unfollow. No order, balance, account-switch or trading API exists.
const EventEmitter = require("node:events");
const WebSocket = require("ws");

const DEFAULT_URL = "wss://ws2.qxbroker.com/socket.io/?EIO=3&transport=websocket";
const ALLOWED_OUTBOUND_EVENTS = new Set(["authorization", "depth/follow", "depth/unfollow"]);

function parseSocketIoEvent(raw) {
  const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
  if (!text.startsWith("42")) return null;
  try {
    const parsed = JSON.parse(text.slice(2));
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string") return null;
    return { event: parsed[0], data: parsed[1] };
  } catch {
    return null;
  }
}

function normalizeDepth(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const asset = String(data.asset || data.symbol || "").trim();
  const time = Number(data.time ?? data.timestamp ?? data.from);
  const open = Number(data.open);
  const high = Number(data.high);
  const low = Number(data.low);
  const close = Number(data.close);
  if (!asset || ![time, open, high, low, close].every(Number.isFinite)) return null;
  if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) return null;
  return Object.freeze({
    broker: "quotex",
    source: "quotex_direct_websocket",
    asset,
    timeframe: "M1",
    epoch: time > 1e12 ? Math.floor(time / 1000) : Math.floor(time),
    open, high, low, close,
    volume: Number.isFinite(Number(data.volume)) ? Number(data.volume) : null,
    receivedAt: Date.now()
  });
}

class QuotexDirectReadonlyFeed extends EventEmitter {
  constructor({ ssid, pairs, isDemo = true, WebSocketImpl = WebSocket, url = DEFAULT_URL, reconnect = false } = {}) {
    super();
    this.ssid = String(ssid || "").trim();
    if (!this.ssid) throw new Error("quotex_ssid_required");
    this.pairs = [...new Set((Array.isArray(pairs) ? pairs : String(pairs || "").split(","))
      .map(x => String(x || "").trim()).filter(Boolean))];
    if (!this.pairs.length) throw new Error("quotex_pairs_required");
    if (this.pairs.length > 20 || this.pairs.some(x => !/^[A-Za-z0-9_-]{3,40}$/.test(x))) {
      throw new Error("quotex_invalid_pairs");
    }
    this.isDemo = Boolean(isDemo);
    this.WebSocketImpl = WebSocketImpl;
    this.url = url;
    this.reconnect = Boolean(reconnect);
    this.socket = null;
    this.stopped = true;
    this.authenticated = false;
    this.namespaceReady = false;
    this.subscribed = new Set();
  }

  _sendEvent(event, data) {
    if (!ALLOWED_OUTBOUND_EVENTS.has(event)) throw new Error("quotex_event_not_allowed");
    if (!this.socket || this.socket.readyState !== this.WebSocketImpl.OPEN) {
      throw new Error("quotex_socket_not_open");
    }
    this.socket.send("42" + JSON.stringify([event, data]));
  }

  start() {
    if (!this.stopped) return Promise.resolve();
    this.stopped = false;
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = new this.WebSocketImpl(this.url, {
        headers: {
          Origin: "https://qxbroker.com",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
          "Cache-Control": "no-cache",
          Pragma: "no-cache"
        },
        handshakeTimeout: 12000
      });
      this.socket = socket;
      socket.on("open", () => this.emit("status", { state: "transport_open" }));
      socket.on("message", raw => {
        const msg = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
        if (msg === "2") { if (socket.readyState === this.WebSocketImpl.OPEN) socket.send("3"); return; }
        if (msg.startsWith("0")) {
          this.emit("status", { state: "engine_handshake" });
          return;
        }
        if (msg === "40") {
          this.namespaceReady = true;
          this._sendEvent("authorization", {
            session: this.ssid,
            isDemo: this.isDemo ? 1 : 0,
            tournamentId: 0
          });
          this.emit("status", { state: "authorizing" });
          return;
        }
        if (msg.startsWith("451-") || msg.startsWith("452-") || msg.startsWith("453-")) {
          // Some Quotex builds acknowledge authorization with a Socket.IO
          // binary-ack frame. Treat only an explicit authorization success as valid.
          const body = msg.slice(4);
          if (/authorization.{0,40}success/i.test(body)) this._onAuthenticated(resolve, () => { settled = true; });
          if (/authorization.{0,40}(fail|error|invalid)/i.test(body)) {
            const error = new Error("quotex_authorization_rejected");
            this.emit("feed_error", error);
            if (!settled) { settled = true; reject(error); }
          }
          return;
        }
        const packet = parseSocketIoEvent(msg);
        if (!packet) return;
        if (packet.event === "s_authorization") {
          this._onAuthenticated(resolve, () => { settled = true; });
          return;
        }
        if (packet.event === "depth") {
          const candle = normalizeDepth(packet.data);
          if (candle && this.pairs.includes(candle.asset)) this.emit("candle", candle);
          return;
        }
        if (packet.event === "tick") {
          const tick = packet.data;
          if (tick && this.pairs.includes(String(tick.asset || tick.symbol || ""))) this.emit("tick", tick);
          return;
        }
        if (packet.event === "authorization_error" || packet.event === "error") {
          const error = new Error("quotex_feed_rejected_request");
          this.emit("feed_error", error);
          if (!settled) { settled = true; reject(error); }
        }
      });
      socket.on("error", error => {
        this.emit("feed_error", error);
        if (!settled) { settled = true; reject(error); }
      });
      socket.on("close", (code, reason) => {
        this.authenticated = false;
        this.namespaceReady = false;
        this.subscribed.clear();
        this.emit("status", { state: "closed", code, reason: String(reason || "") });
        if (!settled) { settled = true; reject(new Error("quotex_socket_closed_before_auth")); }
      });
      this.once("authenticated", () => {
        if (!settled) { settled = true; resolve(); }
      });
    });
  }

  _onAuthenticated() {
    if (this.authenticated) return;
    this.authenticated = true;
    this.emit("authenticated");
    this.emit("status", { state: "authenticated", mode: this.isDemo ? "demo" : "real" });
    for (const pair of this.pairs) this.subscribe(pair);
  }

  subscribe(pair) {
    const asset = String(pair || "").trim();
    if (!this.authenticated) throw new Error("quotex_not_authenticated");
    if (!this.pairs.includes(asset)) throw new Error("quotex_pair_not_configured");
    if (this.subscribed.has(asset)) return;
    this._sendEvent("depth/follow", asset);
    this.subscribed.add(asset);
  }

  unsubscribe(pair) {
    const asset = String(pair || "").trim();
    if (!this.authenticated || !this.subscribed.has(asset)) return;
    this._sendEvent("depth/unfollow", asset);
    this.subscribed.delete(asset);
  }

  stop() {
    this.stopped = true;
    for (const pair of [...this.subscribed]) {
      try { this.unsubscribe(pair); } catch {}
    }
    if (this.socket) {
      try { this.socket.close(); } catch {}
      this.socket = null;
    }
    this.authenticated = false;
    this.namespaceReady = false;
    this.subscribed.clear();
  }
}

module.exports = { QuotexDirectReadonlyFeed, normalizeDepth, parseSocketIoEvent, ALLOWED_OUTBOUND_EVENTS };
