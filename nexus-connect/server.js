import http from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { Api } from "telegram/tl/index.js";
import { NewMessage } from "telegram/events/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 8080);
const adminKey = process.env.NEXUS_CONNECT_ADMIN_KEY || "";
const apiId = Number(process.env.TELEGRAM_API_ID || 0);
const apiHash = process.env.TELEGRAM_API_HASH || "";
const dataDir = process.env.DATA_DIR || here;
const addedStoreFile = path.join(dataDir, "nexus-added-users.json");

const pending = new Map();
const connected = new Map();
const optIns = new Map();
const attempts = new Map();
const transferJobs = new Map();
const addedHistory = new Map();

const loadAddedHistory = async () => {
  try {
    const raw = await readFile(addedStoreFile, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      for (const [key, ids] of Object.entries(parsed)) {
        if (Array.isArray(ids)) {
          addedHistory.set(key, new Set(ids.map(String)));
        }
      }
    }
  } catch {}
};

const persistAddedHistory = async () => {
  try {
    await mkdir(dataDir, { recursive: true });
    const obj = {};
    for (const [key, set] of addedHistory.entries()) {
      obj[key] = [...set];
    }
    await writeFile(addedStoreFile, JSON.stringify(obj, null, 2), "utf8");
  } catch {}
};

const getAddedSet = (integrationId, destinationChat) => {
  const key = `${integrationId}::${destinationChat}`;
  if (!addedHistory.has(key)) {
    addedHistory.set(key, new Set());
  }
  return addedHistory.get(key);
};

const markUserAsAdded = async (integrationId, destinationChat, userId) => {
  const set = getAddedSet(integrationId, destinationChat);
  set.add(String(userId));
  await persistAddedHistory();
};

await loadAddedHistory();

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
const attachOptInListener = (integrationId, client) => {
  const entries = new Map();
  optIns.set(integrationId, entries);
  client.addEventHandler(async event => {
    try {
      const message = event.message;
      if (!message?.isPrivate) return;
      const text = String(message.message || "").trim();
      const sender = await message.getSender();
      if (!sender || sender.bot || !sender.id) return;
      const userId = String(sender.id);
      if (/^CANCELAR CONVITE$/i.test(text)) {
        entries.delete(userId);
        await client.sendMessage(sender, { message: "Seu interesse foi removido. Você não receberá convites pelo Nexus Connect." });
        return;
      }
      if (!/^QUERO CONVITE$/i.test(text)) return;
      entries.set(userId, { id: userId, username: sender.username || "", name: [sender.firstName, sender.lastName].filter(Boolean).join(" ") || "Usuário Telegram", entity: sender, optedAt: Date.now() });
      await client.sendMessage(sender, { message: "Interesse registrado. Você autorizou receber o convite do grupo. Para cancelar, envie CANCELAR CONVITE." });
    } catch {}
  }, new NewMessage({ incoming: true }));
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

    const transferStatusMatch = url.pathname.match(/^\/api\/integrations\/([^/]+)\/telegram\/transfer-status\/([a-zA-Z0-9_-]+)$/);
    if (req.method === "GET" && transferStatusMatch) {
      const [, integrationId, jobId] = transferStatusMatch;
      if (!validId(integrationId)) return send(res, 400, { error: "Identificador de integração inválido." });
      const job = transferJobs.get(jobId);
      if (!job || job.integrationId !== integrationId) return send(res, 404, { error: "Operação não encontrada." });
      return send(res, 200, { job });
    }
    const optInMatch = url.pathname.match(/^\/api\/integrations\/([^/]+)\/telegram\/opt-ins$/);
    if (req.method === "GET" && optInMatch) {
      const id = optInMatch[1];
      if (!validId(id)) return send(res, 400, { error: "Identificador de integração inválido." });
      if (!connected.has(id)) return send(res, 409, { error: "Conecte a conta Telegram primeiro." });
      const entries = [...(optIns.get(id)?.values() || [])].map(({ id, username, name, optedAt }) => ({ id, username, name, optedAt }));
      return send(res, 200, { optIns: entries });
    }
    const match = url.pathname.match(/^\/api\/integrations\/([^/]+)\/telegram\/(send-code|verify-code|verify-password|disconnect|send-invites|transfer-consented)$/);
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
          attachOptInListener(id, state.client);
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
          attachOptInListener(id, state.client);
          pending.delete(id);
          return send(res, 200, { ok: true, status: "connected", phone: state.phone, displayName: me?.firstName || "Conta Telegram" });
        } catch (error) {
          return send(res, 400, { error: safeError(error) });
        }
      }

      if (action === "transfer-consented") {
        const account = connected.get(id);
        if (!account) return send(res, 409, { error: "Conecte a conta Telegram antes de iniciar a transferência." });
        const sourceChat = String(body.sourceChat || "").trim();
        const destinationChat = String(body.destinationChat || "").trim();
        const maxPerBatch = 100;
        const dailyLimit = 500;
        const selectedIds = Array.isArray(body.recipientIds)
          ? [...new Set(body.recipientIds.map(v => String(v || "").trim()).filter(Boolean))]
          : [];
        const consentRegistry = optIns.get(id) || new Map();
        if (!selectedIds.length) {
          return send(res, 400, { error: "Selecione pessoas que enviaram QUERO CONVITE para esta conta." });
        }
        if (selectedIds.some(userId => !consentRegistry.has(userId))) {
          return send(res, 403, { error: "A transferência aceita somente pessoas com consentimento ativo. Atualize a lista de interessados." });
        }
        if (!sourceChat || !destinationChat || sourceChat.length > 256 || destinationChat.length > 256) {
          return send(res, 400, { error: "Informe o grupo de origem e o grupo de destino." });
        }
        if (sourceChat === destinationChat) {
          return send(res, 400, { error: "Origem e destino precisam ser diferentes." });
        }
        if (selectedIds.length > maxPerBatch) {
          return send(res, 400, { error: `Selecione no máximo ${maxPerBatch} participantes por operação.` });
        }
        if (!rateLimit(`transfer:${id}`, 1, 15 * 60_000)) {
          return send(res, 429, { error: "Aguarde 15 minutos antes de iniciar outra transferência nesta conta." });
        }

        const alreadyAddedSet = getAddedSet(id, destinationChat);
        let sourceEntity, destinationEntity, eligibleMembers;
        try {
          sourceEntity = await account.client.getInputEntity(sourceChat);
          destinationEntity = await account.client.getInputEntity(destinationChat);
          const sourceParticipants = await account.client.getParticipants(sourceEntity, { limit: 10000 });
          eligibleMembers = sourceParticipants.filter(user => user && !user.bot && user.id && !alreadyAddedSet.has(String(user.id)));
        } catch {
          return send(res, 400, { error: "Não foi possível consultar os participantes do grupo de origem ou acessar o destino. Confira se a conta participa dos grupos." });
        }

        let targets;
        if (selectedIds.length > 0) {
          const filteredIds = selectedIds.filter(userId => !alreadyAddedSet.has(userId));
          const byId = new Map(eligibleMembers.map(user => [String(user.id), user]));
          targets = filteredIds.map(userId => byId.get(userId)).filter(Boolean);
        } else {
          targets = eligibleMembers.slice(0, maxPerBatch);
        }

        if (!targets.length) {
          return send(res, 400, { error: "Nenhum participante novo/elegível encontrado no grupo de origem (os já adicionados são ignorados automaticamente)." });
        }

        const jobId = `${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const job = {
          id: jobId,
          integrationId: id,
          status: "running",
          total: targets.length,
          processed: 0,
          added: 0,
          failed: 0,
          results: [],
          createdAt: Date.now()
        };
        transferJobs.set(jobId, job);

        (async () => {
          for (const user of targets) {
            const userId = String(user.id);
            const name = [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username || `Usuário ${userId}`;

            if (alreadyAddedSet.has(userId)) {
              job.failed++;
              job.results.push({ id: userId, name, status: "failed", reason: "Já adicionado anteriormente nesta integração/destino." });
            } else if (!rateLimit(`daily-transfer:${id}`, dailyLimit, 24 * 60 * 60_000)) {
              job.failed++;
              job.results.push({ id: userId, name, status: "failed", reason: `Limite diário de ${dailyLimit} convites atingido para esta conta.` });
            } else {
              try {
                const recipientInput = await account.client.getInputEntity(user);
                await account.client.invoke(
                  new Api.channels.InviteToChannel({
                    channel: destinationEntity,
                    users: [recipientInput]
                  })
                );
                await markUserAsAdded(id, destinationChat, userId);
                job.added++;
                job.results.push({ id: userId, name, status: "added" });
              } catch (error) {
                const rawMsg = String(error?.errorMessage || error?.message || "");
                const floodMatch = rawMsg.match(/FLOOD_WAIT_(\d+)/);
                if (floodMatch) {
                  const waitSec = Number(floodMatch[1] || error?.seconds || 30);
                  job.failed++;
                  job.results.push({ id: userId, name, status: "failed", reason: `Limite temporário do Telegram (FLOOD_WAIT ${waitSec}s).` });
                  await new Promise(resolve => setTimeout(resolve, Math.min(waitSec, 120) * 1000));
                } else {
                  if (/USER_ALREADY_PARTICIPANT/.test(rawMsg)) {
                    await markUserAsAdded(id, destinationChat, userId);
                  }
                  job.failed++;
                  job.results.push({
                    id: userId,
                    name,
                    status: "failed",
                    reason: /USER_ALREADY_PARTICIPANT/.test(rawMsg)
                      ? "A pessoa já está no grupo de destino."
                      : /USER_PRIVACY_RESTRICTED/.test(rawMsg)
                        ? "As configurações de privacidade do Telegram impediram a inclusão."
                        : "O Telegram não permitiu concluir a inclusão."
                  });
                }
              }
            }

            job.processed++;
            if (job.processed < job.total) {
              await new Promise(resolve => setTimeout(resolve, 6000));
            }
          }
          job.status = "completed";
          job.completedAt = Date.now();
        })().catch(() => {
          job.status = "failed";
          job.completedAt = Date.now();
        });

        return send(res, 202, {
          ok: true,
          jobId,
          status: "running",
          total: targets.length,
          message: "Transferência automática iniciada para até 100 novos participantes do grupo de origem."
        });
      }

      if (action === "send-invites") {
        const account = connected.get(id);
        if (!account) return send(res, 409, { error: "Conecte a conta Telegram antes de iniciar os envios." });
        const selectedIds = Array.isArray(body.recipientIds) ? [...new Set(body.recipientIds.map(v => String(v || "").trim()))] : [];
        if (!selectedIds.length || selectedIds.length > 100) return send(res, 400, { error: "Selecione de 1 a 100 pessoas que confirmaram interesse." });
        const registry = optIns.get(id) || new Map();
        const recipients = selectedIds.map(userId => registry.get(userId)).filter(Boolean);
        if (recipients.length !== selectedIds.length) return send(res, 400, { error: "A lista de interessados mudou. Atualize a lista e tente novamente." });
        const message = String(body.message || "").trim();
        if (!message || message.length > 1000 || !/https?:\/\/(t\.me|telegram\.me)\//i.test(message)) return send(res, 400, { error: "A mensagem deve ter até 1.000 caracteres e incluir o link t.me do grupo." });
        if (!rateLimit(`campaign:${id}`, 1, 15 * 60_000)) return send(res, 429, { error: "Aguarde 15 minutos antes de iniciar outra operação nesta conta." });
        const results = [];
        for (const recipient of recipients) {
          if (!rateLimit(`daily:${id}`, 500, 24 * 60 * 60_000)) {
            results.push({ id: recipient.id, name: recipient.name, status: "failed", reason: "Limite diário de 500 destinatários atingido para esta conta." });
            continue;
          }
          try {
            await account.client.sendMessage(recipient.entity, { message });
            results.push({ id: recipient.id, name: recipient.name, status: "sent" });
          } catch (error) {
            const rawMsg = String(error?.errorMessage || error?.message || "");
            const floodMatch = rawMsg.match(/FLOOD_WAIT_(\d+)/);
            if (floodMatch) {
              const waitSec = Number(floodMatch[1] || error?.seconds || 30);
              results.push({ id: recipient.id, name: recipient.name, status: "failed", reason: `Limite temporário do Telegram (FLOOD_WAIT ${waitSec}s). A operação foi interrompida; aguarde o prazo indicado pelo Telegram antes de tentar novamente.` });
              break;
            }
            results.push({
              id: recipient.id,
              name: recipient.name,
              status: "failed",
              reason: /USER_PRIVACY_RESTRICTED/.test(rawMsg)
                ? "As configurações de privacidade do Telegram impediram o envio."
                : /USER_DEACTIVATED|INPUT_USER_DEACTIVATED/.test(rawMsg)
                  ? "Esta conta Telegram está desativada."
                  : /PEER_FLOOD|FLOOD_PREMIUM_WAIT/.test(rawMsg)
                    ? "O Telegram aplicou uma restrição ant spam a esta conta. Pare os envios e aguarde a liberação."
                    : /USER_BLOCKED|USER_IS_BLOCKED/.test(rawMsg)
                      ? "A pessoa bloqueou esta conta."
                      : /CHAT_WRITE_FORBIDDEN|USER_NOT_MUTUAL_CONTACT|USER_ID_INVALID|PEER_ID_INVALID/.test(rawMsg)
                        ? "O Telegram não permite iniciar uma conversa com este destinatário."
                        : /AUTH_KEY_UNREGISTERED|SESSION_REVOKED|SESSION_EXPIRED/.test(rawMsg)
                          ? "A sessão desta conta expirou. Reconecte a conta Telegram."
                          : rawMsg.slice(0, 180) || "O Telegram não permitiu concluir o envio."
            });
          }
          if (results.length < recipients.length && results.at(-1)?.status !== "failed") {
            await new Promise(resolve => setTimeout(resolve, 5000));
          } else if (results.at(-1)?.reason?.includes("FLOOD_WAIT")) {
            break;
          } else if (results.length < recipients.length) {
            await new Promise(resolve => setTimeout(resolve, 5000));
          }
        }
        return send(res, 200, { ok: true, total: results.length, sent: results.filter(v => v.status === "sent").length, failed: results.filter(v => v.status === "failed").length, results });
      }

      if (action === "disconnect") {
        const active = connected.get(id);
        const waiting = pending.get(id);
        if (active) await closeClient(active.client);
        if (waiting) await closeClient(waiting.client);
        connected.delete(id);
        pending.delete(id);
        optIns.delete(id);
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
          
