import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { Api } from "telegram/tl/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 8080);
const adminKey = process.env.NEXUS_CONNECT_ADMIN_KEY || "";
const apiId = Number(process.env.TELEGRAM_API_ID || 0);
const apiHash = process.env.TELEGRAM_API_HASH || "";
const pending = new Map();
const connected = new Map();
const attempts = new Map();

const send = (res, status, body, type = "application/json; charset=utf-8") => {
  res.writeHead(status, {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer"
  });
  res.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
};
const readBody = req => new Promise((resolve, reject) => {
  let data = "";
  req.on("data", chunk => {
    data += chunk;
    if (data.length > 32_000) reject(new Error("Payload too large"));
  });
  req.on("end", () => resolve(data));
  req.on("error", reject);
});
const safeError = error => {
  const message = String(error?.errorMessage || error?.message || "Telegram request failed");
  if (/PHONE_NUMBER_INVALID/.test(message)) return "Número de telefone inválido.";
  if (/PHONE_CODE_INVALID/.test(message)) return "Código incorreto. Confira e tente novamente.";
  if (/PHONE_CODE_EXPIRED/.test(message)) return "O código expirou. Solicite outro código.";
  if (/PHONE_NUMBER_FLOOD|FLOOD_WAIT/.test(message)) return "O Telegram limitou temporariamente novas tentativas. Aguarde antes de tentar novamente.";
  if (/PASSWORD_HASH_INVALID/.test(message)) return "Senha de verificação em duas etapas incorreta.";
  if (/SESSION_PASSWORD_NEEDED/.test(message)) return "É necessária a senha de verificação em duas etapas.";
  return "Não foi possível concluir a autenticação. Verifique os dados e tente novamente.";
};
const authorized = req => Boolean(adminKey) && req.headers.authorization === `Bearer ${adminKey}`;
const validId = value => /^[a-zA-Z0-9_-]{1,80}$/.test(value);
const rateLimit = (key, max = 5, windowMs = 10 * 60_000) => {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || now - entry.started > windowMs) {
    attempts.set(key, { started: now, count: 1 });
    return true;
  }
  if (entry.count >= max) return false;
  entry.count++;
  return true;
};
const closeClient = async client => {
  try { await client.disconnect(); } catch {}
};
const app = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") {
    return send(res, 200, { ok: true, service: "Nexus Connect", version: "1.1.0" });
  }
  if (req.method === "GET" && url.pathname === "/api/status") {
    return send(res, 200, {
      service: "Nexus Connect",
      telegramConfigured: Boolean(apiId && apiHash),
      adminConfigured: Boolean(adminKey),
      sessionPersistence: "memory-only",
      reconnectAfterRestart: true
    });
  }
  if (req.method === "GET" && url.pathname === "/") {
    try {
      return send(res, 200, await readFile(path.join(here, "public/index.html"), "utf8"), "text/html; charset=utf-8");
    } catch {
      return send(res, 500, { error: "Dashboard unavailable" });
    }
  }
  if (url.pathname.startsWith("/api/")) {
    const origin = req.headers.origin;
    if (origin) {
      try {
        if (new URL(origin).host !== req.headers.host) return send(res, 403, { error: "Origin not allowed" });
      } catch { return send(res, 403, { error: "Origin not allowed" }); }
    }
    if (!authorized(req)) return send(res, 401, { error: "Acesso administrativo necessário." });
    if (!apiId || !apiHash) return send(res, 503, { error: "Credenciais Telegram não configuradas na Railway." });

    const match = url.pathname.match(/^\/api\/integrations\/([^/]+)\/telegram\/(send-code|verify-code|verify-password|disconnect|send-invites)$/);
    if (match) {
      const [, id, action] = match;
      if (!validId(id)) return send(res, 400, { error: "Identificador de integração inválido." });
      if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
      let body;
      try { body = JSON.parse(await readBody(req) || "{}"); }
      catch { return send(res, 400, { error: "Dados inválidos." }); }

      if (action === "send-code") {
        const phone = String(body.phone || "").trim();
        if (!/^\+[1-9]\d{7,14}$/.test(phone)) return send(res, 400, { error: "Informe o telefone no formato internacional, por exemplo +5511999999999." });
        if (!rateLimit(`send:${id}`, 3, 15 * 60_000)) return send(res, 429, { error: "Muitas solicitações. Aguarde 15 minutos." });
        const old = pending.get(id);
        if (old) await closeClient(old.client);
        try {
          const client = new TelegramClient(new StringSession(""), apiId, apiHash, { connectionRetries: 3, requestRetries: 2 });
          await client.connect();
          const result = await client.sendCode({ apiId, apiHash }, phone);
          pending.set(id, { client, phone, phoneCodeHash: result.phoneCodeHash, createdAt: Date.now() });
          return send(res, 200, { ok: true, message: result.isCodeViaApp ? "Código enviado pelo Telegram." : "Código enviado pelo método indicado pelo Telegram." });
        } catch (error) {
          return send(res, 400, { error: safeError(error) });
        }
      }

      if (action === "verify-code") {
        const state = pending.get(id);
        const code = String(body.code || "").trim();
        if (!state || Date.now() - state.createdAt > 10 * 60_000) return send(res, 410, { error: "A solicitação expirou. Peça um novo código." });
        if (!/^\d{4,8}$/.test(code)) return send(res, 400, { error: "Informe o código recebido." });
        if (!rateLimit(`code:${id}`, 5, 10 * 60_000)) return send(res, 429, { error: "Muitas tentativas de código. Aguarde antes de tentar novamente." });
        try {
          await state.client.invoke(new Api.auth.SignIn({
            phoneNumber: state.phone,
            phoneCodeHash: state.phoneCodeHash,
            phoneCode: code
          }));
          const me = await state.client.getMe();
          connected.set(id, { client: state.client, phone: state.phone, name: me?.firstName || "Conta Telegram", connectedAt: Date.now() });
          pending.delete(id);
          return send(res, 200, { ok: true, status: "connected", phone: state.phone, displayName: me?.firstName || "Conta Telegram" });
        } catch (error) {
          if (/SESSION_PASSWORD_NEEDED/.test(String(error?.errorMessage || error?.message))) {
            return send(res, 200, { ok: true, status: "password_required", message: "Digite a senha de verificação em duas etapas do Telegram." });
          }
          return send(res, 400, { error: safeError(error) });
        }
      }

      if (action === "verify-password") {
        const state = pending.get(id);
        const password = String(body.password || "");
        if (!state || Date.now() - state.createdAt > 10 * 60_000) return send(res, 410, { error: "A solicitação expirou. Peça um novo código." });
        if (!password || password.length > 256) return send(res, 400, { error: "Informe a senha de verificação em duas etapas." });
        if (!rateLimit(`password:${id}`, 5, 10 * 60_000)) return send(res, 429, { error: "Muitas tentativas. Aguarde antes de tentar novamente." });
        try {
          await state.client.signInWithPassword({ apiId, apiHash }, { password: async () => password });
          const me = await state.client.getMe();
          connected.set(id, { client: state.client, phone: state.phone, name: me?.firstName || "Conta Telegram", connectedAt: Date.now() });
          pending.delete(id);
          return send(res, 200, { ok: true, status: "connected", phone: state.phone, displayName: me?.firstName || "Conta Telegram" });
        } catch (error) {
          return send(res, 400, { error: safeError(error) });
        }
      }

      if (action === "send-invites") {
        const account = connected.get(id);
        if (!account) return send(res, 409, { error: "Conecte a conta Telegram antes de iniciar os envios." });
        if (body.consentConfirmed !== true) return send(res, 400, { error: "Confirme que todos os destinatários autorizaram receber o convite." });
        const recipients = Array.isArray(body.recipients) ? [...new Set(body.recipients.map(v => String(v || "").trim().toLowerCase()))] : [];
        if (!recipients.length || recipients.length > 10) return send(res, 400, { error: "Selecione de 1 a 10 destinatários por operação." });
        if (recipients.some(v => !/^@[a-zA-Z0-9_]{5,32}$/.test(v))) return send(res, 400, { error: "Use @username válido para cada destinatário." });
        const message = String(body.message || "").trim();
        if (!message || message.length > 1000 || !/https?:\/\/(t\.me|telegram\.me)\//i.test(message)) return send(res, 400, { error: "A mensagem deve ter até 1.000 caracteres e incluir o link t.me do grupo." });
        if (!rateLimit(`campaign:${id}`, 1, 15 * 60_000)) return send(res, 429, { error: "Aguarde 15 minutos antes de iniciar outra operação nesta conta." });
        const results = [];
        for (const username of recipients) {
          if (!rateLimit(`daily:${id}`, 30, 24 * 60 * 60_000)) {
            results.push({ username, status: "failed", reason: "Limite diário de 30 destinatários atingido para esta conta." });
            continue;
          }
          try {
            const entity = await account.client.getEntity(username);
            await account.client.sendMessage(entity, { message });
            results.push({ username, status: "sent" });
          } catch {
            results.push({ username, status: "failed", reason: "O Telegram não permitiu concluir o envio para este usuário." });
          }
          await new Promise(resolve => setTimeout(resolve, 5000));
        }
        return send(res, 200, {
          ok: true,
          total: results.length,
          sent: results.filter(v => v.status === "sent").length,
          failed: results.filter(v => v.status === "failed").length,
          results
        });
      }

      if (action === "disconnect") {
        const active = connected.get(id);
        const waiting = pending.get(id);
        if (active) await closeClient(active.client);
        if (waiting) await closeClient(waiting.client);
        connected.delete(id);
        pending.delete(id);
        return send(res, 200, { ok: true, status: "disconnected" });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/integrations/status") {
      return send(res, 200, {
        integrations: [...connected.entries()].map(([id, account]) => ({
          id, connected: true, phone: account.phone, displayName: account.name
        }))
      });
    }
    return send(res, 404, { error: "Not found" });
  }
  return send(res, 404, { error: "Not found" });
});
app.listen(port, "0.0.0.0", () => console.log("Nexus Connect listening on " + port));
