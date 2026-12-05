"use strict";

// Experimental, read-only Quotex market-data adapter.
// This module has no account login, balance, order, or trade-execution methods.
const EventEmitter = require("node:events");
const WebSocket = require("ws");

const API_BASE = "https://api.quantexbot.pro/v1";
const MAX_PAIRS = 20;

function normalizePairs(value) {
  const pairs = [...new Set((Array.isArray(value) ? value : String(value || "").split(","))
    .map(item => String(item || "").trim()).filter(Boolean))];
  if (!pairs.length) throw new Error("quotex_pairs_required");
  if (pairs.length > MAX_PAIRS) throw new Error("quotex_max_20_pairs");
  if (pairs.some(pair => !/^[A-Za-z0-9_-]{3,40}$/.test(pair))) throw new Error("quotex_invalid_pair");
  return pairs;
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeTick(message) {
  if (!message || message.type !== "tick") return null;
  const symbol = String(message.symbol || "").trim();
  const candle = message.candle;
  if (!symbol || !candle || typeof candle !== "object") return null;
  const open = finiteNumber(candle.open);
  const high = finiteNumber(candle.high);
  const low = finiteNumber(candle.low);
  const close = finiteNumber(candle.close);
  const epoch = finiteNumber(candle.epoch);
  if ([open, high, low, close, epoch].some(value => value === null)) return null;
  if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) return null;
  return Object.freeze({
    source: "QUOTEX_READONLY_PROVIDER",
    broker: "quotex",
    asset: symbol,
    symbol,
    timeframe: "M1",
    time: new Date(epoch * 1000).toISOString(),
    epoch,
    open,
    high,
    low,
    close,
    price: finiteNumber(message.price),
    secondsLeft: finiteNumber(candle.seconds_left),
    receivedAt: Date.now()
  });
}

class QuotexReadonlyFeed extends EventEmitter {
  constructor({ apiKey, pairs, fetchImpl = globalThis.fetch, WebSocketImpl = WebSocket, reconnectDelayMs = 1500 } = {}) {
    super();
    this.apiKey = String(apiKey || "").trim();
    if (!this.apiKey) throw new Error("quotex_data_api_key_required");
    this.pairs = normalizePairs(pairs);
    this.fetchImpl = fetchImpl;
    this.WebSocketImpl = WebSocketImpl;
    this.reconnectDelayMs = Math.max(500, Number(reconnectDelayMs) || 1500);
    this.stopped = true;
    this.socket = null;
    this.reconnectTimer = null;
    this.connecting = false;
  }

  async start() {
    if (!this.stopped) return;
    this.stopped = false;
    await this._connect();
  }

  async _connect() {
    if (this.stopped || this.connecting) return;
    this.connecting = true;
    try {
      const url = new URL(API_BASE + "/stream/ticks/socket");
      url.search = new URLSearchParams({ broker: "quotex", pairs: this.pairs.join(",") }).toString();
      const response = await this.fetchImpl(url, {
        method: "GET",
        headers: { Authorization: "Bearer " + this.apiKey, Accept: "application/json" }
      });
      if (!response.ok) throw new Error("quotex_ticket_http_" + response.status);
      const payload = await response.json();
      const socketUrl = payload && payload.data && payload.data.url;
      if (!payload.ok || typeof socketUrl !== "string" || !socketUrl.startsWith("wss://")) {
        throw new Error("quotex_ticket_invalid_response");
      }
      if (this.stopped) return;
      const socket = new this.WebSocketImpl(socketUrl);
      this.socket = socket;
      socket.on("open", () => this.emit("status", { state: "connected", broker: "quotex", pairs: this.pairs }));
      socket.on("message", raw => {
        let message;
        try { message = JSON.parse(String(raw)); } catch (_) { return; }
        if (message.type === "ready") {
          this.emit("status", { state: "ready", broker: "quotex", pairs: message.pairs || this.pairs, sessionEndsAt: message.session_ends_at || null });
          return;
        }
        if (message.type === "reconnect") {
          this.emit("status", { state: "reconnecting", reason: "provider_session_ended" });
          try { socket.close(); } catch (_) {}
          return;
        }
        const candle = normalizeTick(message);
        if (candle) this.emit("candle", candle);
        else if (message.type === "tick") this.emit("invalid_tick", { symbol: message.symbol || null });
      });
      socket.on("error", error => this.emit("feed_error", error));
      socket.on("close", (code, reason) => {
        if (this.socket === socket) this.socket = null;
        this.emit("status", { state: "disconnected", code, reason: String(reason || "") });
        this._scheduleReconnect();
      });
    } catch (error) {
      this.emit("feed_error", error);
      this._scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  _scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._connect().catch(error => this.emit("feed_error", error));
    }, this.reconnectDelayMs);
    if (typeof this.reconnectTimer.unref === "function") this.reconnectTimer.unref();
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.socket) {
      const socket = this.socket;
      this.socket = null;
      try { socket.close(1000, "Nexus read-only feed stopped"); } catch (_) {}
    }
    this.emit("status", { state: "stopped", broker: "quotex" });
  }
}

module.exports = { QuotexReadonlyFeed, normalizePairs, normalizeTick };
