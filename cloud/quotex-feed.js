"use strict";
const EventEmitter = require("events");

const URL_DEFAULT = "wss://ws2.qxbroker.com/socket.io/?EIO=3&transport=websocket";
const PERIODS = { M1: 60, M5: 300 };
const MAX_ROWS = 240, MAX_HISTORY = 500, MAX_ASSETS = 80;
const symbolOf = value => String(value || "").trim().replace("/", "").replace(/-OTC$/i, "_otc");
const marketOf = symbol => /(?:_otc|-otc)$/i.test(String(symbol || "")) ? "OTC" : "REGULAR";
const bucketOf = (ts, seconds) => Math.floor(Number(ts) / seconds) * seconds;

function responseCookies(response) {
  const headers = response?.headers;
  if (!headers) return [];
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const value = headers.get?.("set-cookie");
  return value ? [value] : [];
}
function mergeCookies(current, setCookies) {
  const jar = new Map();
  for (const part of String(current || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  for (const line of setCookies || []) {
    const pair = String(line).split(";")[0], i = pair.indexOf("=");
    if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  return [...jar].map(([k, v]) => k + "=" + v).join("; ");
}
function extractFormToken(html) {
  const text = String(html || "");
  return text.match(/<input[^>]*name=["']_token["'][^>]*value=["']([^"']+)["']/i)?.[1]
    || text.match(/<input[^>]*value=["']([^"']+)["'][^>]*name=["']_token["']/i)?.[1] || "";
}
function safeAccessDiagnostics(response, html) {
  const headers = response?.headers;
  const get = name => {
    const value = headers?.get?.(name);
    return value ? String(value).slice(0, 120) : null;
  };
  const title = String(html || "").match(/<title[^>]*>(.*?)<\/title>/i)?.[1]
    ?.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || null;
  const sample = String(html || "").slice(0, 12000).toLowerCase();
  return {
    httpStatus: Number(response?.status) || 0,
    contentType: get("content-type"),
    server: get("server"),
    cfRay: get("cf-ray"),
    cfMitigated: get("cf-mitigated"),
    pageTitle: title,
    challengeDetected: /cloudflare|turnstile|verify you are human|checking your browser|access denied|attention required/.test(sample)
  };
}
function accessBlockedError(diagnostics) {
  const error = new Error("A Quotex bloqueou a solicitação de autenticação (HTTP 403). A conexão foi pausada para não insistir contra a proteção anti-bot.");
  error.code = "QUOTEX_ACCESS_BLOCKED";
  error.diagnostics = diagnostics;
  return error;
}

function extractSessionToken(html) {
  const text = String(html || "");
  const settings = text.match(/window\.settings\s*=\s*(\{[\s\S]*?\})\s*;/i)?.[1];
  if (settings) {
    try { const parsed = JSON.parse(settings); if (parsed?.token) return String(parsed.token); } catch (_) {}
  }
  return text.match(/["']token["']\s*:\s*["']([^"']{8,})["']/i)?.[1] || "";
}

function ema(values, period) {
  if (!values.length) return 0;
  const alpha = 2 / (period + 1);
  let out = Number(values[0]);
  for (let i = 1; i < values.length; i++) out = Number(values[i]) * alpha + out * (1 - alpha);
  return out;
}
function evaluateCandles(rows) {
  const data = rows.filter(c => c.closed === true);
  if (data.length < 30) return null;
  const closes = data.map(c => Number(c.close));
  const fast = ema(closes.slice(-20), 5), slow = ema(closes.slice(-30), 13);
  const impulse = closes[closes.length - 1] - closes[closes.length - 4];
  const range = data.slice(-20).reduce((s, c) => s + Math.max(0, c.high - c.low), 0) / 20;
  if (!(range > 0)) return null;
  const direction = fast > slow && impulse > 0 ? "CALL" : fast < slow && impulse < 0 ? "PUT" : "";
  if (!direction) return null;
  const strength = Math.abs(fast - slow) / range + Math.abs(impulse) / range;
  const score = Math.min(99, Math.round(65 + strength * 9));
  const edge = Math.min(45, Math.round(strength * 8));
  return score >= 85 && edge >= 20 ? { direction, score, edge } : null;
}

class QuotexFeed extends EventEmitter {
  constructor(options = {}) {
    super();
    this.url = options.url || process.env.QUOTEX_WS_URL || URL_DEFAULT;
    this.origin = options.origin || process.env.QUOTEX_WS_ORIGIN || "https://qxbroker.com";
    this.ssid = options.ssid || process.env.QUOTEX_SSID || "";
    this.email = options.email || process.env.QUOTEX_EMAIL || "";
    this.password = options.password || process.env.QUOTEX_PASSWORD || "";
    this.otp = options.otp || process.env.QUOTEX_OTP || "";
    this.fetch = options.fetch || globalThis.fetch;
    this.cookies = options.cookies || "";
    this.userAgent = options.userAgent || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    this.isDemo = options.isDemo ?? String(process.env.QUOTEX_IS_DEMO || "1") !== "0";
    this.WebSocket = options.WebSocket || null;
    this.socket = null; this.connected = false; this.authenticated = false; this.tickTimer = null;
    this.authBlocked = false; this.authDiagnostics = null;
    this.stopped = true; this.reconnectTimer = null; this.reconnectAttempt = 0;
    this.pendingBinaryEvent = ""; this.instruments = new Map(); this.lastMessageAt = 0; this.lastError = "";
    this.candles = { M1: new Map(), M5: new Map() }; this.profiles = new Map();
    for (const tf of Object.keys(PERIODS)) for (const market of ["OTC"]) {
      this.profiles.set(tf + ":" + market, { timeframe: tf, market, operation: null, internalOperation: null, validationRequired: false, radar: null, history: [], lastSignalAt: 0 });
    }
  }

  start() {
    this.stopped = false;
    if (!this.authBlocked) this._connect();
    return this;
  }
  async _loginWithCredentials() {
    if (!this.email || !this.password) throw new Error("Configure QUOTEX_EMAIL e QUOTEX_PASSWORD no Railway.");
    if (typeof this.fetch !== "function") throw new Error("Fetch HTTP indisponível para autenticação Quotex.");
    const base = this.origin.replace(/\/$/, "");
    const lang = String(process.env.QUOTEX_LANG || "pt").replace(/[^a-z-]/gi, "");
    const signIn = base + "/" + lang + "/sign-in";
    const headers = { "User-Agent": this.userAgent, "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8", "Referer": signIn + "/" };
    const request = async (url, options = {}) => {
      let target = url, method = options.method || "GET", body = options.body;
      for (let hop = 0; hop < 6; hop++) {
        const response = await this.fetch(target, {
          ...options, method, body, redirect: "manual",
          headers: { ...headers, ...(options.headers || {}), ...(this.cookies ? { Cookie: this.cookies } : {}) }
        });
        this.cookies = mergeCookies(this.cookies, responseCookies(response));
        const location = response.headers?.get?.("location");
        if (response.status >= 300 && response.status < 400 && location) {
          target = new URL(location, target).toString();
          if ([301, 302, 303].includes(response.status) && method !== "GET") { method = "GET"; body = undefined; }
          continue;
        }
        return response;
      }
      throw new Error("Quotex login excedeu o limite de redirecionamentos HTTP.");
    };
    const tokenPage = await request(signIn + "/modal/", { method: "GET" });
    const tokenHtml = await tokenPage.text();
    if (tokenPage.status === 403) {
      this.authDiagnostics = safeAccessDiagnostics(tokenPage, tokenHtml);
      this.authBlocked = true;
      throw accessBlockedError(this.authDiagnostics);
    }
    const csrf = extractFormToken(tokenHtml);
    if (!tokenPage.ok || !csrf) throw new Error("Quotex não forneceu o token CSRF do formulário de login (HTTP " + tokenPage.status + ").");
    const body = new URLSearchParams({ _token: csrf, email: this.email, password: this.password, remember: "1" });
    if (this.otp) { body.set("keep_code", "1"); body.set("code", this.otp); }
    const login = await request(signIn + "/", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Origin": base },
      body
    });
    let html = await login.text();
    if (/name=["']keep_code["']|input[^>]+name=["']code["']/i.test(html) && !this.otp) {
      throw new Error("QUOTEX_PIN_REQUIRED: a Quotex enviou um código ao e-mail. Configure QUOTEX_OTP com o código atual no Railway.");
    }
    if (!login.ok || /modal-sign__not-avalible|invalid credentials|senha incorreta|e-mail ou senha/i.test(html)) {
      throw new Error("Quotex recusou o login por e-mail/senha (HTTP " + login.status + ").");
    }
    const profileUrl = login.url && /\/trade(?:\/|$)/.test(login.url) ? login.url : base + "/" + lang + "/trade";
    const profile = await request(profileUrl, { method: "GET" });
    html = await profile.text();
    const session = extractSessionToken(html);
    if (!profile.ok || !session) throw new Error("Login Quotex não retornou o token de sessão. Pode ser necessário confirmar PIN ou validar a sessão no navegador.");
    this.ssid = session;
    this.emit("status", this.status());
    return session;
  }
  async _connect() {
    if (this.stopped) return;
    try {
      if (!this.ssid) await this._loginWithCredentials();
    } catch (error) {
      this.lastError = String(error?.message || error).slice(0, 240);
      if (error?.code === "QUOTEX_ACCESS_BLOCKED") { this.authBlocked = true; this.authDiagnostics = error.diagnostics || this.authDiagnostics; }
      this.emit("status", this.status());
      if (!this.authBlocked) this._reconnect(error);
      return;
    }
    if (!this.WebSocket) this.WebSocket = require("ws");
    let socket;
    try {
      const headers = { Origin: this.origin, "User-Agent": this.userAgent, "Referer": this.origin + "/" };
      if (this.cookies) headers.Cookie = this.cookies;
      socket = new this.WebSocket(this.url, { headers, handshakeTimeout: 15000 });
    }
    catch (error) { this._reconnect(error); return; }
    this.socket = socket;
    socket.on("message", (raw, binary) => this._message(raw, binary));
    socket.on("error", error => { this.lastError = String(error?.message || error).slice(0, 240); this.emit("status", this.status()); });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.connected = false; this.authenticated = false; this.emit("status", this.status());
      this._reconnect(new Error("WebSocket Quotex fechado"));
    });
  }
  _send(packet) {
    if (!this.socket || this.socket.readyState !== this.WebSocket.OPEN) return false;
    this.socket.send(packet); return true;
  }
  _message(raw, binary) {
    this.lastMessageAt = Date.now();
    if (binary || Buffer.isBuffer(raw)) {
      const bytes = Buffer.from(raw), body = bytes[0] === 4 ? bytes.subarray(1) : bytes;
      let payload; try { payload = JSON.parse(body.toString("utf8")); } catch (_) { return; }
      const event = this.pendingBinaryEvent; this.pendingBinaryEvent = "";
      this._payload(event, payload); return;
    }
    const packet = String(raw);
    if (packet.startsWith("0")) {
      this._send("40"); return;
    }
    if (packet.startsWith("2")) { this._send("3" + packet.slice(1)); return; }
    if (packet.startsWith("40")) {
      this.connected = true; this.reconnectAttempt = 0;
      if (this.tickTimer) clearInterval(this.tickTimer);
      this.tickTimer = setInterval(() => this._send('42["tick"]'), 20000);
      if (this.tickTimer.unref) this.tickTimer.unref();
      this._send('42["instruments/get"]');
      if (this.ssid) this._send("42" + JSON.stringify(["authorization", { session: this.ssid, isDemo: this.isDemo ? 1 : 0, tournamentId: 0 }]));
      this._send('42["tick"]'); this.emit("status", this.status()); return;
    }
    if (packet.startsWith("451-")) {
      try { const h = JSON.parse(packet.slice(4)); this.pendingBinaryEvent = Array.isArray(h) ? String(h[0] || "") : ""; } catch (_) { this.pendingBinaryEvent = ""; }
      return;
    }
    if (packet.startsWith("42")) {
      let data; try { data = JSON.parse(packet.slice(2)); } catch (_) { return; }
      if (Array.isArray(data) && data.length) this._payload(String(data[0]), data.length > 1 ? data[1] : null);
    }
  }
  _payload(event, payload) {
    if (event === "authorization/reject") { this.authenticated = false; this.ssid = ""; this.lastError = "Sessão Quotex recusada ou expirada; tentando novo login"; this.emit("status", this.status()); this._reconnect(new Error(this.lastError)); return; }
    if (event === "s_authorization") { this.authenticated = true; this.emit("status", this.status()); return; }
    if (event === "instruments/list" && Array.isArray(payload)) {
      for (const row of payload) if (Array.isArray(row) && typeof row[1] === "string") {
        const symbol = symbolOf(row[1]);
        this.instruments.set(symbol, { id: Number(row[0]) || null, symbol, name: String(row[2] || symbol), market: marketOf(symbol) });
      }
      this._subscribe(); this.emit("instruments", { count: this.instruments.size }); return;
    }
    if ((event === "history/list/v2" || event === "chart_notification/get") && payload && typeof payload === "object") {
      const symbol = symbolOf(payload.asset);
      const list = Array.isArray(payload.candles) ? payload.candles : Array.isArray(payload.history) ? payload.history : [];
      const seconds = Number(payload.period) === 300 ? 300 : 60;
      const tf = seconds === 300 ? "M5" : "M1";
      for (const row of list) if (Array.isArray(row) && row.length >= 5) {
        const time = Number(row[0]);
        const candle = { time, open: Number(row[1]), close: Number(row[2]), high: Number(row[3]), low: Number(row[4]),
          closed: time < bucketOf(Date.now() / 1000, seconds) };
        if (Object.values(candle).slice(0, 5).every(Number.isFinite)) this._upsert(symbol, tf, candle);
      }
      return;
    }
    if (Array.isArray(payload) && Array.isArray(payload[0])) for (const row of payload) {
      if (Array.isArray(row) && row.length >= 3 && typeof row[0] === "string") this._tick(symbolOf(row[0]), Number(row[1]), Number(row[2]));
    }
  }
  _subscribe() {
    const all = [...this.instruments.values()];
    const items = all.filter(item => item.market === "OTC").slice(0, MAX_ASSETS);
    for (const item of items) {
      this._send("42" + JSON.stringify(["instruments/follow", item.symbol]));
      this._send("42" + JSON.stringify(["instruments/update", { asset: item.symbol, period: 60 }]));
      for (const period of [60, 300]) {
        this._send("42" + JSON.stringify(["history/load", { asset: item.symbol, index: 0, offset: 0, period, time: Math.floor(Date.now() / 1000) }]));
      }
      this._send("42" + JSON.stringify(["chart_notification/get", { asset: item.symbol, version: "1.0.0" }]));
    }
    this._send('42["tick"]');
    this.emit("status", this.status());
  }
  _upsert(symbol, tf, candle) {
    const rows = this.candles[tf].get(symbol) || [];
    const i = rows.findIndex(x => x.time === candle.time);
    if (i >= 0) rows[i] = candle; else rows.push(candle);
    rows.sort((a, b) => a.time - b.time);
    while (rows.length > MAX_ROWS) rows.shift();
    this.candles[tf].set(symbol, rows);
  }
  _tick(symbol, timestamp, price) {
    if (!symbol || !Number.isFinite(timestamp) || !Number.isFinite(price) || price <= 0) return;
    for (const [tf, seconds] of Object.entries(PERIODS)) {
      const time = bucketOf(timestamp, seconds), rows = this.candles[tf].get(symbol) || [];
      let current = rows[rows.length - 1];
      const profile = this.profiles.get(tf + ":" + marketOf(symbol));
      const pending = profile?.operation?.asset === symbol ? profile.operation :
        profile?.internalOperation?.asset === symbol ? profile.internalOperation : null;
      if (pending && Number(pending.entryCandleAt) === time) {
        pending.entryPrice = price;
        if (pending.direct) pending.direct.entryPrice = price;
      }
      if (!current || current.time !== time) {
        if (current) { current.closed = true; this._evaluate(tf, marketOf(symbol), symbol, rows, time, price); }
        current = { time, open: price, close: price, high: price, low: price, closed: false };
        rows.push(current);
      } else {
        current.close = price; current.high = Math.max(current.high, price); current.low = Math.min(current.low, price);
      }
      while (rows.length > MAX_ROWS) rows.shift();
      this.candles[tf].set(symbol, rows);
    }
  }
  _evaluate(tf, market, symbol, rows, nextBucket, nextPrice) {
    const profile = this.profiles.get(tf + ":" + market);
    if (!profile) return;
    const op = profile.operation || profile.internalOperation;
    if (op) {
      if (op.asset !== symbol) return;
      const resultCandle = rows.find(c => c.time === op.entryCandleAt);
      if (!resultCandle || !resultCandle.closed) return;
      const win = op.direction === "CALL" ? resultCandle.close > op.entryPrice : resultCandle.close < op.entryPrice;
      op.result = resultCandle.close === op.entryPrice ? "DRAW" : win ? "WIN" : "LOSS";
      op.resultAt = (resultCandle.time + PERIODS[tf]) * 1000;
      if (op.internalValidation === true) {
        profile.internalOperation = null;
        if (op.result === "WIN") {
          profile.validationRequired = false;
          profile.radar = { event: "scan", source: "QUOTEX", timeframe: tf, marketMode: market,
            signalAccepted: false, signalRejectedReason: "post_loss_validation_passed", generatedAt: Date.now() };
        }
      } else {
        profile.history.unshift({ ...op });
        if (profile.history.length > MAX_HISTORY) profile.history.length = MAX_HISTORY;
        profile.operation = null;
        profile.validationRequired = op.result === "LOSS";
        profile.radar = { event: "scan", source: "QUOTEX", timeframe: tf, marketMode: market,
          signalAccepted: false, signalRejectedReason: profile.validationRequired ? "post_loss_validation" : "operation_settled",
          generatedAt: Date.now(), opportunities: [], best: null };
        this.emit("result", { ...profile.history[0] });
      }
      return;
    }
    const last = rows[rows.length - 1];
    if (!last?.closed || last.time <= profile.lastSignalAt) return;
    const analysis = evaluateCandles(rows);
    if (!analysis) { profile.radar = { event: "scan", source: "QUOTEX", timeframe: tf, marketMode: market, signalAccepted: false, signalRejectedReason: "insufficient_edge", generatedAt: Date.now() }; return; }
    const candidates = [...this.candles[tf].entries()].filter(([asset]) => marketOf(asset) === market)
      .map(([asset, candles]) => ({ asset, analysis: evaluateCandles(candles) }))
      .filter(x => x.analysis).sort((a, b) => b.analysis.score - a.analysis.score);
    if (!candidates.length || candidates[0].asset !== symbol) return;
    const entryCandleAt = Number(nextBucket) + PERIODS[tf];
    const entryAt = entryCandleAt * 1000;
    const direct = { id: "QX-D-" + tf + "-" + market + "-" + symbol + "-" + entryAt, source: "QUOTEX",
      asset: symbol, direction: analysis.direction, timeframe: tf, market, isOtc: market === "OTC",
      stage: "DIRECT", entryAt, expiryAt: entryAt + PERIODS[tf] * 1000, entryPrice: Number(nextPrice),
      confidence: analysis.score, edge: analysis.edge, result: "PENDING", generatedAt: Date.now() };
    if (profile.validationRequired) {
      profile.internalOperation = { id: "QX-INTERNAL-" + tf + "-" + market + "-" + symbol + "-" + entryAt,
        asset: symbol, direction: analysis.direction, timeframe: tf, market, entryCandleAt,
        entryAt, expiryAt: entryAt + PERIODS[tf] * 1000, entryPrice: Number(nextPrice), internalValidation: true };
      profile.lastSignalAt = last.time;
      return;
    }
    const operation = { id: "QX-" + tf + "-" + market + "-" + symbol + "-" + entryAt, source: "QUOTEX",
      asset: symbol, direction: analysis.direction, timeframe: tf, market, marketMode: market, isOtc: market === "OTC",
      status: "DIRECT", score: analysis.score, confidence: analysis.score, edge: analysis.edge,
      entryAt, entryCandleAt, expiryAt: entryAt + PERIODS[tf] * 1000, entryPrice: Number(nextPrice),
      direct, g1: null, result: "PENDING", generatedAt: Date.now() };
    profile.operation = operation; profile.lastSignalAt = last.time;
    profile.radar = { event: "scan", source: "QUOTEX", timeframe: tf, marketMode: market, generatedAt: Date.now(),
      monitored: this.instruments.size, candidateCount: candidates.length,
      opportunities: candidates.slice(0, 12).map(x => ({ asset: x.asset, direction: x.analysis.direction, confidence: x.analysis.score, edge: x.analysis.edge, isOtc: market === "OTC", market })),
      best: { asset: symbol, direction: analysis.direction, confidence: analysis.score, edge: analysis.edge, isOtc: market === "OTC", market },
      signalAccepted: true, signalRejectedReason: null, entryAt: operation.entryAt };
    this.emit("signal", { ...operation });
  }
  snapshot(tf = "M1", market = "REGULAR") {
    const timeframe = String(tf).toUpperCase() === "M5" ? "M5" : "M1";
    const mode = "OTC";
    const p = this.profiles.get(timeframe + ":" + mode), op = p?.operation || null;
    const chart = { asset: op?.asset || null, candles: op ? (this.candles[timeframe].get(op.asset) || []).slice(-60) : [] };
    return { nexus: "online", source: "QUOTEX", connected: this.connected, authenticated: this.authenticated, time: Date.now(),
      config: { source: "QUOTEX", timeframe, marketMode: mode, recovery: "NONE" },
      operation: op, operations: { M1: timeframe === "M1" ? op : null, M5: timeframe === "M5" ? op : null },
      radar: p?.radar || null, radars: { M1: timeframe === "M1" ? p?.radar || null : null, M5: timeframe === "M5" ? p?.radar || null : null },
      chart, charts: { M1: timeframe === "M1" ? chart : null, M5: timeframe === "M5" ? chart : null },
      history: p?.history || [], historyDays: [...new Set((p?.history || []).map(x => new Date(Number(x.resultAt || x.generatedAt)).toISOString().slice(0, 10)))],
      marketDiagnostics: { instruments: this.instruments.size, connected: this.connected, authenticated: this.authenticated, authRequired: !this.ssid && !(this.email && this.password), authMode: this.ssid ? "session" : (this.email && this.password ? "email_password" : "missing"), authBlocked: this.authBlocked, authDiagnostics: this.authDiagnostics, error: this.lastError } };
  }
  status() { return { connected: this.connected, authenticated: this.authenticated, instruments: this.instruments.size, lastMessageAt: this.lastMessageAt, authMode: this.ssid ? "session" : (this.email && this.password ? "email_password" : "missing"), authRequired: !this.ssid && !(this.email && this.password), authBlocked: this.authBlocked, authDiagnostics: this.authDiagnostics, error: this.lastError }; }
  _reconnect(error) {
    if (this.stopped || this.reconnectTimer) return;
    this.connected = false; this.authenticated = false; this.lastError = String(error?.message || error || "connection_lost").slice(0, 240);
    const delays = [2000, 4000, 8000, 15000, 30000], delay = delays[Math.min(this.reconnectAttempt++, delays.length - 1)];
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this._connect(); }, delay);
  }
  stop() {
    this.stopped = true; if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null; this.reconnectTimer = null; const socket = this.socket; this.socket = null;
    this.connected = false; this.authenticated = false; if (socket) try { socket.close(); } catch (_) {}
  }
}
module.exports = { QuotexFeed, evaluateCandles, marketOf, PERIODS };
