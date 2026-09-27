"use strict";

const WebSocket = require("ws");
const { EventEmitter } = require("events");
const { loginQuotex } = require("./quotex-auth");

const DEFAULT_URL = process.env.QUOTEX_WS_URL || "wss://ws2.qxbroker.com/socket.io/?EIO=3&transport=websocket";
const DEFAULT_ASSETS = String(process.env.QUOTEX_ASSETS || "EURUSD_otc,USDJPY_otc,GBPJPY_otc,EURGBP_otc")
  .split(",").map(v => v.trim()).filter(Boolean);

function tokenFromEnv(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const match = raw.match(/"session"\s*:\s*"([^"]+)"/);
  return match ? match[1] : raw;
}

function normalizeAsset(value) {
  const raw = String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!raw) return "";
  const otc = raw.endsWith("OTC");
  const core = otc ? raw.slice(0, -3) : raw;
  if (core.length === 6 && /^[A-Z]{6}$/.test(core)) {
    return `${core.slice(0,3)}/${core.slice(3)}${otc ? "-OTC" : ""}`;
  }
  return otc ? `${core}-OTC` : core;
}

function epochMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return n < 10000000000 ? n * 1000 : n;
}

function normalizeCandle(asset, row, timeframe) {
  const normalized = normalizeAsset(asset);
  if (!normalized.endsWith("-OTC")) return null;
  const from = epochMs(row?.from ?? row?.timestamp ?? row?.time ?? row?.at);
  const duration = Number(timeframe) === 300 ? 300000 : 60000;
  const open = Number(row?.open);
  const high = Number(row?.high);
  const low = Number(row?.low);
  const close = Number(row?.close);
  if (![from,open,high,low,close].every(Number.isFinite)) return null;
  return {
    asset: normalized,
    from,
    to: epochMs(row?.to) || from + duration,
    open, high, low, close,
    volume: Number(row?.volume || 0),
    confirmed: (epochMs(row?.to) || from + duration) <= Date.now(),
    source: "QUOTEX",
    timeframe: duration === 300000 ? "M5" : "M1"
  };
}

class QuotexFeed extends EventEmitter {
  constructor(options = {}) {
    super();
    this.enabled = options.enabled ?? String(process.env.QUOTEX_ENABLED || "0") === "1";
    this.url = options.url || DEFAULT_URL;
    this.initialSsid = tokenFromEnv(options.ssid ?? process.env.QUOTEX_SSID);
    this.ssid = this.initialSsid;
    this.identifier = String(options.identifier ?? process.env.QUOTEX_IDENTIFIER ?? "").trim();
    this.password = String(options.password ?? process.env.QUOTEX_PASSWORD ?? "");
    this.login = options.login || loginQuotex;
    this.cookieHeader = "";
    this.authPromise = null;
    this.authRejected = false;
    const configuredAssets = options.assets ?? DEFAULT_ASSETS;
    this.assets = [...new Set((Array.isArray(configuredAssets) ? configuredAssets : String(configuredAssets).split(","))
      .map(value => String(value).trim()).filter(value => normalizeAsset(value).endsWith("-OTC")))];
    this.allowedAssets = new Set(this.assets.map(normalizeAsset));
    this.historyRequests = new Map();
    this.nextHistoryIndex = Math.floor(Date.now() / 10);
    this.ws = null;
    this.connected = false;
    this.authenticated = false;
    this.liveReady = false;
    this.lastQuoteAt = 0;
    this.feedStale = false;
    this.reconnectTimer = null;
    this.backoffMs = 2000;
    this.closedByUser = false;
    this.liveBuckets = new Map();
    this.lastTickAt = new Map();
    this.heartbeatTimer = null;
  }

  start() {
    if (!this.enabled) return this.emit("status", {state:"DISABLED"});
    if (!this.assets.length) return this.emit("status", {state:"WAITING_ASSETS"});
    this.closedByUser = false;
    if (this.ssid) return this.connect();
    if (!this.identifier || !this.password) return this.emit("status", {state:"WAITING_CREDENTIALS"});
    return this.obtainSession();
  }

  obtainSession() {
    if (this.closedByUser || this.authPromise) return this.authPromise;
    this.emit("status", {state:"AUTHENTICATING"});
    this.authPromise = Promise.resolve().then(() => this.login({
      identifier:this.identifier,password:this.password
    })).then(session => {
      if (this.closedByUser) return;
      if (!session?.ssid) throw new Error("LOGIN_LAYOUT_CHANGED");
      this.ssid = tokenFromEnv(session.ssid);
      this.cookieHeader = String(session.cookieHeader || "");
      this.connect();
    }).catch(err => {
      if (this.closedByUser) return;
      const state = ["WAITING_CREDENTIALS","AUTH_FAILED","VERIFICATION_REQUIRED","LOGIN_CHALLENGE",
        "LOGIN_REDIRECT_BLOCKED","LOGIN_LAYOUT_CHANGED"].includes(err?.code || err?.message)
        ? err.code || err.message : "LOGIN_UNAVAILABLE";
      this.emit("status", {state});
      if (state === "LOGIN_UNAVAILABLE") this.scheduleReconnect();
    }).finally(() => { this.authPromise = null; });
    return this.authPromise;
  }

  stop() {
    this.closedByUser = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    try { this.ws?.close(); } catch {}
    this.ws = null;
    this.connected = false;
    this.authenticated = false;
    this.liveReady = false;
    this.lastQuoteAt = 0;
    this.feedStale = false;
    this.ssid = this.initialSsid;
    this.cookieHeader = "";
    this.authRejected = false;
    this.historyRequests.clear();
    this.liveBuckets.clear();
    this.lastTickAt.clear();
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  connect() {
    if (this.closedByUser || !this.enabled || !this.ssid) return;
    try {
      const headers = {Origin:"https://qxbroker.com",Referer:"https://qxbroker.com/en/trade",
        "User-Agent":"NexusBinary-Quotex-Feed/1.0"};
      if (this.cookieHeader) headers.Cookie = this.cookieHeader;
      this.ws = new WebSocket(this.url, {headers});
    } catch (err) {
      return this.scheduleReconnect(err);
    }
    this.ws.on("open", () => {
      this.connected = true;
      this.feedStale = false;
      this.backoffMs = 2000;
      this.emit("status", {state:"CONNECTED"});
    });
    this.ws.on("message", data => this.onMessage(String(data)));
    this.ws.on("close", () => {
      this.connected = false; this.authenticated = false;
      this.liveReady = false;
      this.historyRequests.clear();
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
      if (!this.authRejected && !this.feedStale) this.emit("status", {state:"OFFLINE"});
      this.scheduleReconnect();
    });
    this.ws.on("error", err => this.emit("error", err));
  }

  scheduleReconnect(err) {
    if (err) this.emit("error", err);
    if (this.closedByUser || this.reconnectTimer) return;
    const wait = Math.max(this.backoffMs,this.authRejected ? 30000 : 0);
    this.backoffMs = Math.min(30000, Math.round(this.backoffMs * 1.7));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.ssid) this.connect();
      else if (this.identifier && this.password) void this.obtainSession();
    }, wait);
  }

  sendRaw(value) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(value);
  }

  sendEvent(name, payload = {}) {
    this.sendRaw("42" + JSON.stringify([name,payload]));
  }

  authorize() {
    this.sendEvent("authorization", {session:this.ssid,isDemo:1,tournamentId:0});
  }

  subscribe() {
    const nowSec = Math.floor(Date.now()/1000);
    for (const asset of this.assets) {
      for (const timeframe of [60,300]) {
        // Current community clients use instruments/update for realtime prices
        // and history/load to warm enough closed candles for analysis.
        this.sendEvent("instruments/update", {asset,period:timeframe});
        this.sendEvent("subscribe_candles", {asset,timeframe});
        const index = ++this.nextHistoryIndex;
        this.historyRequests.set(String(index), {asset:normalizeAsset(asset),timeframe});
        this.sendEvent("history/load", {asset,index,time:nowSec,offset:timeframe*260,period:timeframe});
      }
      this.sendEvent("chart_notification/get", {asset,version:"1.0.0"});
      this.sendEvent("depth/follow", asset);
    }
  }

  startHeartbeat() {
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => this.heartbeatTick(), 5000);
  }

  heartbeatTick() {
    if (!this.authenticated) return;
    if (Date.now() - this.lastQuoteAt > 120000) {
      this.feedStale = true;
      this.emit("status", {state:"FEED_STALE"});
      this.ws?.close();
      return;
    }
    this.sendEvent("tick");
  }

  markLiveQuote(at) {
    if (!this.authenticated || Math.abs(at - Date.now()) > 180000) return;
    this.lastQuoteAt = Date.now();
    if (!this.liveReady) {
      this.liveReady = true;
      this.emit("status", {state:"READY"});
    }
  }

  ingestTick(asset, timestamp, price) {
    const normalized = normalizeAsset(asset);
    const at = epochMs(timestamp);
    const px = Number(price);
    if (!this.allowedAssets.has(normalized) || !at || !Number.isFinite(px)) return;
    if ([60,300].every(timeframe => at < (this.lastTickAt.get(normalized+"|"+timeframe) || 0))) return;
    this.markLiveQuote(at);
    for (const timeframe of [60,300]) {
      const duration = timeframe*1000;
      const from = Math.floor(at/duration)*duration;
      const key = normalized+"|"+timeframe;
      if (at < (this.lastTickAt.get(key) || 0)) continue;
      this.lastTickAt.set(key, at);
      const previous = this.liveBuckets.get(key);
      if (previous && previous.from < from) {
        const closed = {...previous,to:previous.from+duration,confirmed:true};
        this.emit("candle", closed);
      }
      if (previous && previous.from > from) continue;
      let row = previous && previous.from === from ? {...previous} : {
        asset:normalized,from,to:from+duration,open:px,high:px,low:px,close:px,
        volume:0,confirmed:false,source:"QUOTEX",timeframe:timeframe===300?"M5":"M1"
      };
      row.high=Math.max(Number(row.high),px);
      row.low=Math.min(Number(row.low),px);
      row.close=px;
      this.liveBuckets.set(key,row);
      this.emit("candle", {...row});
    }
  }

  onMessage(raw) {
    if (raw === "2") return this.sendRaw("3");
    if (raw.startsWith("0")) {
      this.sendRaw("40");
      return;
    }
    if (raw === "40" || raw.startsWith("40{")) return this.authorize();
    let frame;
    const eventFrame = raw.startsWith("42");
    if (!eventFrame && !raw.startsWith("[") && !raw.startsWith("{")) return;
    try { frame = JSON.parse(eventFrame ? raw.slice(2) : raw); } catch { return; }
    const ingestPrice = tick => {
      if (Array.isArray(tick)) {
        if (typeof tick[0] === "string" && tick.length >= 3) this.ingestTick(tick[0],tick[1],tick[2]);
        else for (const child of tick) ingestPrice(child);
      } else if (tick && typeof tick === "object") {
        this.ingestTick(tick.asset, tick.timestamp ?? tick.time, tick.price ?? tick.value);
      }
    };
    const ingestHistory = data => {
      const asset = normalizeAsset(data?.asset);
      if (!this.allowedAssets.has(asset)) return;
      const request = this.historyRequests.get(String(data?.index));
      if (request && request.asset !== asset) return;
      const explicitPeriod = Number(data?.timeframe ?? data?.period ?? data?.size);
      const timeframe = [60,300].includes(explicitPeriod) ? explicitPeriod : request?.timeframe;
      // A response without a period or request index cannot be assigned safely to M1/M5.
      if (![60,300].includes(timeframe)) return;
      const rows = Array.isArray(data?.candles) ? data.candles : Array.isArray(data?.data) ? data.data : [];
      const candles = rows.map(row => normalizeCandle(asset,row,timeframe)).filter(Boolean);
      if (candles.length) this.emit("history", {asset,timeframe,candles});
    };
    if (!eventFrame) {
      if (Array.isArray(frame)) ingestPrice(frame);
      else if (frame && typeof frame === "object") ingestHistory(frame);
      return;
    }
    const [event,payload] = Array.isArray(frame) ? frame : [];
    if (Array.isArray(event)) return ingestPrice(frame);
    if (event === "realtime_price") {
      ingestPrice(payload);
      return;
    }
    if (event === "authorization/reject") {
      this.authenticated = false;
      this.authRejected = true;
      this.emit("status", {state:"AUTH_FAILED"});
      if (this.identifier && this.password) { this.ssid = ""; this.cookieHeader = ""; }
      return this.ws?.close();
    }
    if (event === "s_authorization") {
      if (payload?.isSuccessful === false || payload?.success === false) {
        this.authenticated = false;
        this.authRejected = true;
        this.emit("status", {state:"AUTH_FAILED"});
        if (this.identifier && this.password) { this.ssid = ""; this.cookieHeader = ""; }
        return this.ws?.close();
      }
      this.authenticated = true;
      this.authRejected = false;
      this.liveReady = false;
      this.feedStale = false;
      this.lastQuoteAt = Date.now();
      this.emit("status", {state:"WAITING_DATA"});
      this.startHeartbeat();
      this.sendEvent("instruments/get");
      return this.subscribe();
    }
    if (event === "authorization") {
      if (payload?.isSuccessful === false) {
        this.authenticated = false;
        this.authRejected = true;
        this.emit("status", {state:"AUTH_FAILED"});
        if (this.identifier && this.password) { this.ssid = ""; this.cookieHeader = ""; }
        return this.ws?.close();
      }
      this.authenticated = true;
      this.authRejected = false;
      this.liveReady = false;
      this.feedStale = false;
      this.lastQuoteAt = Date.now();
      this.emit("status", {state:"WAITING_DATA"});
      this.startHeartbeat();
      this.sendEvent("instruments/get");
      return this.subscribe();
    }
    if (event === "candle" || event === "candle-generated") {
      if (!this.allowedAssets.has(normalizeAsset(payload?.asset))) return;
      const tf = Number(payload?.timeframe || payload?.period || payload?.size) === 300 ? 300 : 60;
      const candle = normalizeCandle(payload?.asset, payload, tf);
      if (candle) {
        this.markLiveQuote(candle.to);
        this.emit("candle", candle);
      }
      return;
    }
    if (event === "history/load" || event === "candles") ingestHistory(payload);
  }
}

module.exports = { QuotexFeed, normalizeAsset, normalizeCandle, tokenFromEnv, epochMs };
