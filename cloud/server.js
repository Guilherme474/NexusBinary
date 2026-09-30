const express = require("express");
const WebSocket = require("ws");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");
const { DeviceProofAuthority, proofError: deviceProofError } = require("./device-proof");

// NEXUS Push (FCM HTTP v1) — sem dependências extras.
// Configure no Railway FIREBASE_SERVICE_ACCOUNT_JSON ou FIREBASE_SERVICE_ACCOUNT_B64.
const FCM_TOPIC = String(process.env.NEXUS_FCM_TOPIC || "nexus-signals").trim();
let fcmAccessToken = null;
let fcmAccessTokenExpiresAt = 0;
const sentPushEvents = new Map();
const PUSH_DEDUP_TTL_MS = 10 * 60 * 1000;

function readFirebaseServiceAccount() {
  try {
    const raw = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
    const b64 = String(process.env.FIREBASE_SERVICE_ACCOUNT_B64 || "").trim();
    if (raw) return JSON.parse(raw);
    if (b64) return JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
  } catch (err) {
    console.error("NEXUS PUSH config inválida:", err.message);
  }
  return null;
}

function base64Url(value) {
  return Buffer.from(value).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function httpsJson(urlString, options, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const req = https.request({ hostname: url.hostname, path: url.pathname + url.search, method: options.method || "POST", headers: options.headers || {} }, res => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => {
        let parsed = null;
        try { parsed = data ? JSON.parse(data) : {}; } catch (_) { parsed = { raw: data }; }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(parsed);
        else reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 500)}`));
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function getFcmAccessToken() {
  if (fcmAccessToken && Date.now() < fcmAccessTokenExpiresAt - 60000) return fcmAccessToken;
  const sa = readFirebaseServiceAccount();
  if (!sa?.client_email || !sa?.private_key || !sa?.project_id) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: nowSec,
    exp: nowSec + 3600
  }));
  const unsigned = `${header}.${claims}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(sa.private_key, "base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const assertion = `${unsigned}.${signature}`;
  const form = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString();
  const token = await httpsJson("https://oauth2.googleapis.com/token", {
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(form) }
  }, form);
  fcmAccessToken = token.access_token;
  fcmAccessTokenExpiresAt = Date.now() + Number(token.expires_in || 3600) * 1000;
  return fcmAccessToken;
}

let firestoreAccessToken=null;
let firestoreAccessTokenExpiresAt=0;
async function getFirestoreAccessToken(){
  if(firestoreAccessToken&&Date.now()<firestoreAccessTokenExpiresAt-60000)return firestoreAccessToken;
  const sa=readFirebaseServiceAccount();
  if(!sa?.client_email||!sa?.private_key||!sa?.project_id)return null;
  const nowSec=Math.floor(Date.now()/1000);
  const header=base64Url(JSON.stringify({alg:"RS256",typ:"JWT"}));
  const claims=base64Url(JSON.stringify({
    iss:sa.client_email,
    scope:"https://www.googleapis.com/auth/datastore",
    aud:"https://oauth2.googleapis.com/token",
    iat:nowSec,
    exp:nowSec+3600
  }));
  const unsigned=`${header}.${claims}`;
  const signer=crypto.createSign("RSA-SHA256");signer.update(unsigned);signer.end();
  const signature=signer.sign(sa.private_key,"base64").replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
  const assertion=`${unsigned}.${signature}`;
  const form=new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion}).toString();
  const token=await httpsJson("https://oauth2.googleapis.com/token",{
    headers:{"Content-Type":"application/x-www-form-urlencoded","Content-Length":Buffer.byteLength(form)}
  },form);
  firestoreAccessToken=token.access_token;
  firestoreAccessTokenExpiresAt=Date.now()+Number(token.expires_in||3600)*1000;
  return firestoreAccessToken;
}

let identityToolkitAccessToken=null;
let identityToolkitAccessTokenExpiresAt=0;
async function getIdentityToolkitAccessToken(){
  if(identityToolkitAccessToken&&Date.now()<identityToolkitAccessTokenExpiresAt-60000)return identityToolkitAccessToken;
  const sa=readFirebaseServiceAccount();
  if(!sa?.client_email||!sa?.private_key||!sa?.project_id)return null;
  const nowSec=Math.floor(Date.now()/1000);
  const header=base64Url(JSON.stringify({alg:"RS256",typ:"JWT"}));
  const claims=base64Url(JSON.stringify({
    iss:sa.client_email,
    scope:"https://www.googleapis.com/auth/identitytoolkit",
    aud:"https://oauth2.googleapis.com/token",
    iat:nowSec,
    exp:nowSec+3600
  }));
  const unsigned=`${header}.${claims}`;
  const signer=crypto.createSign("RSA-SHA256");signer.update(unsigned);signer.end();
  const signature=signer.sign(sa.private_key,"base64").replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
  const assertion=`${unsigned}.${signature}`;
  const form=new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion}).toString();
  const token=await httpsJson("https://oauth2.googleapis.com/token",{
    headers:{"Content-Type":"application/x-www-form-urlencoded","Content-Length":Buffer.byteLength(form)}
  },form);
  identityToolkitAccessToken=token.access_token;
  identityToolkitAccessTokenExpiresAt=Date.now()+Number(token.expires_in||3600)*1000;
  return identityToolkitAccessToken;
}
let firebaseRegisteredUserCountCache={value:null,expiresAt:0};
async function firebaseRegisteredUserCount(){
  if(Number.isFinite(firebaseRegisteredUserCountCache.value)&&Date.now()<firebaseRegisteredUserCountCache.expiresAt){
    return firebaseRegisteredUserCountCache.value;
  }
  const sa=readFirebaseServiceAccount();
  const accessToken=await getIdentityToolkitAccessToken();
  if(!sa?.project_id||!accessToken)throw new Error("firebase_admin_unavailable");
  const body=JSON.stringify({returnUserInfo:false});
  const result=await httpsJson(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/accounts:query`,
    {method:"POST",headers:{Authorization:`Bearer ${accessToken}`,"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}},
    body
  );
  const count=Number(result?.recordsCount);
  if(!Number.isFinite(count)||count<0)throw new Error("firebase_user_count_invalid");
  firebaseRegisteredUserCountCache={value:count,expiresAt:Date.now()+30000};
  return count;
}
function firestoreScalar(v){
  if(!v||typeof v!=="object")return null;
  if(Object.prototype.hasOwnProperty.call(v,"booleanValue"))return Boolean(v.booleanValue);
  if(Object.prototype.hasOwnProperty.call(v,"stringValue"))return String(v.stringValue);
  if(Object.prototype.hasOwnProperty.call(v,"integerValue"))return Number(v.integerValue);
  if(Object.prototype.hasOwnProperty.call(v,"doubleValue"))return Number(v.doubleValue);
  if(Object.prototype.hasOwnProperty.call(v,"timestampValue"))return Date.parse(v.timestampValue);
  if(Object.prototype.hasOwnProperty.call(v,"nullValue"))return null;
  return null;
}
async function firestoreDocument(collection,docId){
  const sa=readFirebaseServiceAccount();
  if(!sa?.project_id)return null;
  const accessToken=await getFirestoreAccessToken();
  if(!accessToken)return null;
  const url=`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/databases/(default)/documents/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  try{
    const doc=await httpsJson(url,{method:"GET",headers:{Authorization:`Bearer ${accessToken}`}});
    const out={};
    for(const [k,v] of Object.entries(doc?.fields||{}))out[k]=firestoreScalar(v);
    return out;
  }catch(err){
    if(/^HTTP 404\b/.test(String(err?.message||"")))return null;
    throw err;
  }
}

function nexusEntryTime(epochMs) {
  try {
    return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(Number(epochMs)));
  } catch (_) { return "--:--"; }
}

async function sendFcmTokenMessage(token, notification, data = {}) {
  const sa = readFirebaseServiceAccount();
  if (!sa?.project_id || !token) return false;
  const accessToken = await getFcmAccessToken();
  if (!accessToken) return false;
  const payload = JSON.stringify({message:{
    token:String(token),
    notification,
    data:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,String(v ?? "")])),
    webpush:{notification}
  }});
  await httpsJson(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`, {
    headers:{Authorization:`Bearer ${accessToken}`,"Content-Type":"application/json","Content-Length":Buffer.byteLength(payload)}
  }, payload);
  return true;
}

function webPushTargetsForSignal(asset, timeframe, signalMarketMode = "REGULAR", signalEngineSource = "CURRENT") {
  const tf = String(timeframe || "M1").toUpperCase();
  const mode = normalizeMarketMode(signalMarketMode, true);
  const source = normalizeEngineSource(signalEngineSource);
  const targets = [];
  for (const [uid, record] of Object.entries(webPushTokens)) {
    const prefs = getUserPrefs(uid);
    if (prefs.notifications === false || String(prefs.timeframe).toUpperCase() !== tf) continue;
    if (String(prefs.marketMode).toUpperCase() !== mode) continue;
    if (normalizeEngineSource(prefs.engineSource) !== source) continue;
    for (const token of Array.isArray(record?.tokens) ? record.tokens : []) if (token) targets.push({uid,token});
  }
  return targets;
}

async function sendNexusWebPush(kind, asset, direction, entryAt, timeframe, result = "", signalMarketMode = "REGULAR", signalProfileKey = "", signalEngineSource = "CURRENT") {
  const tf = String(timeframe || "M1").toUpperCase();
  const gale = kind === "G1" ? "G1" : kind === "G2" ? "G2" : "";
  const title = kind === "RESULT"
    ? `NEXUS • ${result}`
    : gale ? `NEXUS • ${gale}` : "NEXUS • SINAL CONFIRMADO";
  const body = kind === "RESULT"
    ? `${asset} • ${tf} • ${direction} • ${result}`
    : `${asset} • ${tf} • ${gale ? gale + " • " : ""}${direction} • ${nexusEntryTime(entryAt)}`;

  for (const target of webPushTargetsForSignal(asset, tf, signalMarketMode, signalEngineSource)) {
    try {
      await sendFcmTokenMessage(target.token,{title,body},{kind,asset,direction,timeframe:tf,marketMode:signalMarketMode,engineSource:normalizeEngineSource(signalEngineSource),profileKey:signalProfileKey,entryAt,result,title,body});
    } catch (err) {
      const code = String(err?.message || "");
      if (/UNREGISTERED|registration-token-not-registered|404/.test(code)) {
        const rec = webPushTokens[target.uid];
        if (rec?.tokens) rec.tokens = rec.tokens.filter(x=>x!==target.token);
      }
      console.error("NEXUS WEB PUSH falhou:", code);
    }
  }
  persistWebPushTokens();
}

async function sendNexusPush(stage, asset, direction, entryAt, timeframe = "M1") {
  const signalProfileKey = String(activeEngineKey || profileKey({timeframe,marketMode:"REGULAR",recovery:"G2"}));
  const signalMarketMode = String(currentEnginePrefs().marketMode || "REGULAR").toUpperCase();
  const signalEngineSource = normalizeEngineSource(currentEnginePrefs().engineSource);
  try {
    // Os dois motores geram histórico em paralelo, mas o push acompanha o
    // timeframe selecionado no app para não misturar M1 e M5 na notificação.
    // Em ambiente multiusuário o Cloud envia os dois timeframes.
    // Cada aparelho filtra localmente conforme a preferência da própria conta.
    const pushKey = `${signalProfileKey}|${String(stage)}|${String(asset)}|${String(direction)}|${String(timeframe)}|${Number(entryAt)}`;
    const seenAt = sentPushEvents.get(pushKey);
    if (seenAt && Date.now() - seenAt < PUSH_DEDUP_TTL_MS) return false;
    sentPushEvents.set(pushKey, Date.now());
    for (const [key, at] of sentPushEvents) if (Date.now() - at >= PUSH_DEDUP_TTL_MS) sentPushEvents.delete(key);
    const kind=String(stage||"ENTRY").toUpperCase();
    // Web/PWA recebe o evento independentemente do tópico legado do APK.
    void sendNexusWebPush(kind, asset, direction, entryAt, timeframe, "", signalMarketMode, signalProfileKey, signalEngineSource);
    const sa = readFirebaseServiceAccount();
    if (!sa?.project_id) return false;
    if (!FCM_TOPIC || signalMarketMode !== "BOTH") return true;
    const token = await getFcmAccessToken();
    if (!token) return false;
    const galeLabel=kind==="G1"?"G1":kind==="G2"?"G2":"";
    const title=galeLabel?`NEXUS • ${galeLabel}`:"NEXUS • SINAL CONFIRMADO";
    const body=`${asset} • ${String(timeframe).toUpperCase()} • ${galeLabel?galeLabel+" • ":""}${direction} • ${nexusEntryTime(entryAt)}`;
    const payload=JSON.stringify({message:{
      topic:FCM_TOPIC,
      notification:{title,body},
      data:{kind,asset:String(asset),direction:String(direction),timeframe:String(timeframe).toUpperCase(),marketMode:signalMarketMode,profileKey:signalProfileKey,entryAt:String(entryAt),title,body},
      android:{priority:"HIGH",notification:{channel_id:"nexus_signals",sound:"default",icon:"ic_stat_nexus",color:"#0B8CFF"}}
    }});
    await httpsJson(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`, {
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
    }, payload);
    console.log("NEXUS PUSH", stage, asset, direction, nexusEntryTime(entryAt));
    return true;
  } catch (err) {
    console.error("NEXUS PUSH falhou:", err.message);
    return false;
  }
}


const NEXUS_BOT_SIGNAL_URL = String(process.env.NEXUS_BOT_SIGNAL_URL || "").trim();
const NEXUS_BOT_SIGNAL_TOKEN = String(process.env.NEXUS_BOT_SIGNAL_TOKEN || "").trim();
const NEXUS_BOT_RESULT_URL = String(process.env.NEXUS_BOT_RESULT_URL || "").trim() || (NEXUS_BOT_SIGNAL_URL ? NEXUS_BOT_SIGNAL_URL.replace(/\/signal\/?$/, "/nexus-result") : "");
const sentNexusBotResults = new Set();


async function sendNexusBotSignal(stage, asset, direction, entryAt, timeframe = "M1", signalId = "") {
  if (String(stage || "ENTRY").toUpperCase() !== "ENTRY" || !NEXUS_BOT_SIGNAL_URL || !NEXUS_BOT_SIGNAL_TOKEN) return false;
  try {
    const payload = JSON.stringify({
      pair: String(asset || "").toUpperCase(),
      direction: String(direction || "").toUpperCase(),
      time: nexusEntryTime(entryAt),
      expiry: String(timeframe || "M1").toUpperCase(),
      market: String(asset || "").toUpperCase().endsWith("-OTC") ? "OTC" : "MERCADO",
      operationType: "Binária",
      signal_id: String(signalId || `NEXUS-${timeframe}-${entryAt}-${asset}-${direction}`)
    });
    await httpsJson(NEXUS_BOT_SIGNAL_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${NEXUS_BOT_SIGNAL_TOKEN}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload)
      }
    }, payload);
    console.log("NEXUS BOT SIGNAL", asset, direction, nexusEntryTime(entryAt), timeframe);
    return true;
  } catch (err) {
    console.error("NEXUS BOT SIGNAL falhou:", err.message);
    return false;
  }
}

async function sendNexusBotResult(signalId, result, asset, timeframe = "M1") {
  const id = String(signalId || "").trim();
  const finalResult = String(result || "").toUpperCase();
  if (!id || !["WIN_DIRECT","WIN_G1","WIN_G2","LOSS","DRAW"].includes(finalResult) || !NEXUS_BOT_RESULT_URL || !NEXUS_BOT_SIGNAL_TOKEN) return false;
  const dedup = id + "|" + finalResult;
  if (sentNexusBotResults.has(dedup)) return true;
  try {
    const payload = JSON.stringify({
      signal_id: id,
      result: finalResult,
      pair: String(asset || "").toUpperCase(),
      expiry: String(timeframe || "M1").toUpperCase(),
      market: String(asset || "").toUpperCase().endsWith("-OTC") ? "OTC" : "MERCADO"
    });
    await httpsJson(NEXUS_BOT_RESULT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${NEXUS_BOT_SIGNAL_TOKEN}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload)
      }
    }, payload);
    sentNexusBotResults.add(dedup);
    console.log("NEXUS BOT RESULT", id, finalResult);
    return true;
  } catch (err) {
    console.error("NEXUS BOT RESULT falhou:", err.message);
    return false;
  }
}

const app = express();
app.disable("x-powered-by");
app.use(express.json({
  limit: "64kb",
  strict: true,
  verify: (req, res, buf) => { req.nexusRawBody = Buffer.from(buf || Buffer.alloc(0)); }
}));

const DEFAULT_WEB_ORIGINS = [
  "https://nexusbinary.up.railway.app",
  "https://nexusbinary-production.up.railway.app"
];
const EXTRA_WEB_ORIGINS = String(process.env.NEXUS_ALLOWED_ORIGINS || "")
  .split(",").map(x=>x.trim()).filter(Boolean);
const ALLOWED_WEB_ORIGINS = new Set([...DEFAULT_WEB_ORIGINS, ...EXTRA_WEB_ORIGINS]);
const rateWindows = new Map();
const abuseWindows = new Map();

function requestIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || String(req.socket?.remoteAddress || req.ip || "unknown");
}
function requestRateSubject(req,scope=""){
  if(scope==="firebase_auth")return "ip:"+requestIp(req);
  const auth=String(req.headers.authorization||"");
  if(auth.startsWith("Bearer ")){
    const token=auth.slice(7).trim();
    if(token)return "tok:"+crypto.createHash("sha256").update(token).digest("hex").slice(0,24);
  }
  return "ip:"+requestIp(req);
}
function securityLog(event, req, extra = {}) {
  const payload = {
    level:"security",
    event,
    at:Date.now(),
    requestId:req?.nexusRequestId || null,
    method:req?.method || null,
    path:req?.path || req?.url || null,
    ipHash:crypto.createHash("sha256").update(requestIp(req)).digest("hex").slice(0,16),
    ...extra
  };
  console.warn(JSON.stringify(payload));
}
function consumeRate(req, scope, max, windowMs) {
  const t = Date.now();
  const key = `${scope}|${requestRateSubject(req,scope)}`;
  let rec = rateWindows.get(key);
  if (!rec || t >= rec.resetAt) rec = { count:0, resetAt:t + windowMs };
  rec.count += 1;
  rateWindows.set(key, rec);
  if (rateWindows.size > 5000) {
    for (const [k,v] of rateWindows) if (t >= Number(v.resetAt||0)) rateWindows.delete(k);
  }
  return { ok:rec.count <= max, remaining:Math.max(0,max-rec.count), resetAt:rec.resetAt };
}
function activeAbuseBlock(req,scope){
  const key=`${scope}|${requestRateSubject(req,scope)}`;
  const rec=abuseWindows.get(key);
  if(!rec)return null;
  if(Date.now()>=Number(rec.blockUntil||0)){
    if(Date.now()-Number(rec.firstStrikeAt||0)>10*60*1000)abuseWindows.delete(key);
    return null;
  }
  return rec;
}
function registerRateAbuse(req,scope){
  const t=Date.now(),key=`${scope}|${requestRateSubject(req,scope)}`;
  let rec=abuseWindows.get(key);
  if(!rec||t-Number(rec.firstStrikeAt||0)>10*60*1000)rec={strikes:0,firstStrikeAt:t,blockUntil:0};
  rec.strikes+=1;
  if(rec.strikes>=3){
    const step=Math.min(3,rec.strikes-3);
    rec.blockUntil=t+(5*60*1000*Math.pow(2,step));
  }
  abuseWindows.set(key,rec);
  if(abuseWindows.size>5000){
    for(const [k,v] of abuseWindows)if(t>=Number(v.blockUntil||0)&&t-Number(v.firstStrikeAt||0)>10*60*1000)abuseWindows.delete(k);
  }
  return rec;
}
function rateLimit(scope, max, windowMs) {
  return (req,res,next) => {
    const blocked=activeAbuseBlock(req,scope);
    if(blocked){
      const retry=Math.max(1,Math.ceil((Number(blocked.blockUntil)-Date.now())/1000));
      res.set("Retry-After",String(retry));
      securityLog("progressive_block",req,{scope,strikes:Number(blocked.strikes||0),retryAfter:retry});
      return res.status(429).json({ok:false,error:"too_many_requests",retryAfter:retry});
    }
    const r = consumeRate(req,scope,max,windowMs);
    res.set("X-RateLimit-Limit",String(max));
    res.set("X-RateLimit-Remaining",String(r.remaining));
    if (!r.ok) {
      const abuse=registerRateAbuse(req,scope);
      const retry=Math.max(1,Math.ceil(((Number(abuse.blockUntil)||r.resetAt)-Date.now())/1000));
      res.set("Retry-After",String(retry));
      securityLog("rate_limit",req,{scope,strikes:Number(abuse.strikes||0)});
      return res.status(429).json({ok:false,error:"too_many_requests",retryAfter:retry});
    }
    next();
  };
}
function allowedWebOrigin(origin) {
  if (!origin) return true;
  if (ALLOWED_WEB_ORIGINS.has(origin)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

app.use((req,res,next)=>{
  req.nexusRequestId = String(req.headers["x-request-id"] || crypto.randomUUID()).slice(0,128);
  res.set("X-Request-Id",req.nexusRequestId);
  res.set("X-Content-Type-Options","nosniff");
  res.set("Referrer-Policy","no-referrer");
  res.set("X-Frame-Options","DENY");
  res.set("Permissions-Policy","camera=(), microphone=(), geolocation=()");
  res.set("Cross-Origin-Resource-Policy","same-site");
  res.set("Cache-Control","no-store");
  if (String(req.headers["x-forwarded-proto"]||"").toLowerCase()==="https") {
    res.set("Strict-Transport-Security","max-age=31536000; includeSubDomains");
  }
  const origin=String(req.headers.origin||"");
  if (origin && allowedWebOrigin(origin)) {
    res.set("Access-Control-Allow-Origin",origin);
    res.set("Vary","Origin");
  }
  res.set("Access-Control-Allow-Headers","Content-Type, Authorization, X-NEXUS-Key, X-Request-Id");
  res.set("Access-Control-Allow-Methods","GET, POST, OPTIONS");
  if (req.method==="OPTIONS") {
    if (origin && !allowedWebOrigin(origin)) return res.status(403).end();
    return res.status(204).end();
  }
  next();
});

const PORT = Number(process.env.PORT || 3000);
const IQ_IDENTIFIER = String(process.env.IQ_IDENTIFIER || "").trim();
const IQ_PASSWORD = String(process.env.IQ_PASSWORD || "");
const API_KEY = String(process.env.NEXUS_API_KEY || "").trim();

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const STATE_FILE = path.join(DATA_DIR, "nexus-state.json");
const HISTORY_DIR = path.join(DATA_DIR, "history-daily");
const WEB_PUSH_TOKENS_FILE = path.join(DATA_DIR, "nexus-web-push-tokens.json");
const WEB_PUSH_VAPID_KEY = String(process.env.NEXUS_WEB_VAPID_KEY || "").trim();
let webPushTokens = {};
try {
  if (fs.existsSync(WEB_PUSH_TOKENS_FILE)) {
    const raw = JSON.parse(fs.readFileSync(WEB_PUSH_TOKENS_FILE, "utf8"));
    if (raw && typeof raw === "object") webPushTokens = raw;
  }
} catch (err) {
  console.error("NEXUS WEB PUSH load:", err.message);
}
function persistWebPushTokens() {
  try {
    const tmp = WEB_PUSH_TOKENS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(webPushTokens, null, 2));
    fs.renameSync(tmp, WEB_PUSH_TOKENS_FILE);
  } catch (err) {
    console.error("NEXUS WEB PUSH save:", err.message);
  }
}
fs.mkdirSync(DATA_DIR, { recursive: true });

const deviceProofAuthority = new DeviceProofAuthority({
  dataDir: DATA_DIR,
  salt: process.env.NEXUS_DEVICE_SALT || "nexus-device-v1",
  maxDevices: process.env.NEXUS_MAX_DEVICES_PER_ACCOUNT || 2,
  legacyAccountFile: path.join(DATA_DIR, "nexus-device-accounts.json")
});
const LEGACY_MOBILE_CUTOFF_MS = Math.max(0, Number(process.env.NEXUS_LEGACY_MOBILE_CUTOFF_MS) || 0);

// v3.20.42 — Device-bound trial protection. The trial authority lives on the Cloud;
// localStorage is only a UI cache and is never sufficient to grant a new trial.
const DEVICE_TRIAL_DAYS = 2;
const DEVICE_CHALLENGE_TTL_MS = 2 * 60 * 1000;
const DEVICE_LEDGER_FILE = path.join(DATA_DIR, "nexus-device-trials.json");
const deviceChallenges = new Map();
let deviceTrials = {};
try {
  if (fs.existsSync(DEVICE_LEDGER_FILE)) {
    const raw = JSON.parse(fs.readFileSync(DEVICE_LEDGER_FILE, "utf8"));
    if (raw && typeof raw === "object") deviceTrials = raw;
  }
} catch (err) {
  console.error("NEXUS DEVICE TRIAL load:", err.message);
}
function persistDeviceTrials() {
  try {
    fs.mkdirSync(path.dirname(DEVICE_LEDGER_FILE), { recursive: true });
    const tmp = DEVICE_LEDGER_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(deviceTrials, null, 2));
    fs.renameSync(tmp, DEVICE_LEDGER_FILE);
  } catch (err) { console.error("NEXUS DEVICE TRIAL save:", err.message); }
}
function deviceHash(value) {
  const salt = String(process.env.NEXUS_DEVICE_SALT || "nexus-device-v1");
  return crypto.createHash("sha256").update(salt + "|" + String(value || "")).digest("hex");
}
function cleanB64(v) { return String(v || "").replace(/\s+/g, ""); }
function verifyDeviceSignature(publicKeyB64, challenge, signatureB64) {
  try {
    const pub = crypto.createPublicKey({ key: Buffer.from(cleanB64(publicKeyB64), "base64"), format: "der", type: "spki" });
    const signature = Buffer.from(cleanB64(signatureB64), "base64");
    for (const dsaEncoding of ["ieee-p1363", "der"]) {
      try {
        const verifier = crypto.createVerify("SHA256");
        verifier.update(String(challenge)); verifier.end();
        if (verifier.verify({ key: pub, dsaEncoding }, signature)) return true;
      } catch (_) {}
    }
    return false;
  } catch (_) { return false; }
}
function accessRecord(uid, fp) {
  return deviceTrials[fp] || deviceTrials["uid:" + uid] || null;
}
function accessStatus(uid, fp) {
  const rec = accessRecord(uid, fp);
  if (!rec) return { active:false, consumed:false, startedAt:0, endsAt:0 };
  const active = Number(rec.endsAt || 0) > Date.now();
  return { active, consumed:true, startedAt:Number(rec.startedAt||0), endsAt:Number(rec.endsAt||0) };
}

const LOGIN_URL = "https://auth.iqoption.com/api/v2/login";
const WS_URL = "wss://iqoption.com/echo/websocket";

const M1 = 60000;
const M5 = 300000;
const M15 = 900000;
const MIN_PAYOUT = 80;

// v3.20.40 — M5 mais seletivo e quarentena temporal por par após LOSS.
// A ideia é reduzir entradas fracas sem alterar a cadência dinâmica do M5.
const M5_MIN_SCORE_REGULAR = 80;
const M5_MIN_EDGE_REGULAR = 20;
const M5_MIN_SCORE_OTC = 84;
const M5_MIN_EDGE_OTC = 24;
const M5_MIN_TREND_STRENGTH = 0.08;
const M5_LOSS_COOLDOWN_MS = 45 * 60 * 1000;

// M1 é mais ruidoso: filtros um pouco mais rígidos que no antigo M5.
const MIN_SCORE_REAL = 94;
const MIN_EDGE_REAL = 28;
const MIN_SCORE_OTC = 94;
const MIN_EDGE_OTC = 28;
const G1_SCORE_REAL = 92;
const G1_EDGE_REAL = 24;
const G1_SCORE_OTC = 92;
const G1_EDGE_OTC = 24;

// Precision Mode da entrada direta. Como a execução direta é inversa,
// só liberamos a reversão quando o setup original está muito bem definido
// e, ao mesmo tempo, há evidência objetiva de exaustão/rejeição.
const PRECISION_MIN_RANK_REAL = 78;
const PRECISION_MIN_RANK_OTC = 82;
const PRECISION_MIN_REGIME_STRENGTH = 0.18;
const PRECISION_MAX_REVERSAL_RISK = 3;

// G1 Fast Validation:
// - começa a pré-analisar o próprio ativo nos segundos finais da entrada direta;
// - o G1 SEMPRE mantém a direção da entrada direta; não existe mais troca CALL/PUT;
// - a leitura recente serve apenas para confirmar/atualizar métricas sem atrasar a entrada;
// - não cancela o G1 por alguns segundos de atraso.
const G1_PREANALYSIS_WINDOW_MS = 25000;
const G1_PREANALYSIS_MIN_INTERVAL_MS = 700;
const G1_PREVIEW_MAX_AGE_MS = 12000;

const COOLDOWN_MS = 0; // v3.11: sem cooldown global; a cadência continua fixa por tempo.
const RESULT_SETTLE_DELAY_MS = 4000;
const SIGNAL_INTERVAL_MS = 3 * M1;
// M5 analisa candles de 5 minutos, mas as ENTRADAS seguem a grade estratégica
// de 15 minutos: :00, :15, :30 e :45. A expiração continua sendo M5 (5 min).
const M5_SIGNAL_INTERVAL_MS = M15;
const RECOVERY_WINS_REQUIRED = 3;
const HISTORY_RETENTION = 20000;
const SNAPSHOT_HISTORY_LIMIT = 250;
const HISTORY_PAGE_MAX = 500;

// v3.9+ / v3.10+: watchdog mais rápido, proteção de feed e destravamento seguro.
const SCAN_WATCHDOG_INTERVAL_MS = 2000;
const FEED_STALE_MS = 75000;
const FEED_RECONNECT_COOLDOWN_MS = 30000;
const OPERATION_HISTORY_RETRY_AFTER_MS = 800;
const OPERATION_HISTORY_RETRY_INTERVAL_MS = 1200;
const OPERATION_DATA_TIMEOUT_MS = 30000;
// M1: se o candle de resultado não chegar, não deixa o card travado por 3 minutos.
const STALE_OPERATION_RELEASE_M1_MS = 75 * 1000;
const STALE_OPERATION_RELEASE_M5_MS = 10 * M1;
const ENGINE_SCAN_STALL_M1_MS = 6 * M1;
const ENGINE_SCAN_STALL_M5_MS = 20 * M1;

// NEXUS Cloud v3.20.35 — M5 OTC Feed Gate
// - M1 mantém a grade de 3 minutos; M5 usa a grade estratégica de 15 minutos.
// - Os dois motores usam o mesmo relógio M1 para preparar exatamente 1 minuto antes.
// - O watchdog reanalisa o mesmo minuto de preparação se a operação anterior terminar.
// - Mercado REGULAR: candle M1 recente válido é a prova de que o par está ativo;
//   open/payout da inicialização NÃO removem o par do Radar.
// - OTC: continua separado e estrito (toggle ligado, open=true e payout >= mínimo).
// - Feed congelado força reconexão e operação sem dados não fica presa para sempre.
// - Um par que fechar em LOSS entra em quarentena e só volta após 3 WIN virtuais.
// - O G1 mantém a mesma direção da entrada direta.
const REVERSAL_GUARD_ENABLED = String(process.env.NEXUS_REVERSAL_GUARD || "1") !== "0";
const REVERSAL_GUARD_BLOCK_SCORE = (() => {
  const n = Number(process.env.NEXUS_REVERSAL_BLOCK_SCORE || 5);
  return Number.isFinite(n) ? Math.max(3, n) : 5;
})();

const ACTIVES = new Map([
  // Mercado regular
  [1, "EUR/USD"],
  [2, "EUR/GBP"],
  [3, "GBP/JPY"],
  [4, "EUR/JPY"],
  [5, "GBP/USD"],
  [6, "USD/JPY"],
  [8, "NZD/USD"],
  [72, "USD/CHF"],
  [99, "AUD/USD"],
  [100, "USD/CAD"],
  [101, "AUD/JPY"],
  [102, "GBP/CAD"],
  [103, "GBP/CHF"],
  [104, "GBP/AUD"],
  [105, "EUR/CAD"],
  [106, "CHF/JPY"],
  [107, "CAD/CHF"],
  [108, "EUR/AUD"],
  [212, "EUR/NZD"],

  // OTC confirmados
  [76, "EUR/USD-OTC"],
  [77, "EUR/GBP-OTC"],
  [78, "USD/CHF-OTC"],
  [79, "EUR/JPY-OTC"],
  [80, "NZD/USD-OTC"],
  [81, "GBP/USD-OTC"],
  [82, "EUR/RUB-OTC"],
  [83, "USD/RUB-OTC"],
  [84, "GBP/JPY-OTC"],
  [85, "USD/JPY-OTC"],
  [86, "AUD/CAD-OTC"]
]);

const ASSET_TO_ID = new Map([...ACTIVES].map(([id, name]) => [name, id]));
const ASSETS = [...ACTIVES.values()];

// O NEXUS também descobre automaticamente novos pares de moedas que a
// própria IQ Option expuser no turbo/binary. Assim não dependemos apenas
// de uma lista fixa quando a corretora acrescentar/retirar ativos.
// A initialization-data da IQ é a fonte de verdade. A whitelist é ampla,
// mas continua restrita a moedas fiat para não misturar cripto/índices.
const CORE_CURRENCIES = new Set([
  "EUR","USD","GBP","JPY","AUD","CAD","CHF","NZD","RUB",
  "ZAR","SGD","HKD","THB","ARS","DOP","COP","MXN","PEN","SAR",
  "MYR","VND","NGN","PHP","BOB","CLP","BDT"
]);

function iqCodeToAsset(rawName) {
  const raw = String(rawName || "")
    .trim()
    .toUpperCase()
    .split(".")
    .pop()
    .replace(/\s+/g, "");

  const otc = /(?:[-_\/]?OTC)$/.test(raw);
  const compact = raw
    .replace(/(?:[-_\/]?OTC)$/, "")
    .replace(/[-_\/]/g, "");
  const m = compact.match(/^([A-Z]{3})([A-Z]{3})$/);
  if (!m) return null;
  if (!CORE_CURRENCIES.has(m[1]) || !CORE_CURRENCIES.has(m[2])) return null;

  return `${m[1]}/${m[2]}${otc ? "-OTC" : ""}`;
}

const PREFERRED_OTC_FX = new Set([
  "EUR/USD-OTC","USD/ZAR-OTC","USD/SGD-OTC","USD/HKD-OTC",
  "EUR/THB-OTC","USD/THB-OTC","JPY/THB-OTC","USD/ARS-OTC",
  "USD/DOP-OTC","USD/COP-OTC","USD/MXN-OTC","PEN/USD-OTC",
  "USD/SAR-OTC","USD/MYR-OTC","USD/VND-OTC","USD/NGN-OTC",
  "USD/PHP-OTC","USD/BOB-OTC","USD/CLP-OTC","USD/BDT-OTC"
]);

fs.mkdirSync(HISTORY_DIR, { recursive: true });

function saoPauloDateKey(epochMs = Date.now()) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date(Number(epochMs) || Date.now()));
    const map = Object.fromEntries(parts.map(x => [x.type, x.value]));
    return `${map.year}-${map.month}-${map.day}`;
  } catch (_) {
    return new Date(Number(epochMs) || Date.now()).toISOString().slice(0, 10);
  }
}

function validDateKey(value) {
  const v = String(value || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

function historyRowEpoch(row) {
  return Number(row?.entryAt || row?.direct?.entryAt || row?.createdAt || row?.finalizedAt || 0) || 0;
}

function historyRowDateKey(row) {
  return saoPauloDateKey(historyRowEpoch(row) || Date.now());
}

function dailyHistoryFile(dateKey) {
  const key = validDateKey(dateKey);
  return key ? path.join(HISTORY_DIR, `${key}.json`) : null;
}

function readDailyHistory(dateKey) {
  const file = dailyHistoryFile(dateKey);
  if (!file) return [];
  try {
    const rows = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(rows) ? rows.map(sanitizeLegacyDraw) : [];
  } catch (_) { return []; }
}

function sanitizeLegacyDraw(row) {
  if (!row || String(row.result).toUpperCase() !== "DRAW") return row;
  const stage = row.g2 || row.g1 || row.direct;
  const entry = finite(stage?.entryPrice), exit = finite(stage?.exitPrice);
  if (stage?.result === "DRAW" && entry !== null && exit !== null && entry === exit &&
      !String(row.reason || "").includes("data_timeout")) return row;
  const next = {...row,result:"PENDING",finalResult:null,finalizedAt:null,awaitingData:true,reason:"awaiting_confirmed_candles"};
  next.status = row.g2 ? "MG2" : row.g1 ? "MG1" : "DIRECT";
  if (stage?.result === "DRAW") next[row.g2 ? "g2" : row.g1 ? "g1" : "direct"] = {...stage,result:"PENDING",resultTimestamp:null};
  return next;
}

function writeDailyHistory(dateKey, rows) {
  const file = dailyHistoryFile(dateKey);
  if (!file) return;
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(rows, null, 2));
  fs.renameSync(tmp, file);
}

function archiveHistoryRecord(rec) {
  if (!rec?.id) return;
  const dateKey = historyRowDateKey(rec);
  const rows = readDailyHistory(dateKey);
  const i = rows.findIndex(x => String(x?.id) === String(rec.id));
  if (i >= 0) rows[i] = rec; else rows.push(rec);
  rows.sort((a, b) => historyRowEpoch(b) - historyRowEpoch(a));
  writeDailyHistory(dateKey, rows);
}

function archiveHistoryRecordsBatch(records) {
  const grouped = new Map();
  for (const rec of Array.isArray(records) ? records : []) {
    if (!rec?.id) continue;
    const dateKey = historyRowDateKey(rec);
    if (!grouped.has(dateKey)) grouped.set(dateKey, []);
    grouped.get(dateKey).push(rec);
  }
  let archived = 0;
  for (const [dateKey, batch] of grouped) {
    const merged = new Map();
    for (const row of readDailyHistory(dateKey)) if (row?.id) merged.set(String(row.id), row);
    for (const rec of batch) {
      merged.set(String(rec.id), rec);
      archived += 1;
    }
    const rows = [...merged.values()].sort((a, b) => historyRowEpoch(b) - historyRowEpoch(a));
    writeDailyHistory(dateKey, rows);
  }
  return { archived, days: grouped.size };
}

function rowsForDate(dateKey) {
  const key = validDateKey(dateKey) || saoPauloDateKey();
  const map = new Map();
  for (const row of readDailyHistory(key)) if (row?.id) map.set(String(row.id), row);
  for (const row of history) if (row?.id && historyRowDateKey(row) === key) map.set(String(row.id), row);
  return [...map.values()].sort((a, b) => historyRowEpoch(b) - historyRowEpoch(a));
}

function listHistoryDays() {
  const days = new Set();
  try {
    for (const name of fs.readdirSync(HISTORY_DIR)) {
      const m = name.match(/^(\d{4}-\d{2}-\d{2})\.json$/);
      if (m) days.add(m[1]);
    }
  } catch (_) {}
  for (const row of history) days.add(historyRowDateKey(row));
  days.add(saoPauloDateKey());
  return [...days].sort().reverse();
}

const candles = Object.fromEntries(ASSETS.map(a => [a, []]));
// v3.20.33: feed M5 nativo, separado do M1. O NEXUS antigo que funcionava
// assinava candles de 300s diretamente da IQ Option; M1 permanece em 60s.
const candlesM5 = Object.fromEntries(ASSETS.map(a => [a, []]));
// QUOTEX uses completely separate candle stores. Never share these with CURRENT/IQ.
const quotexCandles = Object.create(null);
const quotexCandlesM5 = Object.create(null);

function normalizeEngineSource(value) {
  return String(value || "").toUpperCase() === "QUOTEX" ? "QUOTEX" : "CURRENT";
}
function candleStoreFor(source, timeframe) {
  const q = normalizeEngineSource(source) === "QUOTEX";
  const m5 = String(timeframe || "M1").toUpperCase() === "M5";
  return q ? (m5 ? quotexCandlesM5 : quotexCandles) : (m5 ? candlesM5 : candles);
}
function activeCandleStore(timeframe = strategyTimeframe()) {
  return candleStoreFor(currentEnginePrefs().engineSource, timeframe);
}
function candleRowsForEngine(asset, timeframe = strategyTimeframe()) {
  return activeCandleStore(timeframe)[asset] || [];
}
const market = Object.fromEntries(
  ASSETS.map(a => [a, {
    asset: a,
    activeId: ASSET_TO_ID.get(a),
    open: false,
    payout: null,
    isOtc: a.endsWith("-OTC"),
    updatedAt: 0,
    listedNow: false,
    listedAt: 0,
    products: {}
  }])
);

function registerActive(activeId, asset) {
  const id = Number(activeId);
  if (!Number.isFinite(id) || !asset) return false;

  const existingId = ASSET_TO_ID.get(asset);
  const currentAtId = ACTIVES.get(id);

  // A lista fixa é apenas bootstrap. A initialization-data da sessão
  // é a fonte de verdade e pode corrigir IDs que a IQ Option alterou.
  if (existingId !== undefined && Number(existingId) === id && currentAtId === asset) {
    if (market[asset]) market[asset].activeId = id;
    return false;
  }

  if (existingId !== undefined && Number(existingId) !== id && ACTIVES.get(Number(existingId)) === asset) {
    ACTIVES.delete(Number(existingId));
  }

  if (currentAtId && currentAtId !== asset) {
    if (ASSET_TO_ID.get(currentAtId) === id) ASSET_TO_ID.delete(currentAtId);
    if (market[currentAtId] && Number(market[currentAtId].activeId) === id) {
      market[currentAtId].activeId = null;
    }
  }

  ACTIVES.set(id, asset);
  ASSET_TO_ID.set(asset, id);
  if (!ASSETS.includes(asset)) ASSETS.push(asset);

  if (!candles[asset]) candles[asset] = [];
  // v3.20.40: todo ativo descoberto dinamicamente pela IQ precisa ganhar
  // também um buffer M5. Antes apenas o M1 era inicializado aqui; como
  // candlesM5 nasceu a partir do snapshot inicial de ASSETS, pares descobertos
  // depois tinham seus candles/history de 300 s descartados silenciosamente.
  if (!candlesM5[asset]) candlesM5[asset] = [];
  if (!market[asset]) {
    market[asset] = {
      asset,
      activeId: id,
      open: false,
      payout: null,
      isOtc: asset.endsWith("-OTC"),
      updatedAt: 0,
      listedNow: false,
      listedAt: 0,
      products: {}
    };
  } else {
    market[asset].activeId = id;
    market[asset].isOtc = asset.endsWith("-OTC");
  }

  console.log(`NEXUS • active sincronizado pela IQ: ${asset} (${existingId ?? "novo"} -> ${id})`);
  return true;
}

const IQ_OPTION_PRODUCTS = ["turbo-option","binary-option","digital-option","blitz-option"];

const iqRawDiagnostics = {
  initialization:null,
  digital:null,
  blitz:null,
  commissions:{},
  lastMessages:[]
};

function compactDiagnosticValue(value, depth=0) {
  if (depth > 2) return Array.isArray(value) ? `[array:${value.length}]` : (value && typeof value === "object" ? "[object]" : value);
  if (Array.isArray(value)) return value.slice(0,3).map(v=>compactDiagnosticValue(v,depth+1));
  if (!value || typeof value !== "object") return value;
  const out={};
  for (const key of Object.keys(value).slice(0,24)) {
    const v=value[key];
    if (/ssid|token|email|password|identifier|cookie|session/i.test(key)) continue;
    out[key]=compactDiagnosticValue(v,depth+1);
  }
  return out;
}

function recordIqRawDiagnostic(kind, rootOrMsg, requestId="") {
  const payload=rootOrMsg && typeof rootOrMsg==="object" ? rootOrMsg : {};
  const rec={
    at:now(),
    requestId:String(requestId||""),
    keys:Object.keys(payload).slice(0,40),
    sample:compactDiagnosticValue(payload)
  };
  if(kind==="commission"){
    const type=String(payload?.instrument_type||payload?.instrumentType||payload?.type||requestId||"unknown").slice(0,80);
    iqRawDiagnostics.commissions[type]=rec;
  } else if (Object.hasOwn(iqRawDiagnostics,kind)) {
    iqRawDiagnostics[kind]=rec;
  }
}

function recordIqMessageEnvelope(root) {
  const rec={
    at:now(),
    name:String(root?.name||""),
    requestId:String(root?.request_id||""),
    msgKeys:root?.msg && typeof root.msg==="object" ? Object.keys(root.msg).slice(0,30) : []
  };
  iqRawDiagnostics.lastMessages.push(rec);
  if(iqRawDiagnostics.lastMessages.length>30) iqRawDiagnostics.lastMessages.splice(0,iqRawDiagnostics.lastMessages.length-30);
}

function ensureProductState(asset, instrumentType) {
  if (!asset || !market[asset]) return null;
  if (!market[asset].products || typeof market[asset].products !== "object") market[asset].products = {};
  const type = String(instrumentType || "").toLowerCase();
  if (!IQ_OPTION_PRODUCTS.includes(type)) return null;
  if (!market[asset].products[type]) {
    market[asset].products[type] = {
      instrumentType:type,
      listedNow:false,
      open:false,
      payout:null,
      metaUpdatedAt:0,
      payoutUpdatedAt:0,
      schedule:[]
    };
  }
  return market[asset].products[type];
}

function refreshMarketAggregate(asset) {
  const m = market[asset];
  if (!m) return;
  const products = Object.values(m.products || {});
  const listed = products.filter(p => p?.listedNow === true);
  const open = listed.filter(p => p?.open === true);
  const best = open
    .filter(p => Number.isFinite(Number(p?.payout)))
    .sort((a,b)=>(Number(b.payout)||0)-(Number(a.payout)||0))[0] || null;

  m.listedNow = listed.length > 0;
  m.open = open.length > 0;
  m.payout = best ? Number(best.payout) : null;
  m.metaUpdatedAt = Math.max(0, ...products.map(p=>Number(p?.metaUpdatedAt)||0));
  m.payoutUpdatedAt = Math.max(0, ...products.map(p=>Number(p?.payoutUpdatedAt)||0));
  m.listedAt = Math.max(0, ...products.filter(p=>p?.listedNow).map(p=>Number(p?.listedAt)||0));
  m.availableInstrumentTypes = open.map(p=>String(p.instrumentType));
  m.preferredInstrumentType = best?.instrumentType || open[0]?.instrumentType || null;
}

function resetProductListing(instrumentType) {
  const type=String(instrumentType||"").toLowerCase();
  for (const asset of new Set(ACTIVES.values())) {
    const p=ensureProductState(asset,type);
    if (p) p.listedNow=false;
  }
}


const USER_PREFS_FILE = path.join(DATA_DIR || ".", "nexus-user-preferences.json");
let userPreferences = {};
try {
  if (fs.existsSync(USER_PREFS_FILE)) {
    const rawPrefs = JSON.parse(fs.readFileSync(USER_PREFS_FILE, "utf8"));
    if (rawPrefs && typeof rawPrefs === "object") userPreferences = rawPrefs;
  }
} catch (err) {
  console.error("NEXUS USER PREFS load:", err.message);
}

try {
  const legacyFile=path.join(DATA_DIR,"nexus-web-user-preferences.json");
  if(fs.existsSync(legacyFile)){
    const legacy=JSON.parse(fs.readFileSync(legacyFile,"utf8"));
    for(const [uid,prefs] of Object.entries(legacy||{}))if(!Object.hasOwn(userPreferences,uid))userPreferences[uid]=normalizeUserPrefs(prefs);
  }
} catch(e){console.error("NEXUS WEB PREFS migration:",e.message);}

for (const [uid,prefs] of Object.entries(userPreferences)) {
  if (String(prefs?.marketMode || "").toUpperCase() === "BOTH") {
    userPreferences[uid] = { ...prefs, marketMode:"REGULAR" };
  }
}

function persistUserPreferences() {
  try {
    fs.mkdirSync(path.dirname(USER_PREFS_FILE), { recursive: true });
    const tmp=USER_PREFS_FILE+".tmp";
    fs.writeFileSync(tmp, JSON.stringify(userPreferences, null, 2));
    fs.renameSync(tmp,USER_PREFS_FILE);
  } catch (err) {
    console.error("NEXUS USER PREFS save:", err.message);
  }
}


const USER_HISTORY_CLEARS_FILE=path.join(DATA_DIR||".","nexus-user-history-clears.json");
let userHistoryClears={};
try{
  if(fs.existsSync(USER_HISTORY_CLEARS_FILE)){
    const raw=JSON.parse(fs.readFileSync(USER_HISTORY_CLEARS_FILE,"utf8"));
    if(raw&&typeof raw==="object")userHistoryClears=raw;
  }
}catch(err){console.error("NEXUS USER HISTORY CLEARS load:",err.message)}
function persistUserHistoryClears(){
  try{
    const tmp=USER_HISTORY_CLEARS_FILE+".tmp";
    fs.writeFileSync(tmp,JSON.stringify(userHistoryClears,null,2));
    fs.renameSync(tmp,USER_HISTORY_CLEARS_FILE);
  }catch(err){console.error("NEXUS USER HISTORY CLEARS save:",err.message)}
}
function userHistoryClearKey(date,tf,marketMode="",engineSource="CURRENT"){
  const mode=String(marketMode||"").toUpperCase();
  const source=normalizeEngineSource(engineSource);
  return `${String(date)}|${String(tf).toUpperCase()}|${mode||"ALL"}|${source}`;
}
function userHistoryClearRecord(uid,date,tf,marketMode="",engineSource="CURRENT"){
  const modern=userHistoryClears?.[uid]?.[userHistoryClearKey(date,tf,marketMode,engineSource)]||null;
  if(modern)return modern;
  // Legacy clear records belong only to CURRENT; never let them hide QUOTEX history.
  if(normalizeEngineSource(engineSource)!=="CURRENT")return null;
  const mode=String(marketMode||"").toUpperCase();
  const legacyKey=mode ? `${String(date)}|${String(tf).toUpperCase()}|${mode}` : `${String(date)}|${String(tf).toUpperCase()}`;
  return userHistoryClears?.[uid]?.[legacyKey]||null;
}
function applyUserHistoryClear(rows,uid,date,tf,marketMode="",engineSource="CURRENT"){
  if(!uid)return rows;
  const rec=userHistoryClearRecord(uid,date,tf,marketMode,engineSource);
  if(!rec)return rows;
  const cutoff=Number(rec.clearedAt||0);
  const preserved=new Set((Array.isArray(rec.preservedIds)?rec.preservedIds:[]).map(String));
  const wantedTf=String(tf||"M1").toUpperCase();
  return rows.filter(row=>{
    const rowTf=String(row?.timeframe||row?.direct?.timeframe||"M1").toUpperCase();
    if(rowTf!==wantedTf)return true;
    if(preserved.has(String(row?.id||"")))return true;
    return historyRowEpoch(row)>cutoff;
  });
}
function setUserHistoryClear(uid,date,tf,preservedIds=[],marketMode="",engineSource="CURRENT"){
  if(!userHistoryClears[uid]||typeof userHistoryClears[uid]!=="object")userHistoryClears[uid]={};
  const source=normalizeEngineSource(engineSource);
  const key=userHistoryClearKey(date,tf,marketMode,source);
  userHistoryClears[uid][key]={
    clearedAt:now(),
    marketMode:String(marketMode||"").toUpperCase()||null,
    engineSource:source,
    preservedIds:[...new Set(preservedIds.filter(Boolean).map(String))]
  };
  persistUserHistoryClears();
  return userHistoryClears[uid][key];
}

function defaultUserPrefs() {
  return { timeframe: "M1", recovery: "NONE", marketMode: "REGULAR", engineSource: "CURRENT", notifications: true };
}

function normalizeUserPrefs(input = {}, base = defaultUserPrefs()) {
  const out = { ...base };
  const tf = String(input.timeframe || "").toUpperCase();
  const rec = String(input.recovery || "").toUpperCase();
  const mode = String(input.marketMode || "").toUpperCase();
  const source = normalizeEngineSource(input.engineSource || out.engineSource);
  if (["M1","M5"].includes(tf)) out.timeframe = tf;
  if (["NONE","G1","G2"].includes(rec)) out.recovery = rec;
  if (["REGULAR","OTC"].includes(mode)) out.marketMode = mode;
  else if (mode === "BOTH") out.marketMode = "REGULAR";
  out.engineSource = source;
  // Quotex motor is OTC-only; CURRENT preserves existing REGULAR/OTC behavior.
  if (source === "QUOTEX") out.marketMode = "OTC";
  if (typeof input.notifications === "boolean") out.notifications = input.notifications;
  return out;
}

let firebaseCertCache = { expiresAt: 0, certs: {} };

function httpsGetJson(urlString) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    https.get({ hostname: url.hostname, path: url.pathname + url.search }, res => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`HTTP ${res.statusCode}`));
        try { resolve({ json: JSON.parse(data), headers: res.headers }); }
        catch (e) { reject(e); }
      });
    }).on("error", reject);
  });
}

function b64urlJson(part) {
  const normalized = String(part || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = "=".repeat((4 - normalized.length % 4) % 4);
  return JSON.parse(Buffer.from(normalized + pad, "base64").toString("utf8"));
}

async function firebasePublicCerts() {
  if (Date.now() < firebaseCertCache.expiresAt && Object.keys(firebaseCertCache.certs).length) {
    return firebaseCertCache.certs;
  }
  const result = await httpsGetJson("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com");
  let maxAge = 3600;
  const cc = String(result.headers["cache-control"] || "");
  const m = cc.match(/max-age=(\d+)/i);
  if (m) maxAge = Math.max(60, Number(m[1]) || 3600);
  firebaseCertCache = { certs: result.json || {}, expiresAt: Date.now() + maxAge * 1000 };
  return firebaseCertCache.certs;
}

async function verifyFirebaseIdToken(token) {
  const sa = readFirebaseServiceAccount();
  const projectId = String(sa?.project_id || "nexus-binary").trim();
  if (!projectId) throw new Error("firebase_project_missing");
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("invalid_token");
  const header = b64urlJson(parts[0]);
  const payload = b64urlJson(parts[1]);
  if (header.alg !== "RS256" || !header.kid) throw new Error("invalid_header");
  const nowSec = Math.floor(Date.now()/1000);
  if (payload.aud !== projectId) throw new Error("invalid_aud");
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error("invalid_iss");
  if (!payload.sub || typeof payload.sub !== "string") throw new Error("invalid_sub");
  if (Number(payload.exp || 0) <= nowSec) throw new Error("expired_token");
  if (Number(payload.iat || 0) > nowSec + 60) throw new Error("invalid_iat");

  const certs = await firebasePublicCerts();
  const cert = certs[header.kid];
  if (!cert) throw new Error("unknown_kid");
  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  const sig = parts[2].replace(/-/g, "+").replace(/_/g, "/");
  const pad = "=".repeat((4 - sig.length % 4) % 4);
  if (!verifier.verify(cert, Buffer.from(sig + pad, "base64"))) throw new Error("bad_signature");
  return payload;
}

const firebaseTokenCache=new Map();
function cachedFirebaseToken(token){
  const key=crypto.createHash("sha256").update(String(token)).digest("hex");
  const rec=firebaseTokenCache.get(key);
  if(rec&&Date.now()<Number(rec.expiresAt||0))return rec.decoded;
  if(rec)firebaseTokenCache.delete(key);
  return null;
}
function cacheFirebaseToken(token,decoded){
  const key=crypto.createHash("sha256").update(String(token)).digest("hex");
  const tokenExp=Number(decoded?.exp||0)*1000;
  firebaseTokenCache.set(key,{decoded,expiresAt:Math.min(tokenExp||Date.now()+30000,Date.now()+30000)});
  if(firebaseTokenCache.size>5000){
    const t=Date.now();for(const [k,v] of firebaseTokenCache)if(t>=Number(v.expiresAt||0))firebaseTokenCache.delete(k);
  }
}

const SESSION_REVOCATIONS_FILE=path.join(DATA_DIR||".","nexus-session-revocations.json");
let sessionRevocations={};
try{
  if(fs.existsSync(SESSION_REVOCATIONS_FILE)){
    const raw=JSON.parse(fs.readFileSync(SESSION_REVOCATIONS_FILE,"utf8"));
    if(raw&&typeof raw==="object")sessionRevocations=raw;
  }
}catch(err){console.error("NEXUS SESSION REVOCATIONS load:",err.message)}
function persistSessionRevocations(){
  try{
    const tmp=SESSION_REVOCATIONS_FILE+".tmp";
    fs.writeFileSync(tmp,JSON.stringify(sessionRevocations,null,2));
    fs.renameSync(tmp,SESSION_REVOCATIONS_FILE);
  }catch(err){console.error("NEXUS SESSION REVOCATIONS save:",err.message)}
}
function revokeSessionsForUid(uid){
  const cutoff=Math.floor(Date.now()/1000);
  sessionRevocations[String(uid||"")]=cutoff;
  persistSessionRevocations();
  return cutoff;
}
function firebaseSessionRevoked(decoded){
  const uid=String(decoded?.sub||"");
  const cutoff=Number(sessionRevocations[uid]||0);
  if(!uid||!cutoff)return false;
  const authTime=Number(decoded?.auth_time||decoded?.iat||0);
  return authTime>0&&authTime<cutoff;
}

async function requireFirebaseUser(req, res) {
  if(req.nexusUser)return req.nexusUser;
  try {
    const gate=consumeRate(req,"firebase_auth",300,60000);
    if(!gate.ok){
      securityLog("firebase_auth_rate_limit",req);
      res.status(429).json({ok:false,error:"too_many_requests"});
      return null;
    }
    const auth = String(req.headers.authorization || "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!token) {
      securityLog("firebase_token_missing",req);
      res.status(401).json({ ok:false, error:"firebase_token_required" });
      return null;
    }
    const decoded = cachedFirebaseToken(token) || await verifyFirebaseIdToken(token);
    if(!cachedFirebaseToken(token))cacheFirebaseToken(token,decoded);
    if(firebaseSessionRevoked(decoded)){
      securityLog("firebase_session_revoked",req,{uidHash:crypto.createHash("sha256").update(String(decoded.sub||"")).digest("hex").slice(0,12)});
      res.status(401).json({ok:false,error:"session_revoked"});
      return null;
    }
    req.nexusUser={uid:decoded.sub,decoded};
    return req.nexusUser;
  } catch (err) {
    securityLog("firebase_token_invalid",req,{reason:String(err?.message||"invalid").slice(0,80)});
    res.status(401).json({ ok:false, error:"invalid_firebase_token" });
    return null;
  }
}

const COMMERCIAL_ACCESS_CACHE_MS=60000;
const COMMERCIAL_ACCESS_STALE_MS=10*60*1000;
const commercialAccessCache=new Map();
const ENV_ADMIN_UIDS=new Set(String(process.env.NEXUS_ADMIN_UIDS||"").split(",").map(x=>x.trim()).filter(Boolean));

function subscriptionEndAt(doc){
  for(const key of ["endsAt","currentPeriodEnd","expiresAt","validUntil"]){
    const n=Number(doc?.[key]||0);
    if(Number.isFinite(n)&&n>0)return n;
  }
  return 0;
}
async function commercialAccessStatus(user){
  const uid=String(user?.uid||"");
  if(!uid)return {allowed:false,type:"NONE",endsAt:0};

  if(user?.decoded?.admin===true||String(user?.decoded?.role||"").toLowerCase()==="admin"||ENV_ADMIN_UIDS.has(uid)){
    return {allowed:true,type:"ADMIN",endsAt:0};
  }

  const trial=deviceTrials["uid:"+uid];
  if(Number(trial?.endsAt||0)>Date.now()){
    return {allowed:true,type:"TRIAL",startedAt:Number(trial.startedAt||0),endsAt:Number(trial.endsAt||0)};
  }

  const nowMs=Date.now(),cached=commercialAccessCache.get(uid);
  if(cached&&nowMs<Number(cached.expiresAt||0))return cached.value;

  try{
    const [adminDoc,subDoc]=await Promise.all([
      firestoreDocument("admins",uid),
      firestoreDocument("subscriptions",uid)
    ]);

    if(adminDoc?.active===true&&String(adminDoc?.role||"").toLowerCase()==="admin"){
      const value={allowed:true,type:"ADMIN",endsAt:0};
      commercialAccessCache.set(uid,{value,expiresAt:nowMs+COMMERCIAL_ACCESS_CACHE_MS,staleUntil:nowMs+COMMERCIAL_ACCESS_STALE_MS});
      return value;
    }

    const subStatus=String(subDoc?.status||"").toLowerCase();
    const activeFlag=subDoc?.active===true||["active","trialing"].includes(subStatus);
    const endsAt=subscriptionEndAt(subDoc);
    if(activeFlag&&(!endsAt||endsAt>nowMs)){
      const value={allowed:true,type:"SUBSCRIPTION",plan:String(subDoc?.plan||subDoc?.product||"PREMIUM"),endsAt};
      commercialAccessCache.set(uid,{value,expiresAt:nowMs+COMMERCIAL_ACCESS_CACHE_MS,staleUntil:nowMs+COMMERCIAL_ACCESS_STALE_MS});
      return value;
    }

    const value={
      allowed:false,
      type:trial?.trialConsumedAt||trial?.startedAt?"EXPIRED":"NONE",
      startedAt:Number(trial?.startedAt||0),
      endsAt:Number(trial?.endsAt||0),
      consumed:Boolean(trial?.trialConsumedAt||trial?.startedAt)
    };
    commercialAccessCache.set(uid,{value,expiresAt:nowMs+COMMERCIAL_ACCESS_CACHE_MS,staleUntil:nowMs+COMMERCIAL_ACCESS_STALE_MS});
    return value;
  }catch(err){
    if(cached?.value?.allowed&&nowMs<Number(cached.staleUntil||0)){
      return {...cached.value,degraded:true};
    }
    console.error("NEXUS ACCESS Firestore:",String(err?.message||err));
    return {
      allowed:false,type:trial?.trialConsumedAt||trial?.startedAt?"EXPIRED":"NONE",
      startedAt:Number(trial?.startedAt||0),endsAt:Number(trial?.endsAt||0),
      consumed:Boolean(trial?.trialConsumedAt||trial?.startedAt),degraded:true
    };
  }
}
async function requireCommercialAccess(req,res,next){
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const access=await commercialAccessStatus(user);
  req.nexusAccess=access;
  if(!access.allowed){
    securityLog("commercial_access_required",req,{uidHash:crypto.createHash("sha256").update(user.uid).digest("hex").slice(0,12),type:access.type});
    return res.status(403).json({ok:false,error:"access_required",access});
  }
  next();
}
async function requireAdminUser(req,res){
  const user=await requireFirebaseUser(req,res);if(!user)return null;
  const access=req.nexusAccess?.type==="ADMIN"?req.nexusAccess:await commercialAccessStatus(user);
  req.nexusAccess=access;
  if(String(access?.type||"").toUpperCase()!=="ADMIN"){
    securityLog("admin_access_denied",req,{uidHash:crypto.createHash("sha256").update(user.uid).digest("hex").slice(0,12)});
    res.status(403).json({ok:false,error:"admin_required"});
    return null;
  }
  return user;
}

function getUserPrefs(uid) {
  const existing = userPreferences[uid];
  if (!existing) {
    userPreferences[uid] = defaultUserPrefs();
    persistUserPreferences();
  }
  return normalizeUserPrefs(userPreferences[uid]);
}

function setUserPrefs(uid, patch) {
  // recovery e timeframe selecionados pertencem à interface. A execução mantém
  // M1 e M5 ativos em paralelo; recovery operacional continua sempre G2.
  const next = normalizeUserPrefs(patch, getUserPrefs(uid));
  userPreferences[uid] = next;

  ensurePermanentEngineProfiles();

  persistUserPreferences();
  return next;
}

let config = {
  // Motor global: sempre mantém todo o universo e todos os estágios.
  // Preferências de cada cliente ficam isoladas por Firebase UID.
  otc: true,
  marketMode: "REGULAR",
  timeframe: "M1",
  recovery: "G2",
  mg1: true
};

function normalizeMarketMode(value, otcFallback = false) {
  const raw = String(value || "").toUpperCase();
  if (["REGULAR", "OTC"].includes(raw)) return raw;
  if (raw === "BOTH") return "REGULAR";
  return "REGULAR";
}
function regularModeEnabled() {
  return currentEnginePrefs().marketMode !== "OTC";
}
function otcModeEnabled() {
  return currentEnginePrefs().marketMode !== "REGULAR";
}

let history = [];
let operation = null;
let historyResetOperationId = null;
let lastFinalizedAt = 0;
let lastScanBoundary = 0;
let latestScan = null;
let lastG1PreviewAt = 0;
let pairRecovery = {};
let lastTimedEntryAt = 0;
let queuedDirect = null;
let lastSequenceEndAt = 0;
let repeatGuard = null;

// v3.14: M1 e M5 são motores independentes e permanecem ativos ao mesmo tempo.
// As variáveis legadas abaixo continuam sendo usadas pelas funções do motor,
// mas são carregadas/salvas por contexto antes/depois de cada tick.
let activeEngineTf = null;
let activeEngineKey = null;
const engines = {
  M1: { operation: null, queuedDirect: null, lastScanBoundary: 0, latestScan: null, lastG1PreviewAt: 0, lastTimedEntryAt: 0, lastOperationHistoryRequestAt: 0, pairRecovery: {}, lastFinalizedAt: 0, lastSequenceEndAt: 0, repeatGuard: null },
  M5: { operation: null, queuedDirect: null, lastScanBoundary: 0, latestScan: null, lastG1PreviewAt: 0, lastTimedEntryAt: 0, lastOperationHistoryRequestAt: 0, pairRecovery: {}, lastFinalizedAt: 0, lastSequenceEndAt: 0, repeatGuard: null }
};

function syncActiveEngine() {
  if (!activeEngineKey || !engines[activeEngineKey]) return;
  const e = engines[activeEngineKey];
  e.operation = operation;
  e.queuedDirect = queuedDirect;
  e.lastScanBoundary = lastScanBoundary;
  e.latestScan = latestScan;
  e.lastG1PreviewAt = lastG1PreviewAt;
  e.lastTimedEntryAt = lastTimedEntryAt;
  e.lastOperationHistoryRequestAt = lastOperationHistoryRequestAt;
  e.pairRecovery = pairRecovery;
  e.lastFinalizedAt = lastFinalizedAt;
  e.lastSequenceEndAt = lastSequenceEndAt;
  e.repeatGuard = repeatGuard;
}

function enterEngine(tf) {
  syncActiveEngine();
  const key = String(tf);
  if (!engines[key]) throw new Error("unknown_engine_context");
  const e = engines[key];
  activeEngineKey = key;
  activeEngineTf = e.prefs?.timeframe || (key === "M5" ? "M5" : "M1");
  operation = e.operation;
  queuedDirect = e.queuedDirect || null;
  lastScanBoundary = Number(e.lastScanBoundary) || 0;
  latestScan = e.latestScan || null;
  lastG1PreviewAt = Number(e.lastG1PreviewAt) || 0;
  lastTimedEntryAt = Number(e.lastTimedEntryAt) || 0;
  lastOperationHistoryRequestAt = Number(e.lastOperationHistoryRequestAt) || 0;
  pairRecovery = e.pairRecovery && typeof e.pairRecovery === "object" ? e.pairRecovery : {};
  lastFinalizedAt = Number(e.lastFinalizedAt) || 0;
  lastSequenceEndAt = Number(e.lastSequenceEndAt) || 0;
  repeatGuard = e.repeatGuard && typeof e.repeatGuard === "object" ? e.repeatGuard : null;
  return key;
}

function leaveEngine() {
  syncActiveEngine();
  activeEngineTf = null;
  activeEngineKey = null;
}

function engineData(tf, prefs = null) {
  syncActiveEngine();
  if (prefs) return ensureProfileEngine({...prefs, timeframe:tf});
  const key = String(tf).toUpperCase() === "M5" ? "M5" : "M1";
  return engines[key];
}

// Accounts keep independent preferences. Identical immutable profiles share deterministic results.
function profileKey(prefs) {
  const p = normalizeUserPrefs(prefs);
  // Recovery NÃO faz parte da identidade do motor. Sem Gale/G1/G2 são apenas
  // projeções de histórico; a execução real sempre percorre até G2.
  return p.engineSource === "QUOTEX"
    ? `QUOTEX:${p.timeframe}:OTC`
    : `${p.timeframe}:${p.marketMode}`;
}
function ensureProfileEngine(prefs) {
  const p = normalizeUserPrefs(prefs), key = profileKey(p);
  if (!engines[key]) engines[key] = {
    prefs:{timeframe:p.timeframe,marketMode:p.marketMode,engineSource:p.engineSource,recovery:"G2"},
    operation:null,queuedDirect:null,latestScan:null,pairRecovery:{},
    lastScanBoundary:0,lastTimedEntryAt:0,lastG1PreviewAt:0,
    lastOperationHistoryRequestAt:0,lastFinalizedAt:0,lastSequenceEndAt:0,
    lastTickAt:0,lastScanAt:0,watchdogRecoveries:0,repeatGuard:null
  };
  // Mesmo após carregar estado antigo, a execução desse perfil é sempre G2.
  engines[key].prefs = {...(engines[key].prefs||{}),timeframe:p.timeframe,marketMode:p.marketMode,engineSource:p.engineSource,recovery:"G2"};
  if (engines[key].operation) engines[key].operation.recoveryMode = "G2";
  if (engines[key].queuedDirect) engines[key].queuedDirect.recoveryMode = "G2";
  return engines[key];
}
function currentEnginePrefs() {
  return engines[activeEngineKey]?.prefs || {
    timeframe:strategyTimeframe(),marketMode:"REGULAR",engineSource:"CURRENT",recovery:operation?.recoveryMode || "NONE"
  };
}
const PERMANENT_ENGINE_MODES = ["REGULAR","OTC"];
const PERMANENT_ENGINE_TIMEFRAMES = ["M1","M5"];

function ensurePermanentEngineProfiles() {
  const keys = new Set();
  for (const marketMode of PERMANENT_ENGINE_MODES) {
    for (const timeframe of PERMANENT_ENGINE_TIMEFRAMES) {
      const prefs = { timeframe, marketMode, engineSource:"CURRENT", recovery:"G2" };
      ensureProfileEngine(prefs);
      keys.add(profileKey(prefs));
    }
  }
  if (String(process.env.QUOTEX_ENABLED || "0") === "1") {
    for (const timeframe of PERMANENT_ENGINE_TIMEFRAMES) {
      const prefs = { timeframe, marketMode:"OTC", engineSource:"QUOTEX", recovery:"G2" };
      ensureProfileEngine(prefs);
      keys.add(profileKey(prefs));
    }
  }
  return keys;
}

function requestedEngineKeys() {
  return ensurePermanentEngineProfiles();
}
function runnableEngineKeys() {
  const keys = requestedEngineKeys();
  for (const [key,e] of Object.entries(engines)) if(e.operation || e.queuedDirect) keys.add(key);
  return [...keys];
}
function engineAcceptsNewSignals() {
  return requestedEngineKeys().has(activeEngineKey);
}
function operationId(entryAt) {
  return `OP-${activeEngineKey || strategyTimeframe()}-${entryAt}`;
}
function forEachEngineContext(callback, source = "CURRENT") {
  // Eventos de uma corretora só podem acordar motores da mesma fonte.
  // Isso impede candles/histórico da IQ de resolverem ou dispararem o motor QUOTEX.
  const wantedSource = normalizeEngineSource(source);
  for (const key of runnableEngineKeys()) {
    const prefs = engines[key]?.prefs || {};
    if (normalizeEngineSource(prefs.engineSource) !== wantedSource) continue;
    try {
      enterEngine(key);
      callback(strategyTimeframe());
    } catch (e) {
      console.error(`NEXUS ${key} event context:`, e.message);
    } finally {
      syncActiveEngine();
    }
  }
  leaveEngine();
}

let ws = null;
let ssid = "";
let connected = false;
let reconnectTimer = null;
let metaTimer = null;
let reconnectAttempt = 0;
let scanWatchdog = null;
let lastLiveCandleAt = 0;
let lastForcedReconnectAt = 0;
let lastOperationHistoryRequestAt = 0;

function now() {
  return Date.now();
}

function strategyTimeframe() {
  if (activeEngineTf) return activeEngineTf;
  const activeTf = operation?.direct?.timeframe;
  const raw = activeTf || config.timeframe || "M1";
  return String(raw).toUpperCase() === "M5" ? "M5" : "M1";
}

function strategyDuration() {
  return strategyTimeframe() === "M5" ? M5 : M1;
}

function recoveryMode() {
  // Regra operacional fixa do NEXUS: toda sequência pode recuperar até G2.
  // O seletor Sem Gale/G1/G2 existe somente para projetar o histórico.
  return "G2";
}

function recoveryAllows(stageNumber) {
  const r = recoveryMode();
  return stageNumber === 1 ? (r === "G1" || r === "G2") : stageNumber === 2 ? r === "G2" : false;
}

function normalizeEpochMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return n < 10000000000 ? n * 1000 : n;
}

function finite(v) {
  // JS converte Number(null) para 0. Para preço isso é inválido e fazia
  // CALL tender a WIN e PUT tender a LOSS. Rejeitamos valores vazios antes.
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (raw && typeof raw === "object") {
      if (raw.config && typeof raw.config === "object") {
        // Não restauramos preferências de mercado/recovery de versões antigas:
        // em multiusuário elas pertencem ao UID, não ao motor global.
        config = {
          otc: true,
          marketMode: "REGULAR",
          timeframe: "M1",
          recovery: "G2",
          mg1: true
        };
      }
      if (Array.isArray(raw.history)) history = retainHistoryRows(raw.history.map(sanitizeLegacyDraw));
      if (raw.engines && typeof raw.engines === "object") {
        // Migra perfis antigos separados por recovery para um único motor por
        // timeframe + mercado. Se houver mais de um ativo legado, preserva o
        // mais recente e impede que trocar Sem Gale/G1/G2 crie outro motor.
        const migratedProfiles = new Map();
        for (const [key,src] of Object.entries(raw.engines)) {
          const m = String(key).match(/^(M1|M5):(REGULAR|OTC)(?::(NONE|G1|G2))?$/);
          if (!m || !src || typeof src !== "object") continue;
          const p = normalizeUserPrefs(src.prefs || {timeframe:m[1],marketMode:m[2],engineSource:"CURRENT",recovery:"G2"});
          const destKey = `${p.timeframe}:${p.marketMode}`;
          const prev = migratedProfiles.get(destKey);
          const srcEntry = Number(src.operation?.direct?.entryAt || src.operation?.createdAt || 0);
          const prevEntry = Number(prev?.operation?.direct?.entryAt || prev?.operation?.createdAt || 0);
          if (!prev || srcEntry >= prevEntry) migratedProfiles.set(destKey, src);
        }
        for (const [destKey,src] of migratedProfiles) {
          const [tf,mode] = destKey.split(":");
          const base = ensureProfileEngine({timeframe:tf,marketMode:mode,recovery:"G2"});
          engines[destKey] = {...base,...src,prefs:{timeframe:tf,marketMode:mode,engineSource:"CURRENT",recovery:"G2"}};
          if (engines[destKey].operation) {
            engines[destKey].operation.recoveryMode = "G2";
            engines[destKey].operation.profileKey = destKey;
          }
          if (engines[destKey].queuedDirect) {
            engines[destKey].queuedDirect.recoveryMode = "G2";
            engines[destKey].queuedDirect.profileKey = destKey;
          }
          if (String(engines[destKey].operation?.status || "").toUpperCase() === "FINALIZED") engines[destKey].operation = null;
        }
        for (const tf of ["M1", "M5"]) {
          const src = raw.engines[tf];
          if (src && typeof src === "object") engines[tf] = { ...engines[tf], ...src };
          // v3.20.40: uma operação já FINALIZED não pode voltar do state.json
          // como se ainda estivesse ativa. Isso bloqueava o M5 em active_operation.
          if (tf === "M5" && String(engines[tf]?.operation?.status || "").toUpperCase() === "FINALIZED") {
            engines[tf].operation = null;
          }
        }
      } else if (raw.operation && typeof raw.operation === "object") {
        // Migração v3.13 -> v3.14: preserva eventual operação antiga no timeframe correto.
        const tf = String(raw.operation?.direct?.timeframe || raw.config?.timeframe || "M1").toUpperCase() === "M5" ? "M5" : "M1";
        engines[tf].operation = raw.operation;
        engines[tf].lastScanBoundary = Number(raw.lastScanBoundary) || 0;
        engines[tf].latestScan = raw.latestScan || null;
        engines[tf].lastTimedEntryAt = Number(raw.lastTimedEntryAt) || 0;
      }
      historyResetOperationId = raw.historyResetOperationId || null;
      if (!raw.engines) {
        const tf = String(raw.operation?.direct?.timeframe || raw.config?.timeframe || "M1").toUpperCase() === "M5" ? "M5" : "M1";
        engines[tf].lastFinalizedAt = Number(raw.lastFinalizedAt) || 0;
        engines[tf].pairRecovery = raw.pairRecovery && typeof raw.pairRecovery === "object" ? raw.pairRecovery : {};
        if (!engines.M1.lastTimedEntryAt && !engines.M5.lastTimedEntryAt) engines.M1.lastTimedEntryAt = Number(raw.lastTimedEntryAt) || 0;
      }
    }
  } catch {}
}

function saveState() {
  syncActiveEngine();
  const payload = {
    config,
    history: retainHistoryRows(history),
    engines,
    historyResetOperationId,
    savedAt: now()
  };
  const tmp = STATE_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  fs.renameSync(tmp, STATE_FILE);
}

loadState();
// Invariantes do motor multiusuário: nunca permitir que estado legado deixe
// OTC ou REGULAR desligados para todos os clientes.
config.otc = true;
config.marketMode = "REGULAR";
config.recovery = "G2";
config.mg1 = true;
config.timeframe = "M1";
ensurePermanentEngineProfiles();
saveState();

// Limpeza operacional solicitada em 2026-09-18:
// remove TODOS os sinais REGULAR (M1 e M5) das 18:00 até o fim de 18/09/2026.
// Executada em todo boot de forma idempotente: remove memória + arquivo diário
// e limpa operações/filas do mesmo intervalo para impedir recriação.
try {
  const cleanupDate = "2026-09-18";
  const cleanupStart = Date.parse("2026-09-18T18:00:00.000-03:00");
  const cleanupEnd = Date.parse("2026-09-18T23:59:59.999-03:00");
  const isTarget = row => {
    const ts = historyRowEpoch(row);
    const isOtc = Boolean(row?.isOtc) ||
      String(row?.market || "").toUpperCase() === "OTC" ||
      String(row?.asset || row?.direct?.asset || "").toUpperCase().endsWith("-OTC");
    return !isOtc && historyRowDateKey(row) === cleanupDate &&
      ts >= cleanupStart && ts <= cleanupEnd;
  };

  let removed = 0;
  const beforeMem = history.length;
  history = history.filter(row => !isTarget(row));
  removed += beforeMem - history.length;

  const diskRows = readDailyHistory(cleanupDate);
  const diskRemaining = diskRows.filter(row => !isTarget(row));
  removed += diskRows.length - diskRemaining.length;
  writeDailyHistory(cleanupDate, diskRemaining);

  for (const tf of ["M1","M5"]) {
    const e = engines[tf];
    for (const key of ["operation","queuedDirect"]) {
      const op = e?.[key];
      if (op && isTarget({ ...op, direct: op.direct })) e[key] = null;
    }
  }

  saveState();
  console.log(`NEXUS HISTORY PURGE VERIFIED • REGULAR 18/09 >=18:00 • removed=${removed} • remaining=${rowsForDate(cleanupDate).filter(isTarget).length}`);
} catch (e) {
  console.error("NEXUS HISTORY PURGE 18/09:", e.message);
}

// Limpeza operacional solicitada em 2026-09-16:
// remove somente o histórico do perfil M1 + Mercado (REGULAR) até 12:06,
// preservando M1 OTC, M5 e qualquer operação ainda ativa.
try {
  const cleanup = pruneHistoryProfileBefore(
    "2026-09-16",
    "M1",
    "REGULAR",
    Date.parse("2026-09-16T12:06:59.999-03:00")
  );
  if (cleanup.removed > 0) {
    console.log(`NEXUS history cleanup • ${cleanup.removed} M1 REGULAR removidos até 12:06`);
  }
} catch (e) {
  console.error("NEXUS history cleanup:", e.message);
}

// Correção pontual solicitada em 2026-09-16:
// remove apenas o M5 OTC das 14:50 que ficou PENDING/EM ANDAMENTO no histórico.
try {
  const cleanup = removeHistorySlot(
    "2026-09-16",
    "M5",
    "OTC",
    Date.parse("2026-09-16T14:50:00-03:00")
  );
  if (cleanup.removed > 0) {
    console.log(`NEXUS history cleanup • ${cleanup.removed} registro(s) M5 OTC das 14:50 removido(s)`);
  }
} catch (e) {
  console.error("NEXUS history slot cleanup:", e.message);
}

// Migração automática: tudo que ainda existe no histórico legado passa a ficar
// arquivado por dia. Depois disso cada nova operação atualiza seu arquivo diário.
try { archiveHistoryRecordsBatch(history); } catch (e) { console.error("NEXUS history migration:", e.message); }

function upsertCandleStore(store, asset, c, limit = 420) {
  const list = store[asset];
  if (!list) return;

  const i = list.findIndex(x => x.from === c.from);
  if (i >= 0 && list[i].confirmed && !c.confirmed) return;
  if (i >= 0) list[i] = c;
  else list.push(c);

  list.sort((a, b) => a.from - b.from);
  // Keep exact candles needed by an unresolved operation, even after a long outage.
  const needed = new Set();
  const pending = [operation,...Object.values(engines).flatMap(e=>[e.operation,e.queuedDirect]),...history.filter(row=>row.result==="PENDING"&&row.releasedAt)];
  for (const op of pending) for (const stage of [op?.direct,op?.g1,op?.g2]) {
    if (stage?.asset !== asset) continue;
    const duration = stage.timeframe === "M5" ? M5 : M1;
    if (duration !== c.to-c.from) continue;
    needed.add(Number(stage.entryAt)-duration);needed.add(Number(stage.entryAt));
  }
  const recent = list.slice(-limit), cutoff = recent[0]?.from || 0;
  store[asset] = [...list.filter(x=>x.from<cutoff && needed.has(Number(x.from))),...recent];
}

function upsertCandle(asset, c) {
  upsertCandleStore(candles, asset, c, 420);
}

function upsertM5Candle(asset, c) {
  // Defesa adicional: nunca descartar um candle M5 só porque o ativo entrou
  // na sessão depois do bootstrap do servidor.
  if (!candlesM5[asset]) candlesM5[asset] = [];
  upsertCandleStore(candlesM5, asset, c, 320);
}

function upsertQuotexCandle(asset, c, timeframe = "M1") {
  const store = String(timeframe).toUpperCase() === "M5" ? quotexCandlesM5 : quotexCandles;
  if (!store[asset]) store[asset] = [];
  upsertCandleStore(store, asset, c, String(timeframe).toUpperCase() === "M5" ? 320 : 420);
}

function quotexKnownAssets(timeframe = strategyTimeframe()) {
  return Object.keys(candleStoreFor("QUOTEX", timeframe));
}

function normalizeCandle(asset, row, duration = M1) {
  const from = normalizeEpochMs(row.from);
  const to = from ? from + duration : 0;

  const open = finite(row.open);
  const close = finite(row.close);
  const high = finite(row.max ?? row.high);
  const low = finite(row.min ?? row.low);

  if (!from || !to || open === null || close === null || high === null || low === null) {
    return null;
  }

  return {
    asset,
    from,
    to,
    open,
    close,
    high,
    low,
    confirmed: false,
    volume: finite(row.volume) || 0
  };
}

function emaLast(values, len) {
  if (!Array.isArray(values) || values.length < len) return null;
  const k = 2 / (len + 1);
  let e = values.slice(0, len).reduce((a, b) => a + b, 0) / len;
  for (let i = len; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
  }
  return e;
}

function emaSeries(values, len) {
  const out = Array(values.length).fill(null);
  if (values.length < len) return out;

  const k = 2 / (len + 1);
  let e = values.slice(0, len).reduce((a, b) => a + b, 0) / len;
  out[len - 1] = e;

  for (let i = len; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

function rsiLast(values, len = 14) {
  if (values.length < len + 1) return null;

  let gain = 0;
  let loss = 0;

  for (let i = values.length - len; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }

  if (loss === 0) return 100;
  const rs = gain / loss;
  return 100 - 100 / (1 + rs);
}

function macdHistLast(values) {
  if (values.length < 40) return null;

  const e12 = emaSeries(values, 12);
  const e26 = emaSeries(values, 26);
  const macd = [];

  for (let i = 0; i < values.length; i++) {
    if (e12[i] !== null && e26[i] !== null) macd.push(e12[i] - e26[i]);
  }

  if (macd.length < 10) return null;

  const sig = emaSeries(macd, 9);
  const m = macd.at(-1);
  const s = sig.at(-1);
  return m !== null && s !== null ? m - s : null;
}

function atrSeries(rows, len = 14) {
  if (rows.length < 2) return [];

  const tr = [];
  for (let i = 1; i < rows.length; i++) {
    const c = rows[i];
    const prev = rows[i - 1];
    tr.push(Math.max(
      c.high - c.low,
      Math.abs(c.high - prev.close),
      Math.abs(c.low - prev.close)
    ));
  }

  const out = Array(rows.length).fill(null);
  if (tr.length < len) return out;

  let a = tr.slice(0, len).reduce((x, y) => x + y, 0) / len;
  out[len] = a;

  for (let i = len; i < tr.length; i++) {
    a = ((a * (len - 1)) + tr[i]) / len;
    out[i + 1] = a;
  }
  return out;
}

function aggregateCandles(rows, interval) {
  const groups = new Map();
  for (const c of rows || []) {
    const key = Math.floor(Number(c.from) / interval) * interval;
    if (!Number.isFinite(key)) continue;
    let g = groups.get(key);
    if (!g) {
      g = { from: key, to: key + interval, open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close) };
      groups.set(key, g);
    } else {
      g.high = Math.max(g.high, Number(c.high));
      g.low = Math.min(g.low, Number(c.low));
      g.close = Number(c.close);
    }
  }
  return [...groups.values()].sort((a,b)=>a.from-b.from);
}

function aggregateM5(rows) {
  return aggregateCandles(rows, M5);
}

function candleBias(c) {
  if (!c) return 0;
  if (c.close > c.open) return 1;
  if (c.close < c.open) return -1;
  return 0;
}

function candleBodyRatio(c) {
  if (!c) return 0;
  const range = Math.max(Number(c.high) - Number(c.low), 1e-10);
  return Math.abs(Number(c.close) - Number(c.open)) / range;
}

function reversalGuard(rows, direction, metrics = {}) {
  const safe = {
    enabled: REVERSAL_GUARD_ENABLED,
    blocked: false,
    riskScore: 0,
    level: "SAFE",
    reasons: []
  };

  if (!REVERSAL_GUARD_ENABLED || !Array.isArray(rows) || rows.length < 6) return safe;
  if (!["CALL", "PUT"].includes(direction)) return safe;

  const last = rows.at(-1);
  const prev = rows.at(-2);
  const prev2 = rows.at(-3);
  const rsi = finite(metrics.rsi);
  const m5rsi = finite(metrics.m5rsi);
  const atr = finite(metrics.atr);
  const e9 = finite(metrics.e9);
  const mh = finite(metrics.mh);
  const prevMh = finite(metrics.prevMh);

  const wanted = direction === "CALL" ? 1 : -1;
  const opposite = -wanted;
  const reasons = [];
  let risk = 0;
  let hardBlock = false;

  const add = (points, code, hard = false) => {
    risk += points;
    reasons.push(code);
    if (hard) hardBlock = true;
  };

  const lastBias = candleBias(last);
  const prevBias = candleBias(prev);
  const prev2Bias = candleBias(prev2);
  const lastBody = candleBodyRatio(last);
  const prevBody = candleBodyRatio(prev);

  // 1) Duas velas M1 seguidas contra a direção, com corpo real relevante.
  // Esse é o caso clássico em que o M5 ainda está alinhado, mas o M1 já virou.
  if (
    lastBias === opposite &&
    prevBias === opposite &&
    (lastBody + prevBody) / 2 >= 0.34
  ) add(5, "M1_COUNTER_SEQUENCE", true);

  // 2) Perda da EMA9 + MACD contra: tendência maior pode continuar válida,
  // mas o timing imediato da entrada ficou ruim.
  if (Number.isFinite(e9) && Number.isFinite(mh)) {
    const lostFastEma = direction === "CALL" ? last.close < e9 : last.close > e9;
    const macdAgainst = direction === "CALL" ? mh <= 0 : mh >= 0;
    if (lostFastEma && macdAgainst) add(4, "FAST_TREND_BREAK");
    else if (lostFastEma) add(2, "EMA9_LOST");
  }

  // 3) MACD ainda aponta para a direção, porém perdeu força rapidamente.
  if (Number.isFinite(mh) && Number.isFinite(prevMh)) {
    const alignedNow = direction === "CALL" ? mh > 0 : mh < 0;
    const alignedPrev = direction === "CALL" ? prevMh > 0 : prevMh < 0;
    const weakening = alignedNow && alignedPrev && Math.abs(mh) < Math.abs(prevMh) * 0.58;
    if (weakening) add(1, "MOMENTUM_DECELERATION");
  }

  // 4) Rejeição por pavio no lado para onde o sinal quer continuar.
  const range = Math.max(last.high - last.low, 1e-10);
  const upperWick = (last.high - Math.max(last.open, last.close)) / range;
  const lowerWick = (Math.min(last.open, last.close) - last.low) / range;
  const rejection = direction === "CALL" ? upperWick : lowerWick;
  if (rejection >= 0.46) add(2, "REJECTION_WICK");
  else if (rejection >= 0.34) add(1, "WICK_WARNING");

  // 5) RSI extremo aumenta o risco de entrar tarde. Sozinho não bloqueia.
  const rsiExtreme = Number.isFinite(rsi) && (
    direction === "CALL" ? rsi >= 69 : rsi <= 31
  );
  const rsiNearExtreme = Number.isFinite(rsi) && (
    direction === "CALL" ? rsi >= 66 : rsi <= 34
  );
  if (rsiExtreme) add(2, "RSI_EXTREME");
  else if (rsiNearExtreme) add(1, "RSI_STRETCHED");

  if (Number.isFinite(m5rsi)) {
    const m5Extreme = direction === "CALL" ? m5rsi >= 72 : m5rsi <= 28;
    if (m5Extreme) add(1, "M5_RSI_EXTREME");
  }

  // 6) Preço muito distante da média rápida em unidades de ATR = entrada atrasada.
  let stretchAtr = 0;
  if (Number.isFinite(atr) && atr > 0 && Number.isFinite(e9)) {
    stretchAtr = Math.abs(last.close - e9) / atr;
    if (stretchAtr >= 1.55) add(3, "ATR_OVEREXTENSION");
    else if (stretchAtr >= 1.15) add(2, "ATR_STRETCH");
  }

  // 7) Sequência longa na mesma direção + esticamento/RSI: exaustão provável.
  const recent = rows.slice(-5).map(candleBias);
  let streak = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i] === wanted) streak++;
    else break;
  }
  if (streak >= 4 && (stretchAtr >= 1.15 || rsiNearExtreme)) {
    add(3, "LATE_TREND_EXHAUSTION");
  } else if (streak >= 3 && rsiExtreme) {
    add(2, "TREND_EXHAUSTION");
  }

  // Combinações fortes de exaustão + rejeição são bloqueio duro.
  if (rsiExtreme && rejection >= 0.46) {
    add(2, "EXTREME_REJECTION", true);
  }
  if (streak >= 4 && stretchAtr >= 1.55) {
    add(2, "STRETCHED_STREAK", true);
  }

  const blocked = hardBlock || risk >= REVERSAL_GUARD_BLOCK_SCORE;
  return {
    enabled: true,
    blocked,
    riskScore: risk,
    blockScore: REVERSAL_GUARD_BLOCK_SCORE,
    level: blocked ? "BLOCK" : risk >= 3 ? "WATCH" : "SAFE",
    reasons,
    stretchAtr: Number(stretchAtr.toFixed(3)),
    streak,
    lastBias: lastBias === 1 ? "BULL" : lastBias === -1 ? "BEAR" : "FLAT"
  };
}

function scoreAsset(asset, boundary, { includeLive = false, timeframe = null } = {}) {
  const tf = String(timeframe || strategyTimeframe()).toUpperCase() === "M5" ? "M5" : "M1";
  const duration = tf === "M5" ? M5 : M1;
  // M5 usa candles nativos de 300s, como no motor v6.3.4 que gerava entradas.
  // M1 continua usando exclusivamente o feed de 60s.
  const rawBase = candleRowsForEngine(asset, tf).slice(-420);
  const source = rawBase;
  const rows = source.filter(c => includeLive ? Number(c.from) < boundary : Number(c.to) <= boundary).slice(tf === "M5" ? -90 : -260);
  if (rows.length < (tf === "M5" ? 35 : 80)) return null;

  const closes = rows.map(x => x.close), last = rows.at(-1), prev = rows.at(-2);
  const e9 = emaLast(closes,9), e21=emaLast(closes,21), e50=emaLast(closes,50), e200=emaLast(closes,200);
  const rsi=rsiLast(closes,14), mh=macdHistLast(closes), prevMh=macdHistLast(closes.slice(0,-1));
  const atrs=atrSeries(rows,14), atr=atrs.at(-1), recentAtr=atrs.filter(Number.isFinite).slice(-30);
  const atrAvg=recentAtr.length?recentAtr.reduce((a,b)=>a+b,0)/recentAtr.length:null;
  const volOk=atr!==null&&atrAvg!==null?atr>=atrAvg*.62:true;
  const range=Math.max(last.high-last.low,1e-10), body=Math.abs(last.close-last.open)/range;

  const confirmInterval=tf==="M5"?M15:M5;
  const confirmRows=aggregateCandles(rawBase,confirmInterval).filter(c=>includeLive?Number(c.from)<boundary:Number(c.to)<=boundary).slice(-90);
  const cc=confirmRows.map(x=>x.close), ce9=emaLast(cc,9), ce21=emaLast(cc,21), crsi=rsiLast(cc,14);
  const confirmUp=ce9!==null&&ce21!==null&&ce9>ce21&&(crsi===null||crsi>=50);
  const confirmDown=ce9!==null&&ce21!==null&&ce9<ce21&&(crsi===null||crsi<=50);

  let call=0,put=0;
  if(e9>e21)call+=18;if(e9<e21)put+=18;
  if(e50!==null&&last.close>e50)call+=13;if(e50!==null&&last.close<e50)put+=13;
  if(e200!==null&&last.close>e200)call+=9;if(e200!==null&&last.close<e200)put+=9;
  if(rsi!==null&&rsi>=52&&rsi<=70)call+=13;if(rsi!==null&&rsi>=30&&rsi<=48)put+=13;
  if(mh!==null&&mh>0)call+=12;if(mh!==null&&mh<0)put+=12;
  if(last.close>last.open&&body>=.34)call+=8;if(last.close<last.open&&body>=.34)put+=8;
  if(last.close>prev.high)call+=8;if(last.close<prev.low)put+=8;
  if(confirmUp)call+=19;if(confirmDown)put+=19;

  const direction=call>put?"CALL":put>call?"PUT":"WAIT", confidence=Math.max(call,put), edge=Math.abs(call-put);
  const confirmOk=direction==="CALL"?confirmUp:direction==="PUT"?confirmDown:false;
  const regimeOk=atr&&e9!==null&&e21!==null?Math.abs(e9-e21)>=atr*.18:false;
  const meta=market[asset], freshnessAnchor=includeLive?Number(last.from):Number(last.to);
  const feedFresh=freshnessAnchor>0&&boundary-freshnessAnchor<=duration;
  // M1/M5 só podem gerar sinal com feed atual. Quando o REGULAR fechar e os candles pararem, ele fica bloqueado automaticamente; ao voltar a receber candles, libera sozinho.
  const fresh=feedFresh;
  const otcVolOk=meta.isOtc?(atr!==null&&atrAvg!==null?atr>=atrAvg*.72:volOk):volOk;
  const emaStackAligned=direction==="CALL"?(e9>e21&&(e50===null||e21>e50)&&(e200===null||e50===null||e50>e200)):direction==="PUT"?(e9<e21&&(e50===null||e21<e50)&&(e200===null||e50===null||e50<e200)):false;
  const regimeStrength=atr&&Number.isFinite(atr)&&atr>0?Math.abs(e9-e21)/atr:0;
  const idealRsi=direction==="CALL"?60:direction==="PUT"?40:50;
  const rsiQuality=rsi===null?0:Math.max(0,1-Math.abs(rsi-idealRsi)/22);
  const macdQuality=mh===null||!atr||atr<=0?0:Math.min(2,Math.abs(mh)/atr);
  const candleQuality=Math.min(1,body);
  const breakoutAligned=direction==="CALL"?last.close>prev.high:direction==="PUT"?last.close<prev.low:false;
  const precisionRank=(confirmOk?35:0)+(emaStackAligned?25:0)+Math.min(15,regimeStrength*10)+(rsiQuality*10)+Math.min(8,macdQuality*4)+(candleQuality*4)+(breakoutAligned?3:0);
  const reversal=reversalGuard(rows,direction,{rsi,m5rsi:crsi,atr,e9,e21,e50,mh,prevMh});

  return {asset,timeframe:tf,direction,confidence,edge,price:last.close,rsi:rsi??0,volatilityOk:otcVolOk,regimeOk:regimeOk&&confirmOk,dataFresh:fresh,open:meta.isOtc?otcMarketUsable(asset):regularMarketUsable(asset),payout:knownPayout(meta),isOtc:Boolean(meta.isOtc),trend:direction==="CALL"?"Alta":direction==="PUT"?"Baixa":"Lateral",momentum:confidence>=90?"Muito forte":confidence>=84?"Forte":"Moderado",confirm:confirmOk?`${tf==="M5"?"M15":"M5"} OK`:`${tf==="M5"?"M15":"M5"} contra`,trendAligned:Boolean(confirmOk&&emaStackAligned),regimeStrength,rsiQuality,precisionRank,reversalGuard:reversal,reversalRisk:reversal.riskScore,reversalBlocked:reversal.blocked};
}

function thresholds(o, g1 = false) {
  if (g1) {
    return o.isOtc
      ? { score: G1_SCORE_OTC, edge: G1_EDGE_OTC }
      : { score: G1_SCORE_REAL, edge: G1_EDGE_REAL };
  }

  return o.isOtc
    ? { score: MIN_SCORE_OTC, edge: MIN_EDGE_OTC }
    : { score: MIN_SCORE_REAL, edge: MIN_EDGE_REAL };
}

function eligible(o, g1 = false) {
  if (!o) return false;

  const payout = knownPayout(o);
  if (o.isOtc) {
    if (!otcModeEnabled() || o.open !== true || o.dataFresh === false) return false;
    // Não inventa payout: análise pode existir com feed vivo, mas sinal real
    // só é autorizado quando a IQ Option informou payout >= mínimo.
    if (payout === null || payout < MIN_PAYOUT) return false;
  } else {
    if (!regularModeEnabled()) return false;
    // REGULAR: somente mercado oficialmente aberto + feed recente.
    if (o.open !== true) return false;
  }
  if (!["CALL", "PUT"].includes(o.direction)) return false;
  if (o.volatilityOk === false || o.regimeOk === false || o.dataFresh === false) return false;
  if (REVERSAL_GUARD_ENABLED && o.reversalGuard?.blocked === true) return false;

  const r = Number(o.rsi);
  if (Number.isFinite(r)) {
    if (o.direction === "CALL" && !(r >= 50 && r <= 72)) return false;
    if (o.direction === "PUT" && !(r >= 28 && r <= 50)) return false;
  }

  const t = thresholds(o, g1);
  return Number(o.confidence) >= t.score && Number(o.edge) >= t.edge;
}


const PRECISION_REVERSAL_CLUES = new Set([
  "WICK_WARNING",
  "REJECTION_WICK",
  "MOMENTUM_DECELERATION",
  "EMA9_LOST",
  "ATR_STRETCH",
  "ATR_OVEREXTENSION",
  "TREND_EXHAUSTION",
  "LATE_TREND_EXHAUSTION"
]);

function precisionDirectEligible(o) {
  if (!eligible(o, false)) return false;

  const score = Number(o.confidence) || 0;
  const edge = Number(o.edge) || 0;
  const rank = Number(o.precisionRank) || 0;
  const regime = Number(o.regimeStrength) || 0;
  const risk = Number(o.reversalGuard?.riskScore) || 0;
  const reasons = Array.isArray(o.reversalGuard?.reasons) ? o.reversalGuard.reasons : [];
  const rsi = Number(o.rsi);

  if (score < (o.isOtc ? 100 : MIN_SCORE_REAL)) return false;
  if (edge < (o.isOtc ? 32 : MIN_EDGE_REAL)) return false;
  if (o.trendAligned !== true) return false;
  if (rank < (o.isOtc ? PRECISION_MIN_RANK_OTC : PRECISION_MIN_RANK_REAL)) return false;
  if (regime < PRECISION_MIN_REGIME_STRENGTH) return false;
  if (risk <= 0 || risk > PRECISION_MAX_REVERSAL_RISK) return false;
  if (!reasons.some(r => PRECISION_REVERSAL_CLUES.has(String(r)))) return false;

  // Como a entrada direta será invertida, exigimos que o movimento original
  // já esteja esticado o suficiente para justificar uma reversão, mas sem
  // chegar em uma condição caótica/bloqueada pelo Reversal Guard.
  if (Number.isFinite(rsi)) {
    if (o.direction === "CALL" && !(rsi >= 64 && rsi <= 72)) return false;
    if (o.direction === "PUT" && !(rsi >= 28 && rsi <= 36)) return false;
  } else {
    return false;
  }

  return true;
}


function compactG1Candidate(o) {
  if (!o) return null;
  return {
    asset: o.asset,
    timeframe: String(o.timeframe || strategyTimeframe()).toUpperCase(),
    direction: o.direction,
    confidence: o.confidence,
    edge: o.edge,
    payout: o.payout,
    price: o.price,
    rsi: o.rsi,
    trend: o.trend,
    momentum: o.momentum,
    confirm: o.confirm,
    reversalGuard: o.reversalGuard || null,
    isOtc: Boolean(o.isOtc),
    open: o.open === true,
    dataFresh: o.dataFresh !== false,
    volatilityOk: o.volatilityOk !== false,
    regimeOk: o.regimeOk !== false
  };
}

function g1CandidateReady(o) {
  // No G1, a reanálise existe para escolher a melhor direção naquele instante,
  // não para cancelar a recuperação. Basta haver uma leitura utilizável do ativo.
  if (!o) return false;
  const dir = String(o.direction || "").toUpperCase();
  if (!["CALL", "PUT"].includes(dir)) return false;
  if (o.open === false || o.dataFresh === false) return false;
  return true;
}

function updateG1Preview(force = false) {
  if (!operation || operation.status !== "DIRECT" || !recoveryAllows(1)) return null;

  const expiryAt = Number(operation.direct?.expiryAt || 0);
  if (!expiryAt) return null;

  const t = now();
  const remaining = expiryAt - t;
  // Depois que a vela direta fechou não atualizamos mais o preview com a
  // vela do G1 já aberta. A decisão final usa scoreAsset(..., expiryAt).
  if (remaining > G1_PREANALYSIS_WINDOW_MS || remaining < 0) {
    return operation.g1Preview || null;
  }

  if (!force && t - lastG1PreviewAt < G1_PREANALYSIS_MIN_INTERVAL_MS) {
    return operation.g1Preview || null;
  }

  lastG1PreviewAt = t;
  const live = scoreAsset(operation.asset, t, { includeLive: true });
  if (!live) return operation.g1Preview || null;

  const ready = g1CandidateReady(live);

  operation.g1Preview = {
    ...compactG1Candidate(live),
    ready,
    analyzedAt: t,
    remainingMs: remaining,
    source: "LIVE_PREANALYSIS"
  };

  return operation.g1Preview;
}

function selectImmediateG1Candidate(boundary) {
  if (!operation || !operation.asset) return null;

  const direct = operation.direct;
  const directDirection = String(direct?.direction || operation.direction || "").toUpperCase();
  if (!["CALL", "PUT"].includes(directDirection)) return null;

  // O G1 NÃO troca mais de direção. Se a leitura nova continuar apontando
  // para o mesmo lado, usamos as métricas atualizadas. Se apontar para o
  // lado oposto, ignoramos a troca e mantemos a direção da entrada direta.
  const closed = scoreAsset(operation.asset, boundary);
  if (
    closed &&
    g1CandidateReady(closed) &&
    String(closed.direction || "").toUpperCase() === directDirection
  ) {
    return {
      candidate: compactG1Candidate(closed),
      source: "FINAL_CLOSED_M1_SAME_DIRECTION",
      analyzedAt: now()
    };
  }

  const preview = operation.g1Preview;
  const previewAt = Number(preview?.analyzedAt || 0);
  if (
    previewAt > 0 &&
    now() - previewAt <= G1_PREVIEW_MAX_AGE_MS &&
    g1CandidateReady(preview) &&
    String(preview.direction || "").toUpperCase() === directDirection
  ) {
    return {
      candidate: compactG1Candidate(preview),
      source: "LIVE_PREANALYSIS_SAME_DIRECTION",
      analyzedAt: previewAt
    };
  }

  // Se a reanálise discordar ou ainda não estiver pronta, não cancela nem inverte:
  // usa imediatamente a mesma direção da entrada direta.
  return {
    candidate: compactG1Candidate(direct),
    source: "FIXED_DIRECT_DIRECTION",
    analyzedAt: now()
  };
}

function otc100Candidate(o) {
  if (!o || !o.isOtc) return false;
  if (!otcModeEnabled()) return false;
  if (o.open !== true || o.dataFresh === false) return false;
  if (!Number.isFinite(Number(o.payout)) || Number(o.payout) < MIN_PAYOUT) return false;
  if (o.dataFresh === false) return false;
  if (!["CALL", "PUT"].includes(o.direction)) return false;
  if (REVERSAL_GUARD_ENABLED && o.reversalGuard?.blocked === true) return false;

  // 100/100 significa que todos os componentes do score apontaram
  // para a mesma direção, inclusive a confirmação M5.
  return Number(o.confidence) >= 100;
}

function sortOtc100Precision(a, b) {
  return (Number(b.precisionRank) || 0) - (Number(a.precisionRank) || 0) ||
    (b.trendAligned === true ? 1 : 0) - (a.trendAligned === true ? 1 : 0) ||
    (Number(b.regimeStrength) || 0) - (Number(a.regimeStrength) || 0) ||
    (Number(b.edge) || 0) - (Number(a.edge) || 0) ||
    (Number(b.payout) || 0) - (Number(a.payout) || 0);
}

function sortOpportunities(a, b) {
  const ae = eligible(a) ? 1 : 0;
  const be = eligible(b) ? 1 : 0;

  return be - ae ||
    (Number(b.confidence) || 0) - (Number(a.confidence) || 0) ||
    (Number(b.edge) || 0) - (Number(a.edge) || 0);
}

function tradeResult(direction, entry, exit) {
  const dir = String(direction || "").toUpperCase();
  entry = finite(entry); exit = finite(exit);
  if (!["CALL","PUT"].includes(dir) || entry === null || exit === null) return null;
  if (entry === exit) return "DRAW";
  if (dir === "CALL") return exit > entry ? "WIN" : "LOSS";
  if (dir === "PUT") return exit < entry ? "WIN" : "LOSS";
  return null;
}

// Settlement requires two exact, closed candles received after their closing time.
// Merely seeing a later candle or reaching a timeout does not confirm a stale close.
function confirmedStagePrices(stage, exactOnly = false) {
  if (!stage) return null;
  const tf = String(stage.timeframe || strategyTimeframe()).toUpperCase();
  const duration = tf === "M5" ? M5 : M1;
  const entryAt = finite(stage.entryAt), expiryAt = finite(stage.expiryAt);
  if (!entryAt || expiryAt !== entryAt + duration || now() < expiryAt) return null;
  const source = normalizeEngineSource(operation?.engineSource || currentEnginePrefs().engineSource);
  const rows = candleStoreFor(source, tf)[stage.asset] || [];
  const reference = rows.find(c=>Number(c.from)===entryAt-duration && Number(c.to)===entryAt && c.confirmed===true);
  const result = rows.find(c=>Number(c.from)===entryAt && Number(c.to)===expiryAt && c.confirmed===true);

  // Preferimos os candles exatos. Para REGULAR, quando a IQ não devolve a
  // fronteira exata na recuperação, usa o último fechamento REAL confirmado
  // até a entrada e até a expiração. Isso espelha o comportamento robusto do
  // fluxo OTC sem fabricar preço nem resultado.
  const isOtc = Boolean(stage?.isOtc) || String(stage?.market || "").toUpperCase() === "OTC";
  const lastConfirmedCloseAt = cutoff => {
    const row = rows
      .filter(c => c?.confirmed === true && Number(c.to) <= cutoff && finite(c.close) !== null)
      .sort((a,b) => Number(b.to) - Number(a.to))[0];
    return row || null;
  };
  const entryCandle = reference || (!exactOnly && !isOtc ? lastConfirmedCloseAt(entryAt) : null);
  const resultCandle = result || (!exactOnly && !isOtc ? lastConfirmedCloseAt(expiryAt) : null);
  const entry = finite(entryCandle?.close), exit = finite(resultCandle?.close);
  if (entry === null || exit === null || !["CALL","PUT"].includes(String(stage.direction).toUpperCase())) return null;
  if (Number(resultCandle?.to || 0) <= Number(entryCandle?.to || 0)) return null;
  return {entry,exit,referenceFrom:Number(entryCandle?.from || entryAt-duration),resultFrom:Number(resultCandle?.from || entryAt)};
}
function waitForResultData(stage) {
  if (!operation || !stage) return false;

  const tf = String(stage.timeframe || strategyTimeframe()).toUpperCase() === "M5" ? "M5" : "M1";
  const expiryAt = Number(stage.expiryAt || 0);
  const staleAfter = tf === "M5" ? STALE_OPERATION_RELEASE_M5_MS : STALE_OPERATION_RELEASE_M1_MS;

  if (!operation.awaitingData) {
    operation.awaitingData = true;
    operation.reason = "awaiting_confirmed_candles";
    recordOperation();
  }

  // Candle ausente/atrasado nunca vira DRAW. Quando a operação já passou muito
  // do prazo seguro, preservamos o registro como PENDING e liberamos somente o
  // lock do motor. O reconciliador de histórico continua tentando confirmar o
  // resultado quando os candles exatos chegarem.
  if (expiryAt > 0 && now() >= expiryAt + staleAfter) {
    const releasedId = operation.id;
    operation.awaitingData = true;
    operation.reason = "stale_operation_released_pending_reconciliation";
    operation.releasedAt = now();
    recordOperation();

    if (tf === "M5") {
      lastSequenceEndAt = Math.max(Number(lastSequenceEndAt) || 0, expiryAt);
    }

    // Se o par não entregou dados suficientes nem para liquidar a operação,
    // não o seleciona repetidamente com o mesmo snapshot antigo. O repeatGuard
    // só o libera quando chegar um candle confirmado posterior à expiração.
    repeatGuard = {
      asset: stage.asset,
      direction: String(stage.direction || operation.direction || "").toUpperCase(),
      sequenceEndAt: expiryAt,
      finalizedAt: now(),
      result: "NO_RESULT"
    };

    operation = null;
    lastG1PreviewAt = 0;
    lastOperationHistoryRequestAt = 0;
    saveState();
    console.warn(`NEXUS ${tf} • operação órfã liberada sem fabricar resultado: ${releasedId}`);
    return true;
  }

  return false;
}

function retainHistoryRows(rows) {
  const pending = rows.filter(row => row.result === "PENDING" && row.releasedAt && row.reason !== 'recovery_not_executed');
  const ids = new Set(pending.map(row => row.id));
  return [...pending,...rows.filter(row => !ids.has(row.id)).slice(0,HISTORY_RETENTION)]
    .sort((a,b) => historyRowEpoch(b)-historyRowEpoch(a));
}

function recordOperationObject(op, { honorHistoryReset = false } = {}) {
  if (!op) return;

  const suppressPending =
    honorHistoryReset &&
    historyResetOperationId &&
    op.id === historyResetOperationId &&
    !op.finalResult &&
    op.status !== "FINALIZED";

  if (suppressPending) {
    saveState();
    return;
  }

  const rec = {
    id: op.id,
    profileKey:op.profileKey || null,
    engineSource: normalizeEngineSource(op.engineSource || (String(op.profileKey || "").startsWith("QUOTEX:") ? "QUOTEX" : "CURRENT")),
    reason:op.reason || null,
    awaitingData:op.awaitingData || false,
    releasedAt:op.releasedAt || null,
    updatedAt:now(),
    asset: op.asset,
    direction: op.direction,
    market: op.market,
    isOtc: op.isOtc,
    payout: op.payout,
    timeframe: op.direct?.timeframe || strategyTimeframe(),
    recoveryMode: op.recoveryMode || recoveryMode(),
    status: op.status,
    result: op.finalResult || "PENDING",
    direct: op.direct,
    g1: op.g1 || null,
    g2: op.g2 || null,
    createdAt: op.createdAt,
    finalizedAt: op.finalizedAt || null
  };

  const i = history.findIndex(x => x.id === rec.id);
  if (i >= 0) history[i] = rec;
  else history.unshift(rec);

  if (
    honorHistoryReset &&
    historyResetOperationId &&
    op.id === historyResetOperationId &&
    (op.finalResult || op.status === "FINALIZED")
  ) {
    historyResetOperationId = null;
  }

  history = retainHistoryRows(history);
  archiveHistoryRecord(rec);
  saveState();
}

function recordOperation() {
  recordOperationObject(operation, { honorHistoryReset: true });
}

function invertDirection(direction) {
  const d = String(direction || "").toUpperCase();
  if (d === "CALL") return "PUT";
  if (d === "PUT") return "CALL";
  return d;
}

function directInverseCandidate(o) {
  if (!o) return null;
  const direction = invertDirection(o.direction);
  if (!["CALL", "PUT"].includes(direction)) return null;

  return {
    ...o,
    direction,
    // O score continua sendo a força do setup que passou pelos filtros.
    // A execução direta usa o lado oposto, conforme a estratégia Direct Inverse.
    trend: o.trend === "Alta" ? "Contra alta" : o.trend === "Baixa" ? "Contra baixa" : "Contrária",
    confirm: "INVERSÃO DIRETA",
    reversalGuard: null,
    reversalRisk: 0,
    reversalBlocked: false,
    executionMode: "DIRECT_INVERSE"
  };
}

function recentPendingRowsForActiveProfile() {
  if (!activeEngineKey) return [];
  const tf = strategyTimeframe();
  const maxAge = tf === "M5" ? 30 * M1 : 12 * M1;
  const cutoff = now() - maxAge;
  return history
    .filter(row =>
      row &&
      String(row.profileKey || "") === String(activeEngineKey) &&
      !row.releasedAt &&
      String(row.result || "PENDING").toUpperCase() === "PENDING" &&
      !["FINALIZED","CANCELLED"].includes(String(row.status || "").toUpperCase()) &&
      Number(row.createdAt || row.direct?.generatedAt || row.direct?.entryAt || 0) >= cutoff &&
      row.direct
    )
    .sort((a,b)=>Number(a.direct?.entryAt||a.createdAt||0)-Number(b.direct?.entryAt||b.createdAt||0));
}

function cancelOverlappingPendingRecord(op, keepId) {
  if (!op?.id || String(op.id) === String(keepId)) return false;
  const cancelled = {
    ...op,
    status: "CANCELLED",
    finalResult: "VOID",
    finalizedAt: now(),
    awaitingData: false,
    reason: "overlapping_sequence_cancelled"
  };
  recordOperationObject(cancelled);
  return true;
}

function restorePendingOperationForActiveProfile() {
  const rows = recentPendingRowsForActiveProfile();
  if (!rows.length) return Boolean(operation);

  // A sequência mais antiga ainda PENDING é a autoridade. Um DIRECT posterior
  // criado antes de ela finalizar é inválido e não pode tomar o lugar dela.
  const row = rows[0];
  const keepId = String(row.id);

  if (operation && String(operation.id) !== keepId) {
    const currentEntry = Number(operation.direct?.entryAt || operation.createdAt || 0);
    const keepEntry = Number(row.direct?.entryAt || row.createdAt || 0);
    if (!keepEntry || (currentEntry && currentEntry <= keepEntry)) return true;
    cancelOverlappingPendingRecord(operation, keepId);
    operation = null;
  }

  // Remove do histórico qualquer segundo PENDING recente que tenha nascido
  // enquanto a sequência escolhida ainda estava aberta.
  for (const extra of rows.slice(1)) {
    cancelOverlappingPendingRecord({
      ...extra,
      finalResult: null
    }, keepId);
  }

  if (operation && String(operation.id) === keepId) return true;

  operation = {
    id: row.id,
    profileKey: row.profileKey || activeEngineKey,
    engineSource: normalizeEngineSource(row.engineSource || (String(row.profileKey || "").startsWith("QUOTEX:") ? "QUOTEX" : "CURRENT")),
    status: String(row.status || "DIRECT").toUpperCase(),
    asset: row.asset,
    direction: row.direction,
    market: row.market,
    isOtc: Boolean(row.isOtc),
    payout: row.payout,
    recoveryMode: row.recoveryMode || currentEnginePrefs().recovery,
    createdAt: row.createdAt || now(),
    direct: row.direct,
    g1: row.g1 || null,
    g2: row.g2 || null,
    finalResult: null,
    awaitingData: Boolean(row.awaitingData),
    reason: row.reason || null,
    waitG1Since: row.waitG1Since || row.direct?.expiryAt || null,
    waitG2Since: row.waitG2Since || row.g1?.expiryAt || null
  };
  saveState();
  console.warn(`NEXUS ${strategyTimeframe()} • sequência PENDING restaurada e exclusividade aplicada: ${operation.id}`);
  return true;
}

function buildDirectOperation(scan, o) {
  const id = operationId(scan.entryAt);
  return {
    id,
    profileKey:activeEngineKey,
    engineSource: currentEnginePrefs().engineSource,
    status: "DIRECT",
    asset: o.asset,
    direction: o.direction,
    market: o.isOtc ? "OTC" : "REGULAR",
    isOtc: Boolean(o.isOtc),
    payout: o.payout,
    recoveryMode: recoveryMode(),
    createdAt: now(),
    direct: {
      id: `${id}-D`,
      stage: "DIRECT",
      asset: o.asset,
      direction: o.direction,
      timeframe: strategyTimeframe(),
      confidence: o.confidence,
      edge: o.edge,
      payout: o.payout,
      price: o.price,
      rsi: o.rsi,
      trend: o.trend,
      momentum: o.momentum,
      confirm: o.confirm,
      reversalGuard: o.reversalGuard || null,
      isOtc: Boolean(o.isOtc),
      generatedAt: scan.generatedAt,
      entryAt: scan.entryAt,
      expiryAt: scan.entryAt + strategyDuration(),
      entryPrice: null,
      exitPrice: null,
      result: "PENDING"
    },
    g1: null,
    g2: null,
    finalResult: null
  };
}

function startDirect(scan, o) {
  // Uma sequência precisa terminar por completo antes de nascer outro DIRECT.
  // Se o estado ativo tiver se perdido, restaura o PENDING recente do mesmo
  // perfil em vez de sobrescrevê-lo com um novo sinal.
  restorePendingOperationForActiveProfile();
  if (operation || queuedDirect) return false;
  if (!engineAcceptsNewSignals() || !executionMarketAllowed(o)) return false;
  if (!repeatGuardAllows(o, Number(scan.generatedAt || now()))) return false;

  const expectedId = operationId(scan.entryAt);
  if (history.some(row => String(row?.id || "") === String(expectedId))) {
    console.warn(`NEXUS ${strategyTimeframe()} • DIRECT duplicado bloqueado: ${expectedId}`);
    return false;
  }
  lastG1PreviewAt = 0;
  operation = buildDirectOperation(scan, o);
  recordOperation();
  void sendNexusPush("ENTRY", operation.asset, operation.direction, operation.direct.entryAt, operation.direct.timeframe);
  if (currentEnginePrefs().engineSource !== "QUOTEX") {
    void sendNexusBotSignal("ENTRY", operation.asset, operation.direction, operation.direct.entryAt, operation.direct.timeframe, operation.direct.id);
  }
  console.log("NEXUS SIGNAL", operation.asset, operation.direction, operation.payout + "%");
  return true;
}

function queueNextDirect(scan, o) {
  restorePendingOperationForActiveProfile();
  if (operation || queuedDirect) return false;
  if (!engineAcceptsNewSignals() || !executionMarketAllowed(o)) return false;
  if (!repeatGuardAllows(o, Number(scan.generatedAt || now()))) return false;
  if (strategyTimeframe() !== "M5") return false;
  const id = operationId(scan.entryAt);
  if (queuedDirect?.id === id) return true;
  if (history.some(row => String(row?.id || "") === id)) return true;

  queuedDirect = buildDirectOperation(scan, o);
  recordOperationObject(queuedDirect);
  lastTimedEntryAt = scan.entryAt;
  void sendNexusPush("ENTRY", queuedDirect.asset, queuedDirect.direction, queuedDirect.direct.entryAt, queuedDirect.direct.timeframe);
  if (currentEnginePrefs().engineSource !== "QUOTEX") {
    void sendNexusBotSignal("ENTRY", queuedDirect.asset, queuedDirect.direction, queuedDirect.direct.entryAt, queuedDirect.direct.timeframe, queuedDirect.direct.id);
  }
  console.log("NEXUS M5 QUEUED DIRECT", queuedDirect.asset, queuedDirect.direction, new Date(scan.entryAt).toISOString());
  saveState();
  return true;
}

function activateQueuedDirectIfFree() {
  if (strategyTimeframe() !== "M5" || operation || !queuedDirect) return false;
  operation = queuedDirect;
  queuedDirect = null;
  recordOperation();
  saveState();
  console.log("NEXUS M5 QUEUED DIRECT ATIVADO", operation.asset, new Date(operation.direct?.entryAt || 0).toISOString());
  return true;
}

function startG1(scan, o, decisionMeta = {}) {
  if (!operation || operation.status !== "WAIT_G1") return;
  if (!o || !recoveryAllows(1) || !executionMarketAllowed(o)) return;

  // G1 é SEMPRE a vela imediatamente seguinte à entrada direta.
  // Ex.: direto 16:05 -> fecha 16:06 -> G1 entra 16:06 e fecha 16:07.
  const g1EntryAt = Number(operation.waitG1Since || operation.direct?.expiryAt || scan.generatedAt);
  const selectedDirection = String(operation.direct?.direction || operation.direction || "").toUpperCase();

  operation.status = "MG1";
  operation.g1 = {
    id: `${operation.id}-G1`,
    stage: "MG1",
    asset: operation.asset,
    direction: selectedDirection,
    decisionSource: decisionMeta.source || "FIXED_DIRECT_DIRECTION",
    decisionAt: Number(decisionMeta.analyzedAt || scan.generatedAt || now()),
    decisionLatencyMs: Math.max(0, now() - g1EntryAt),
    timeframe: strategyTimeframe(),
    confidence: o.confidence,
    edge: o.edge,
    payout: o.payout,
    price: o.price,
    rsi: o.rsi,
    trend: o.trend,
    momentum: o.momentum,
    confirm: o.confirm,
    reversalGuard: o.reversalGuard || null,
    isOtc: Boolean(o.isOtc),
    generatedAt: scan.generatedAt,
    entryAt: g1EntryAt,
    expiryAt: g1EntryAt + strategyDuration(),
    entryPrice: null,
    exitPrice: null,
    result: "PENDING"
  };

  recordOperation();
  void sendNexusPush("G1", operation.asset, selectedDirection, operation.g1.entryAt, operation.g1.timeframe);
  console.log(
    "NEXUS G1",
    operation.asset,
    selectedDirection,
    new Date(g1EntryAt).toISOString()
  );
}

function startG2(scan, o, decisionMeta = {}) {
  if (!operation || operation.status !== "WAIT_G2") return;
  if (!o || !recoveryAllows(2) || !executionMarketAllowed(o)) return;
  const g2EntryAt = Number(operation.waitG2Since || operation.g1?.expiryAt || scan.generatedAt);
  const selectedDirection = String(operation.direct?.direction || operation.direction || "").toUpperCase();
  operation.status = "MG2";
  operation.g2 = {
    id:`${operation.id}-G2`,stage:"MG2",asset:operation.asset,direction:selectedDirection,
    decisionSource:decisionMeta.source||"FIXED_DIRECT_DIRECTION",decisionAt:Number(decisionMeta.analyzedAt||scan.generatedAt||now()),decisionLatencyMs:Math.max(0,now()-g2EntryAt),
    timeframe:strategyTimeframe(),confidence:o.confidence,edge:o.edge,payout:o.payout,price:o.price,rsi:o.rsi,trend:o.trend,momentum:o.momentum,confirm:o.confirm,
    reversalGuard:o.reversalGuard||null,isOtc:Boolean(o.isOtc),generatedAt:scan.generatedAt,entryAt:g2EntryAt,expiryAt:g2EntryAt+strategyDuration(),entryPrice:null,exitPrice:null,result:"PENDING"
  };
  recordOperation();
  void sendNexusPush("G2", operation.asset, selectedDirection, operation.g2.entryAt, operation.g2.timeframe);
  console.log("NEXUS G2", operation.asset, selectedDirection, new Date(g2EntryAt).toISOString());
}

function finalize(result, reason = null) {
  if (!operation) return;
  if (result === "DRAW") {
    const stage = operation.g2 || operation.g1 || operation.direct;
    const prices = confirmedStagePrices(stage);
    if (!prices || prices.entry !== prices.exit) return waitForResultData(stage);
  }
  operation.awaitingData = false;
  operation.status = "FINALIZED";
  operation.finalResult = result;
  operation.finalizedAt = now();
  operation.reason = reason || null;

  lastFinalizedAt = operation.finalizedAt;
  // M5 agenda o próximo DIRECT a partir do FIM REAL da sequência.
  // Usa o horário de fechamento da última etapa executada, não o instante
  // (alguns segundos depois) em que o servidor conseguiu confirmar o resultado.
  if (strategyTimeframe() === "M5") {
    const lastStage = operation.g2 || operation.g1 || operation.direct;
    lastSequenceEndAt = Number(lastStage?.resultTimestamp || lastStage?.expiryAt || operation.finalizedAt) || operation.finalizedAt;
  }
  recordOperation();

  const finishedAsset = operation.asset;
  const finishedDirection = operation.direction;
  const finishedTf = operation.direct?.timeframe || strategyTimeframe();
  const finishedEntryAt = operation.direct?.entryAt || operation.createdAt || now();
  const finishedStage = operation.g2 || operation.g1 || operation.direct;
  repeatGuard = {
    asset: finishedAsset,
    direction: String(finishedDirection || finishedStage?.direction || "").toUpperCase(),
    sequenceEndAt: Number(finishedStage?.resultTimestamp || finishedStage?.expiryAt || operation.finalizedAt) || operation.finalizedAt,
    finalizedAt: operation.finalizedAt,
    result: String(result || "")
  };
  console.log("NEXUS RESULT", finishedAsset, result);
  if (currentEnginePrefs().engineSource !== "QUOTEX") {
    void sendNexusBotResult(operation.id, result, finishedAsset, finishedTf);
  }
  void sendNexusWebPush(
    "RESULT",
    finishedAsset,
    finishedDirection,
    finishedEntryAt,
    finishedTf,
    result,
    String(currentEnginePrefs().marketMode || "REGULAR").toUpperCase(),
    String(activeEngineKey || ""),
    normalizeEngineSource(currentEnginePrefs().engineSource)
  );
  if (result === "LOSS") quarantinePair(finishedAsset, reason || "final_loss");

  operation = null;
  lastG1PreviewAt = 0;
  saveState();
}

function resolveOperation() {
  if (!operation) return false;
  if (!["DIRECT", "MG1", "MG2"].includes(operation.status)) return false;

  const stage = operation.status === "MG2" ? operation.g2 : operation.status === "MG1" ? operation.g1 : operation.direct;
  if (!stage) return false;

  const entryAt = Number(stage.entryAt);
  const expiryAt = Number(stage.expiryAt);
  const stageTf = String(stage.timeframe || strategyTimeframe()).toUpperCase();
  const rows = candleRowsForEngine(stage.asset, stageTf);

  // REGRA DE RESULTADO DO NEXUS:
  // 1) preço de referência = fechamento da vela que TERMINOU no horário da entrada;
  // 2) preço final = fechamento da vela seguinte, que TERMINOU no expiryAt;
  // 3) CALL ganha se final > referência; PUT ganha se final < referência; igual = DRAW.
  //
  // Ex.: entrada 15:11 no M1:
  // referência = close da vela 15:10 -> 15:11
  // final      = close da vela 15:11 -> 15:12

  // REGRA EXATA PELO HORÁRIO DE ABERTURA:
  // entrada 16:21:
  // referência = CLOSE do candle 16:20 (from = 16:20)
  // resultado   = CLOSE do candle 16:21 (from = 16:21)
  //
  // Isso elimina qualquer ambiguidade do campo "to" do websocket.
  const duration = String(stage.timeframe || strategyTimeframe()).toUpperCase() === "M5" ? M5 : M1;
  const referenceFrom = entryAt - duration;
  const resultFrom = entryAt;

  const referenceCandle = rows.find(c => Number(c.from) === referenceFrom) || null;
  const resultCandle = rows.find(c => Number(c.from) === resultFrom) || null;

  if (referenceCandle) {
    const referenceClose = finite(referenceCandle.close);
    if (referenceClose !== null && finite(stage.entryPrice) !== referenceClose) {
      stage.entryPrice = referenceClose;
      stage.referenceCandleFrom = referenceFrom;
      stage.referenceCandleTo = entryAt;
      recordOperation();
    }
  }

  // Para a entrada direta com G1 habilitado, não esperamos os 4 s tradicionais:
  // assim que a próxima vela aparece no websocket, a vela anterior está fechada
  // e podemos decidir o G1 com latência muito menor.
  if (!referenceCandle || !resultCandle) return false;
  const confirmed = confirmedStagePrices(stage);
  if (!confirmed) return false;

  const nextCandleStarted = rows.some(c => Number(c.from) >= expiryAt);
  const fastDirectSettlement =
    operation.status === "DIRECT" &&
    recoveryAllows(1) &&
    now() >= expiryAt &&
    nextCandleStarted;

  if (!fastDirectSettlement && now() < expiryAt + RESULT_SETTLE_DELAY_MS) return false;

  // Para decidir WIN/LOSS, lê novamente os closes dos candles corretos.
  // Não reutiliza referência antiga/salva se o histórico foi atualizado.
  const {entry,exit} = confirmed;

  if (entry === null || exit === null) return false;

  operation.awaitingData = false;
  stage.entryPrice = entry;
  stage.referencePrice = entry;
  stage.finalPrice = exit;
  stage.priceDelta = exit - entry;
  stage.resultRule = `${String(stage.timeframe||strategyTimeframe()).toUpperCase()}_FROM_PREVIOUS_CLOSE_VS_ENTRY_CANDLE_CLOSE`;
  stage.referenceCandleFrom = referenceFrom;
  stage.referenceCandleTo = entryAt;
  stage.resultCandleFrom = resultFrom;
  stage.resultCandleTo = expiryAt;

  const r = tradeResult(stage.direction, entry, exit);
  stage.entryPrice = entry;
  stage.exitPrice = exit;
  stage.result = r;
  stage.resultTimestamp = expiryAt;

  if (operation.status === "DIRECT") {
    operation.direct = stage;

    if (r === "WIN") {
      finalize("WIN_DIRECT");
      return true;
    }

    if (r === "DRAW") {
      finalize("DRAW");
      return true;
    }

    if (recoveryAllows(1)) {
      const g1EntryAt = Number(stage.expiryAt);

      operation.status = "WAIT_G1";
      operation.waitG1Since = g1EntryAt;
      recordOperation();

      // A validação já vinha sendo preparada nos segundos finais. No fechamento,
      // usamos métricas recentes somente se confirmarem a MESMA direção.
      // Nunca trocamos CALL/PUT no G1.
      const decision = selectImmediateG1Candidate(g1EntryAt);

      if (decision?.candidate) {
        startG1(
          {
            ...(latestScan || {}),
            generatedAt: now(),
            entryAt: g1EntryAt
          },
          decision.candidate,
          decision
        );

        latestScan = {
          ...(latestScan || {}),
          event: "scan",
          scannerId: "NEXUS-CLOUD-v3.14-STRATEGY-PROFILES-G2-PUSH-ICON",
          timeframe: strategyTimeframe(),
          generatedAt: now(),
          entryAt: g1EntryAt,
          signalAccepted: true,
          best: decision.candidate,
          selectionMode: "G1_FIXED_DIRECTION_FAST_VALIDATION",
          signalRejectedReason: null
        };
        return true;
      }

      // Segurança extrema: em condições normais selectImmediateG1Candidate() já
      // devolve a direção original como fallback. Se ainda assim não houver candidato,
      // mantém a operação aguardando a próxima atualização em vez de transformar em LOSS.
      operation.status = "WAIT_G1";
      recordOperation();
      return false;
    }

    finalize("LOSS", "g1_disabled");
    return true;
  }

  if (operation.status === "MG1") {
    operation.g1 = stage;
    if (r === "WIN") { finalize("WIN_G1"); return true; }
    if (r === "DRAW") { finalize("DRAW","g1_draw"); return true; }
    if (recoveryAllows(2)) {
      const g2EntryAt=Number(stage.expiryAt);
      operation.status="WAIT_G2"; operation.waitG2Since=g2EntryAt; recordOperation();
      const decision=selectImmediateG1Candidate(g2EntryAt);
      if(decision?.candidate){
        startG2({...(latestScan||{}),generatedAt:now(),entryAt:g2EntryAt},decision.candidate,decision);
        latestScan={...(latestScan||{}),timeframe:strategyTimeframe(),generatedAt:now(),entryAt:g2EntryAt,signalAccepted:true,best:decision.candidate,selectionMode:"G2_FIXED_DIRECTION_FAST_VALIDATION",signalRejectedReason:null};
        return true;
      }
      return false;
    }
    finalize("LOSS","g1_loss"); return true;
  }
  operation.g2=stage;
  if(r==="WIN")finalize("WIN_G2"); else if(r==="DRAW")finalize("DRAW","g2_draw"); else finalize("LOSS","g2_loss");
  return true;
}


function pairIsQuarantined(asset) {
  const state = pairRecovery?.[asset];
  if (!state?.blocked) return false;

  // v3.20.40: no M5 o bloqueio é exclusivamente temporal. Depois de 45 min
  // o par volta automaticamente ao universo de seleção.
  if (activeEngineTf === "M5" || String(state.timeframe || "").toUpperCase() === "M5") {
    let blockedUntil = Number(state.blockedUntil) || 0;
    if (!blockedUntil) {
      blockedUntil = (Number(state.since) || now()) + M5_LOSS_COOLDOWN_MS;
      state.blockedUntil = blockedUntil;
      state.timeframe = "M5";
      state.pending = null;
    }
    if (now() >= blockedUntil) {
      delete pairRecovery[asset];
      saveState();
      return false;
    }
    return true;
  }

  // M1 preserva a proteção anterior baseada em WINs virtuais.
  return true;
}

function quarantinePair(asset, reason = "loss") {
  if (!asset) return;
  const previous = pairRecovery[asset] || {};
  const isM5 = activeEngineTf === "M5" || String(previous.timeframe || "").toUpperCase() === "M5";
  const since = now();

  pairRecovery[asset] = {
    blocked: true,
    timeframe: isM5 ? "M5" : "M1",
    since,
    blockedUntil: isM5 ? since + M5_LOSS_COOLDOWN_MS : 0,
    winStreak: 0,
    pending: null,
    lastTestEntryAt: Number(previous.lastTestEntryAt) || 0,
    lastVirtualResult: "LOSS",
    reason
  };

  if (isM5) {
    console.log(`NEXUS • M5 ${asset} em quarentena após LOSS por 45 minutos.`);
  } else {
    console.log(`NEXUS • ${asset} em quarentena após LOSS; precisa de ${RECOVERY_WINS_REQUIRED} WIN virtuais seguidos.`);
  }
  saveState();
}

function releasePair(asset) {
  if (!pairRecovery[asset]) return;
  const isM5 = String(pairRecovery[asset]?.timeframe || "").toUpperCase() === "M5";
  console.log(isM5
    ? `NEXUS • M5 ${asset} liberado após quarentena de 45 minutos.`
    : `NEXUS • ${asset} liberado após ${RECOVERY_WINS_REQUIRED} WIN virtuais consecutivos.`);
  delete pairRecovery[asset];
}

function candidateDirectionFallback(asset, boundary) {
  const rows = (candles[asset] || [])
    .filter(c => Number(c.to) <= boundary)
    .slice(-3);
  if (rows.length < 2) return "CALL";
  const last = rows.at(-1);
  const prev = rows.at(-2);
  if (Number(last.close) > Number(prev.close)) return "CALL";
  if (Number(last.close) < Number(prev.close)) return "PUT";
  return Number(last.close) >= Number(last.open) ? "CALL" : "PUT";
}

function timedCandidate(asset, boundary) {
  const raw = scoreAsset(asset, boundary);
  if (!raw) return null;
  const direction = ["CALL", "PUT"].includes(String(raw.direction || "").toUpperCase())
    ? String(raw.direction).toUpperCase()
    : candidateDirectionFallback(asset, boundary);
  return {
    ...raw,
    direction,
    trend: direction === "CALL" ? "Alta" : "Baixa",
    executionMode: strategyTimeframe() === "M5" ? "M5_DYNAMIC_CYCLE" : "TIMED_3_MIN"
  };
}


function otcRecentPairQuality(o) {
  if (!o?.isOtc || !o.asset) return 0;
  const tf = String(o.timeframe || strategyTimeframe()).toUpperCase();
  const asset = String(o.asset);
  const rows = history
    .filter(row =>
      String(row?.asset || row?.direct?.asset || "") === asset &&
      String(row?.direct?.timeframe || row?.timeframe || "M1").toUpperCase() === tf &&
      String(row?.finalResult || "").toUpperCase() !== "" &&
      String(row?.finalResult || "").toUpperCase() !== "PENDING" &&
      (row?.direct?.isOtc === true || String(row?.asset || row?.direct?.asset || "").toUpperCase().endsWith("-OTC"))
    )
    .sort((a,b) => Number(b?.finalizedAt || b?.createdAt || 0) - Number(a?.finalizedAt || a?.createdAt || 0))
    .slice(0, 8);

  if (!rows.length) return 0;

  let score = 0;
  let lossStreak = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = String(rows[i]?.finalResult || "").toUpperCase();
    const weight = Math.max(0.35, 1 - i * 0.09);
    if (r === "WIN_DIRECT") score += 7 * weight;
    else if (r === "WIN_G1") score += 4 * weight;
    else if (r === "WIN_G2") score -= 2 * weight;
    else if (r === "LOSS") score -= 8 * weight;
    if (i === lossStreak && r === "LOSS") lossStreak++;
  }
  // Sequências recentes de LOSS recebem penalidade extra no ranking, mas
  // nunca bloqueiam o motor: se for a melhor opção disponível, ainda pode sair.
  score -= lossStreak * 4;
  return Math.max(-24, Math.min(24, score));
}

function sortTimedCandidates(a, b) {
  // A análise não bloqueia a emissão. Ela apenas escolhe o melhor candidato
  // disponível naquele slot de 3 minutos. Primeiro prioriza leitura mais limpa;
  // se todos estiverem ruins, ainda assim escolhe o melhor deles.
  const aSafe = a.reversalBlocked === true ? 0 : 1;
  const bSafe = b.reversalBlocked === true ? 0 : 1;
  const aFresh = a.dataFresh === false ? 0 : 1;
  const bFresh = b.dataFresh === false ? 0 : 1;
  const aRegime = a.regimeOk === false ? 0 : 1;
  const bRegime = b.regimeOk === false ? 0 : 1;

  // OTC: melhora apenas o ranking, sem criar trava mínima.
  // O objetivo é favorecer setups mais limpos para aumentar a chance de
  // encerrar no DIRECT/G1, sem repetir o problema de deixar o motor sem sinais.
  // REGULAR/Mercado continua exatamente com a ordenação anterior.
  if (a.isOtc === true && b.isOtc === true) {
    const otcQuality = o =>
      (o.trendAligned === true ? 18 : 0) +
      (o.regimeOk !== false ? 10 : 0) +
      (o.reversalBlocked !== true ? 10 : 0) +
      Math.min(24, (Number(o.precisionRank) || 0) * 0.24) +
      Math.min(18, (Number(o.confidence) || 0) * 0.18) +
      Math.min(12, (Number(o.edge) || 0) * 0.30) +
      Math.min(8, (Number(o.regimeStrength) || 0) * 5) -
      Math.min(12, (Number(o.reversalRisk) || 0) * 2) +
      otcRecentPairQuality(o);
    const qualityDiff = otcQuality(b) - otcQuality(a);
    if (Math.abs(qualityDiff) > 0.0001) return qualityDiff;
  }

  return bSafe - aSafe ||
    bFresh - aFresh ||
    bRegime - aRegime ||
    (b.trendAligned === true ? 1 : 0) - (a.trendAligned === true ? 1 : 0) ||
    (Number(b.precisionRank) || 0) - (Number(a.precisionRank) || 0) ||
    (Number(b.confidence) || 0) - (Number(a.confidence) || 0) ||
    (Number(b.edge) || 0) - (Number(a.edge) || 0) ||
    (Number(a.reversalRisk) || 0) - (Number(b.reversalRisk) || 0) ||
    (Number(b.payout) || 0) - (Number(a.payout) || 0);
}

function nextTimedEntryAt(boundary) {
  const earliest = Number(boundary) + M1;

  if (strategyTimeframe() === "M5") {
    // v3.20.23: M5 não usa mais grade fixa M15.
    // Depois que a sequência REAL termina (DIRECT, G1 ou G2), descansa
    // exatamente 5 minutos e só então libera o próximo DIRECT.
    // Ex.: DIRECT termina 22:20 -> 22:25.
    //      G1 termina 22:25 -> 22:30.
    //      G2 termina 22:30 -> 22:35.
    if (Number(lastSequenceEndAt) > 0) {
      // A última etapa M5 sempre termina numa fronteira de minuto. Normalizamos
      // o valor persistido para impedir que milissegundos/estado legado façam
      // slotDue nunca coincidir com boundary + 1 minuto.
      const endedAt = Math.floor(Number(lastSequenceEndAt) / M1) * M1;
      const target = endedAt + M5;
      if (target >= earliest) return target;
      // Se o servidor ficou offline e perdeu o horário exato, não emite atrasado:
      // retoma na próxima fronteira M5 disponível.
      return Math.ceil(earliest / M5) * M5;
    }

    // Primeiro sinal após start/restart: entra na próxima fronteira M5.
    return Math.ceil(earliest / M5) * M5;
  }

  return Math.ceil(earliest / SIGNAL_INTERVAL_MS) * SIGNAL_INTERVAL_MS;
}

function virtualResultForEntry(asset, direction, entryAt) {
  const rows = candles[asset] || [];
  const reference = rows.find(c => Number(c.from) === Number(entryAt) - M1) || null;
  const result = rows.find(c => Number(c.from) === Number(entryAt)) || null;
  const nextStarted = rows.some(c => Number(c.from) >= Number(entryAt) + M1);
  if (!reference || !result || !nextStarted || !reference.confirmed || !result.confirmed) return null;
  const entry = finite(reference.close);
  const exit = finite(result.close);
  if (entry === null || exit === null) return null;
  return tradeResult(direction, entry, exit);
}

function finishRecoveryVirtualSignal(asset, result) {
  const state = pairRecovery[asset];
  if (!state?.blocked) return;

  state.pending = null;
  state.lastVirtualResult = result;

  if (result === "WIN") {
    state.winStreak = Math.max(0, Number(state.winStreak) || 0) + 1;
    console.log(`NEXUS • recovery ${asset}: WIN ${state.winStreak}/${RECOVERY_WINS_REQUIRED}`);
    if (state.winStreak >= RECOVERY_WINS_REQUIRED) releasePair(asset);
  } else {
    state.winStreak = 0;
    console.log(`NEXUS • recovery ${asset}: ${result}; sequência voltou para 0.`);
  }
  saveState();
}

function resolveRecoveryTests() {
  for (const [asset, state] of Object.entries(pairRecovery)) {
    if (!state?.blocked || !state.pending) continue;
    const test = state.pending;

    if (test.stage === "DIRECT") {
      const direct = virtualResultForEntry(asset, test.direction, test.entryAt);
      if (!direct) continue;

      if (direct === "WIN") {
        finishRecoveryVirtualSignal(asset, "WIN");
        continue;
      }

      if (direct === "LOSS" && config.mg1) {
        state.pending = {
          stage: "MG1",
          direction: test.direction,
          entryAt: Number(test.entryAt) + M1,
          expiryAt: Number(test.entryAt) + 2 * M1,
          parentEntryAt: test.entryAt
        };
        saveState();
        continue;
      }

      finishRecoveryVirtualSignal(asset, direct === "DRAW" ? "DRAW" : "LOSS");
      continue;
    }

    if (test.stage === "MG1") {
      const g1 = virtualResultForEntry(asset, test.direction, test.entryAt);
      if (!g1) continue;
      finishRecoveryVirtualSignal(asset, g1 === "WIN" ? "WIN" : (g1 === "DRAW" ? "DRAW" : "LOSS"));
    }
  }
}

function scheduleRecoveryTests(boundary, entryAt) {
  // v3.20.40: M5 usa quarentena temporal de 45 min após LOSS; não cria
  // testes virtuais de recuperação durante esse período.
  if (activeEngineTf === "M5") return;
  for (const [asset, state] of Object.entries(pairRecovery)) {
    if (!state?.blocked || state.pending) continue;
    if (Number(state.lastTestEntryAt) === Number(entryAt)) continue;

    const m = market[asset];
    if (!m || !marketUsable(asset)) continue;

    const c = timedCandidate(asset, boundary);
    if (!c) continue;

    state.pending = {
      stage: "DIRECT",
      direction: c.direction,
      entryAt,
      expiryAt: entryAt + M1
    };
    state.lastTestEntryAt = entryAt;
    console.log(`NEXUS • recovery teste ${asset}: ${c.direction} @ ${new Date(entryAt).toISOString()}`);
  }
  saveState();
}

function marketIsFresh(asset) {
  const last = (candles[asset] || []).at(-1);
  const lastTo = Number(last?.to || market[asset]?.lastCandleAt || 0);
  return lastTo > 0 && now() - lastTo <= M1 * 2;
}

// v3.20.35: o M5 regular/OTC usa o feed M5 nativo (300 s) como autoridade
// operacional, espelhando a correção do M1 sem depender do schedule/open.
function m5MarketIsFresh(asset) {
  const last = (candlesM5[asset] || []).at(-1);
  const lastTo = Number(last?.to || 0);
  return lastTo > 0 && now() - lastTo <= M5 * 2;
}

const MARKET_META_MAX_AGE_MS = 60 * 1000;

function scheduleCoversRange(meta, startMs, endMs) {
  const schedule = Array.isArray(meta?.schedule) ? meta.schedule : [];
  if (!schedule.length) return null;
  const startSec = Math.floor(Number(startMs) / 1000);
  const endSec = Math.floor(Number(endMs) / 1000);
  let valid = false;
  for (const row of schedule) {
    if (!row || typeof row !== "object") continue;
    let openAt = Number(Array.isArray(row) ? row[0] : (row.open ?? row.open_time ?? row.start ?? row.from));
    let closeAt = Number(Array.isArray(row) ? row[1] : (row.close ?? row.close_time ?? row.end ?? row.to));
    if (!Number.isFinite(openAt) || !Number.isFinite(closeAt)) continue;
    if (openAt > 1e12) openAt = Math.floor(openAt / 1000);
    if (closeAt > 1e12) closeAt = Math.floor(closeAt / 1000);
    valid = true;
    if (startSec >= openAt && endSec < closeAt) return true;
  }
  return valid ? false : null;
}

function productTradeableNow(product, { coverRecovery = false, timeframe = strategyTimeframe() } = {}) {
  if (!product || product.listedNow !== true || product.open !== true) return false;
  const metaAge=now()-Number(product.metaUpdatedAt||0);
  if(!Number.isFinite(metaAge)||metaAge<0||metaAge>MARKET_META_MAX_AGE_MS)return false;
  const payout=knownPayout(product);
  if(payout===null||payout<MIN_PAYOUT)return false;

  const scheduleNow=scheduleWindowOpen({schedule:product.schedule},now());
  if(scheduleNow===false)return false;
  if(coverRecovery){
    const duration=timeframe==="M5"?M5:M1;
    const covers=scheduleCoversRange({schedule:product.schedule},now(),now()+4*duration);
    if(covers===false)return false;
  }
  return true;
}

function platformTradeableNow(asset, { coverRecovery = false } = {}) {
  const m = market[asset];
  if (!m || !Number.isFinite(Number(m.activeId))) return false;

  const tf = strategyTimeframe();
  const feedFresh = tf === "M5" ? m5MarketIsFresh(asset) : marketIsFresh(asset);
  if (!feedFresh) return false;

  const products=Object.values(m.products||{});
  const available=products.filter(p=>productTradeableNow(p,{coverRecovery,timeframe:tf}));
  if(available.length){
    const best=available.slice().sort((a,b)=>(Number(b.payout)||0)-(Number(a.payout)||0))[0];
    m.payout=Number(best.payout);
    m.preferredInstrumentType=best.instrumentType;
    m.availableInstrumentTypes=available.map(p=>p.instrumentType);
    return true;
  }

  // REGULAR: fallback para o feed nativo somente quando a IQ ainda não
  // forneceu evidência de catálogo para o ativo. Se o catálogo informou o
  // produto como fechado/suspenso/stale/sem payout, essa evidência prevalece.
  if(!m.isOtc){
    const hasCatalogueEvidence=products.some(p=>Number(p?.metaUpdatedAt||0)>0 || Number(p?.listedAt||0)>0);
    if(!hasCatalogueEvidence){
      m.availableInstrumentTypes=["regular-live-feed"];
      m.preferredInstrumentType="regular-live-feed";
      return true;
    }
  }

  return false;
}

function productTradeabilityDiagnostic(product, { coverRecovery = false, timeframe = "M1" } = {}) {
  const out = {
    instrumentType: String(product?.instrumentType || ""),
    listedNow: product?.listedNow === true,
    open: product?.open === true,
    metaFresh: false,
    payout: knownPayout(product),
    payoutOk: false,
    scheduleOpen: null,
    recoveryCoverage: null,
    usable: false,
    reason: null
  };

  if (!product) {
    out.reason = "missing_product";
    return out;
  }
  if (!out.listedNow) {
    out.reason = "not_listed_now";
    return out;
  }
  if (!out.open) {
    out.reason = "open_false";
    return out;
  }

  const metaAge = now() - Number(product.metaUpdatedAt || 0);
  out.metaFresh = Number.isFinite(metaAge) && metaAge >= 0 && metaAge <= MARKET_META_MAX_AGE_MS;
  out.metaAgeMs = Number.isFinite(metaAge) ? metaAge : null;
  if (!out.metaFresh) {
    out.reason = "metadata_stale";
    return out;
  }

  out.payoutOk = out.payout !== null && out.payout >= MIN_PAYOUT;
  if (!out.payoutOk) {
    out.reason = out.payout === null ? "payout_missing" : "payout_below_min";
    return out;
  }

  out.scheduleOpen = scheduleWindowOpen({ schedule: product.schedule }, now());
  if (out.scheduleOpen === false) {
    out.reason = "schedule_closed";
    return out;
  }

  if (coverRecovery) {
    const duration = timeframe === "M5" ? M5 : M1;
    out.recoveryCoverage = scheduleCoversRange(
      { schedule: product.schedule },
      now(),
      now() + 4 * duration
    );
    if (out.recoveryCoverage === false) {
      out.reason = "recovery_window_closed";
      return out;
    }
  }

  out.usable = true;
  out.reason = "available";
  return out;
}

function assetTradeabilityDiagnostic(asset, timeframe = "M1", { coverRecovery = true } = {}) {
  const tf = String(timeframe).toUpperCase() === "M5" ? "M5" : "M1";
  const m = market[asset];
  const result = {
    asset,
    timeframe: tf,
    isOtc: Boolean(m?.isOtc),
    activeId: Number.isFinite(Number(m?.activeId)) ? Number(m.activeId) : null,
    feedFresh: false,
    usable: false,
    reason: null,
    products: []
  };

  if (!m || result.activeId === null) {
    result.reason = "missing_active_id";
    return result;
  }

  result.feedFresh = tf === "M5" ? m5MarketIsFresh(asset) : marketIsFresh(asset);
  // O mesmo bloqueio do motor vale no diagnóstico: sem candle atual,
  // REGULAR e OTC ficam indisponíveis até o feed voltar.
  if (!result.feedFresh) {
    result.reason = tf === "M5" ? "m5_feed_stale" : "m1_feed_stale";
    return result;
  }

  const products = Object.values(m.products || {});
  if (!products.length) {
    result.reason = "no_product_state";
    return result;
  }

  result.products = products.map(product =>
    productTradeabilityDiagnostic(product, { coverRecovery, timeframe: tf })
  );

  const available = result.products.filter(p => p.usable);
  if (available.length) {
    result.usable = true;
    result.reason = "available";
    result.availableInstrumentTypes = available.map(p => p.instrumentType);
    return result;
  }

  if(!result.isOtc){
    const hasCatalogueEvidence=products.some(p=>Number(p?.metaUpdatedAt||0)>0 || Number(p?.listedAt||0)>0);
    if(!hasCatalogueEvidence){
      result.usable=true;
      result.reason="regular_live_feed_fallback";
      result.availableInstrumentTypes=["regular-live-feed"];
      return result;
    }
  }

  const reasons = result.products.map(p => p.reason);
  const priority = [
    "metadata_stale",
    "payout_missing",
    "payout_below_min",
    "open_false",
    "not_listed_now",
    "schedule_closed",
    "recovery_window_closed"
  ];
  result.reason = priority.find(r => reasons.includes(r)) || reasons[0] || "no_usable_product";
  return result;
}

function marketDiagnosticsSnapshot(timeframe = "M1", marketMode = "REGULAR") {
  const tf = String(timeframe).toUpperCase() === "M5" ? "M5" : "M1";
  const mode = String(marketMode).toUpperCase() === "OTC" ? "OTC" : "REGULAR";
  const assets = [...new Set(ACTIVES.values())].filter(asset =>
    mode === "OTC" ? Boolean(market[asset]?.isOtc) : !market[asset]?.isOtc
  );

  const rows = assets.map(asset => assetTradeabilityDiagnostic(asset, tf, { coverRecovery: true }));
  const reasons = {};
  for (const row of rows) reasons[row.reason] = (reasons[row.reason] || 0) + 1;

  const prefs = { timeframe: tf, marketMode: mode, recovery: "G2" };
  const state = engineData(tf, prefs);
  const scan = state?.latestScan || null;

  return {
    timeframe: tf,
    marketMode: mode,
    mapped: assets.length,
    usable: rows.filter(r => r.usable).length,
    blocked: rows.filter(r => !r.usable).length,
    reasons,
    engine: {
      lastTickAt: Number(state?.lastTickAt || 0),
      lastScanAt: Number(state?.lastScanAt || scan?.receivedAt || scan?.generatedAt || 0),
      lastScanBoundary: Number(state?.lastScanBoundary || 0),
      operation: state?.operation?.id || state?.queuedDirect?.id || null,
      signalRejectedReason: scan?.signalRejectedReason || null,
      monitored: Number(scan?.monitored || 0),
      candidateCount: Number(scan?.candidateCount ?? scan?.analysisCandidateCount ?? 0),
      executableCandidateCount: Number(scan?.executableCandidateCount ?? 0),
      best: scan?.best?.asset || null
    },
    examples: rows
      .filter(r => !r.usable)
      .slice(0, 12)
      .map(r => ({
        asset: r.asset,
        reason: r.reason,
        feedFresh: r.feedFresh,
        products: r.products.map(p => ({
          instrumentType: p.instrumentType,
          reason: p.reason,
          listedNow: p.listedNow,
          open: p.open,
          metaFresh: p.metaFresh,
          payout: p.payout,
          payoutOk: p.payoutOk,
          scheduleOpen: p.scheduleOpen,
          recoveryCoverage: p.recoveryCoverage
        }))
      }))
  };
}

function knownPayout(meta) {
  const raw = meta?.payout;
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function scheduleWindowOpen(meta, atMs = now()) {
  const schedule = Array.isArray(meta?.schedule) ? meta.schedule : [];
  if (!schedule.length) return null;
  const atSec = Math.floor(Number(atMs) / 1000);
  let validWindow = false;

  for (const row of schedule) {
    if (!row || typeof row !== "object") continue;
    let openAt = Number(Array.isArray(row) ? row[0] : (row.open ?? row.open_time ?? row.start ?? row.from));
    let closeAt = Number(Array.isArray(row) ? row[1] : (row.close ?? row.close_time ?? row.end ?? row.to));
    if (!Number.isFinite(openAt) || !Number.isFinite(closeAt)) continue;
    if (openAt > 1e12) openAt = Math.floor(openAt / 1000);
    if (closeAt > 1e12) closeAt = Math.floor(closeAt / 1000);
    validWindow = true;
    if (atSec >= openAt && atSec < closeAt) return true;
  }

  return validWindow ? false : null;
}

function regularEntryMarketOpen(asset) {
  const m = market[asset];
  if (!m || m.isOtc || !regularModeEnabled()) return false;

  // v3.20.25: o filtro REGULAR não pode zerar o motor só porque a resposta
  // de metadados demorou mais de 90 s. O candle continua precisando estar vivo,
  // e um ativo oficialmente fechado continua bloqueado.
  if (!marketIsFresh(asset)) return false;

  // Se a IQ forneceu agenda, ela é a autoridade mais forte para aberto/fechado.
  const scheduled = scheduleWindowOpen({ schedule: m.schedule });
  if (scheduled === false) return false;
  if (scheduled === true) return true;

  // Sem agenda utilizável, usa o último estado oficial conhecido. Não exige
  // idade máxima arbitrária, pois isso foi o que fazia M1/M5 ficarem sem sinal.
  return m.open === true;
}

function entryMarketAvailable(o) {
  if (!o?.asset) return false;
  if (currentEnginePrefs().engineSource === "QUOTEX") {
    return String(o.asset).toUpperCase().endsWith("-OTC") && quotexFeedState === "READY";
  }
  const m = market[o.asset];
  if (!m) return false;
  if (m.isOtc && !otcModeEnabled()) return false;
  if (!m.isOtc && !regularModeEnabled()) return false;
  return platformTradeableNow(o.asset, { coverRecovery:true });
}
function regularMarketUsable(asset) {
  const m = market[asset];
  if (!m || m.isOtc || !regularModeEnabled()) return false;
  return platformTradeableNow(asset);
}
function otcMarketUsable(asset) {
  const m = market[asset];
  if (!m || !m.isOtc || !otcModeEnabled()) return false;
  return platformTradeableNow(asset);
}
function marketUsable(asset) {
  if (currentEnginePrefs().engineSource === "QUOTEX") {
    const rows = candleRowsForEngine(asset, strategyTimeframe());
    const last = rows.at(-1);
    return String(asset).toUpperCase().endsWith("-OTC") &&
      quotexFeedState === "READY" &&
      Number(last?.to || 0) > 0 &&
      now() - Number(last.to) <= (strategyTimeframe() === "M5" ? M5 * 2 : M1 * 3);
  }
  const m = market[asset];
  if (!m) return false;
  return m.isOtc ? otcMarketUsable(asset) : regularMarketUsable(asset);
}

function eligibleAssets() {
  // ACTIVES pode crescer durante a sessão quando a IQ Option anuncia
  // novos ativos. Não usamos a constante ASSETS aqui porque ela é apenas
  // o snapshot inicial e faria o Radar ignorar ativos descobertos depois.
  const allAssets = currentEnginePrefs().engineSource === "QUOTEX"
    ? quotexKnownAssets(strategyTimeframe())
    : [...new Set(ACTIVES.values())];
  return allAssets.filter(asset => marketUsable(asset));
}

function executionMarketAllowed(o) {
  if (!o) return false;
  const mode = currentEnginePrefs().marketMode;
  const isOtc = Boolean(o.isOtc) || String(o.asset || "").toUpperCase().endsWith("-OTC");
  if (mode === "REGULAR") return !isOtc;
  if (mode === "OTC") return isOtc;
  return true;
}

function cooldownActive() {
  return lastFinalizedAt > 0 && now() - lastFinalizedAt < COOLDOWN_MS;
}

function repeatGuardAllows(candidate, boundary = now()) {
  if (!candidate?.asset || !repeatGuard) return true;
  const direction = String(candidate.direction || "").toUpperCase();
  if (!["CALL","PUT"].includes(direction)) return true;
  if (String(repeatGuard.asset || "") !== String(candidate.asset)) return true;
  if (String(repeatGuard.direction || "").toUpperCase() !== direction) return true;

  const sequenceEndAt = Number(repeatGuard.sequenceEndAt || 0);
  if (!sequenceEndAt) return true;

  const rows = candleRowsForEngine(candidate.asset, strategyTimeframe());

  return rows.some(c =>
    c?.confirmed !== false &&
    Number(c.to) > sequenceEndAt &&
    Number(c.to) <= Number(boundary || now())
  );
}

function actualCandidateForRepeatGuard(candidate) {
  if (!candidate) return null;
  return strategyTimeframe() === "M5" ? directInverseCandidate(candidate) : candidate;
}

function scan(boundary, { allowEntry = true } = {}) {
  if (currentEnginePrefs().engineSource === "QUOTEX" ? quotexFeedState !== "READY" : !connected) return;
  if (activeEngineKey && engines[activeEngineKey]) engines[activeEngineKey].lastScanAt = now();

  resolveRecoveryTests();
  resolveOperation();

  // O Radar só recebe ativos realmente utilizáveis. Assim, quando o feed
  // REGULAR está parado/fechado, nenhum sinal Mercado aparece; ao voltar a
  // receber candles atuais, marketUsable() libera automaticamente.
  const allKnownAssets = currentEnginePrefs().engineSource === "QUOTEX"
    ? quotexKnownAssets(strategyTimeframe())
    : [...new Set(ACTIVES.values())];
  const assets = allKnownAssets.filter(asset => marketUsable(asset));
  const allCandidates = assets
    .map(a => timedCandidate(a, boundary))
    .filter(Boolean)
    .sort(sortTimedCandidates);

  // eligibleAssets has already restricted this immutable profile's market,
  // before candidate analysis and ranking. Radar and acceptance share that universe.
  const analysisCandidates = allCandidates
    .filter(o => !pairIsQuarantined(o.asset))
    .sort(sortTimedCandidates);

  // A trava de EXECUÇÃO continua rígida e separada:
  // REGULAR jamais envia OTC; OTC jamais envia REGULAR.
  let selectable = analysisCandidates
    .filter(executionMarketAllowed)
    .filter(entryMarketAvailable)
    .filter(o => repeatGuardAllows(actualCandidateForRepeatGuard(o), boundary))
    .sort(sortTimedCandidates);

  const scheduledEntryAt = nextTimedEntryAt(boundary);
  const scanLead = strategyTimeframe() === "M5" ? M5 : M1;
  // v3.20.33: restaura o ciclo do M5 da geração antiga (v6.3.4):
  // uma nova janela M5 dispara a análise e reserva a entrada para a PRÓXIMA
  // janela M5. O M1 continua usando seu minuto de preparação original.
  const slotDue = scheduledEntryAt === Number(boundary) + scanLead;

  const regularMonitored = assets.filter(a => !market[a]?.isOtc).length;
  const otcMonitored = assets.filter(a => Boolean(market[a]?.isOtc)).length;

  const scanState = {
    event: "scan",
    scannerId: "NEXUS-CLOUD-v3.20.45-M5-INVERSE-DIRECTION",
    timeframe: strategyTimeframe(),
    generatedAt: boundary,
    entryAt: scheduledEntryAt,
    receivedAt: now(),
    // "PARES" agora mostra a quantidade de ativos utilizáveis no modo
    // selecionado. Cada perfil monitora somente o seu mercado.
    monitored: assets.length,
    regularMonitored,
    otcMonitored,
    candidateCount: analysisCandidates.length,
    opportunities: analysisCandidates,
    minScore: 0,
    minEdge: 0,
    reversalGuard: {
      enabled: REVERSAL_GUARD_ENABLED,
      blockScore: REVERSAL_GUARD_BLOCK_SCORE,
      blockedCount: analysisCandidates.filter(o => o.reversalGuard?.blocked === true).length,
      watchedCount: analysisCandidates.filter(o => o.reversalGuard?.level === "WATCH").length
    },
    signalIntervalMinutes: strategyTimeframe()==="M5"?5:3,
    quarantinedPairs: Object.keys(pairRecovery).filter(pairIsQuarantined),
    signalAccepted: false,
    signalRejectedReason: null,
    analysisCandidateCount: analysisCandidates.length,
    executableCandidateCount: selectable.length,
    best: selectable[0] || analysisCandidates[0] || null
  };

  latestScan = scanState;

  // Se o slot estiver marcado como enviado, mas o motor tiver perdido a
  // operação correspondente, restaura o PENDING salvo ou libera a reserva.
  // Sem isso o M5 seguia contando e mostrando pares, porém recusava a entrada.
  if (slotDue && !operation && Number(lastTimedEntryAt) === Number(scheduledEntryAt)) {
    const expectedId = operationId(scheduledEntryAt);
    const pendingRecord = history.find(row =>
      String(row?.id || "") === expectedId &&
      String(row?.result || "PENDING").toUpperCase() === "PENDING" &&
      String(row?.status || "").toUpperCase() !== "FINALIZED"
    );

    if (pendingRecord?.direct) {
      operation = {
        id: pendingRecord.id,
        status: pendingRecord.status || "DIRECT",
        asset: pendingRecord.asset,
        direction: pendingRecord.direction,
        market: pendingRecord.market,
        isOtc: Boolean(pendingRecord.isOtc),
        payout: pendingRecord.payout,
        recoveryMode: pendingRecord.recoveryMode || recoveryMode(),
        createdAt: pendingRecord.createdAt || now(),
        direct: pendingRecord.direct,
        g1: pendingRecord.g1 || null,
        g2: pendingRecord.g2 || null,
        finalResult: null,
        waitG1Since: pendingRecord.waitG1Since || pendingRecord.direct?.expiryAt || null,
        waitG2Since: pendingRecord.waitG2Since || pendingRecord.g1?.expiryAt || null
      };
      console.warn(`NEXUS ${strategyTimeframe()} • operação restaurada para ${new Date(scheduledEntryAt).toISOString()}`);
      saveState();
    } else {
      console.warn(`NEXUS ${strategyTimeframe()} • reserva órfã liberada para ${new Date(scheduledEntryAt).toISOString()}`);
      lastTimedEntryAt = 0;
      saveState();
    }
  }

  // Atualização visual/passiva usada ao trocar Mercado / OTC.
  // Recalcula imediatamente a quantidade de pares e oportunidades, mas
  // jamais cria DIRECT/G1/G2 apenas porque o usuário mudou o filtro.
  if (!allowEntry || (!operation && !engineAcceptsNewSignals())) {
    latestScan = {
      ...scanState,
      signalAccepted: false,
      signalRejectedReason: "market_mode_refresh"
    };
    return;
  }

  // Enquanto houver uma operação real, ela tem prioridade. Cada timeframe mantém
  // sua própria operação e sua própria grade de slots.
  if (operation?.status === "WAIT_G2") {
    const g2EntryAt=Number(operation.waitG2Since||operation.g1?.expiryAt||boundary);
    const decision=selectImmediateG1Candidate(g2EntryAt);
    if(decision?.candidate){
      startG2({...scanState,generatedAt:now(),entryAt:g2EntryAt},decision.candidate,decision);
      latestScan={...scanState,entryAt:g2EntryAt,signalAccepted:true,best:operation?.g2||decision.candidate,selectionMode:"G2_FIXED_DIRECTION",signalRejectedReason:null};
    }
    return;
  }

  if (operation?.status === "WAIT_G1") {
    const g1EntryAt = Number(operation.waitG1Since || operation.direct?.expiryAt || boundary);
    const decision = selectImmediateG1Candidate(g1EntryAt);
    if (decision?.candidate) {
      startG1({ ...scanState, generatedAt: now(), entryAt: g1EntryAt }, decision.candidate, decision);
      latestScan = {
        ...scanState,
        entryAt: g1EntryAt,
        signalAccepted: true,
        best: { ...decision.candidate, direction: operation?.g1?.direction || decision.candidate.direction },
        selectionMode: "G1_FIXED_DIRECTION",
        signalRejectedReason: null
      };
    }
    return;
  }

  if (operation) {
    latestScan = {
      ...scanState,
      best: operation.status === "MG2" ? operation.g2 : operation.status === "MG1" ? operation.g1 : operation.direct,
      signalRejectedReason: "active_operation"
    };
    return;
  }

  // v3.20.23: não há DIRECT M5 enfileirado durante recuperação.
  // O relógio do próximo sinal só nasce quando a sequência atual realmente termina.
  if (strategyTimeframe() === "M5" && queuedDirect) {
    queuedDirect = null;
    saveState();
  }

  if (!slotDue) {
    latestScan = {
      ...scanState,
      signalRejectedReason: strategyTimeframe()==="M5" ? "waiting_m5_cycle" : "waiting_3_minute_slot"
    };
    return;
  }

  // Todo slot também alimenta os testes invisíveis dos pares
  // em quarentena. Esses testes jamais são publicados como sinal.
  scheduleRecoveryTests(boundary, scheduledEntryAt);

  if (Number(lastTimedEntryAt) === Number(scheduledEntryAt)) {
    latestScan = {
      ...scanState,
      signalRejectedReason: "slot_already_sent"
    };
    return;
  }

  // v3.20.43 — INVERSÃO EXCLUSIVA DO M5.
  // M1 permanece 100% inalterado. O M5 continua usando exatamente
  // os mesmos filtros, score, par, timing, mercado e recuperação;
  // somente a direção final do sinal M5 é invertida (CALL <-> PUT).
  // M1 OTC: não força mais entrada apenas porque existe algum par executável.
  // Exige um candidato minimamente limpo para reduzir operações que dependem de G1.
  // M1 REGULAR e todo o M5 permanecem inalterados.
  const isM1OtcProfile = strategyTimeframe() === "M1" && currentEnginePrefs().marketMode === "OTC";
  const m1OtcQualityEligible = o => {
    if (!o || o.isOtc !== true) return false;
    const confidence = Number(o.confidence) || 0;
    const edge = Number(o.edge) || 0;
    const rank = Number(o.precisionRank) || 0;
    const regime = Number(o.regimeStrength) || 0;
    const risk = Number(o.reversalRisk) || 0;
    if (o.dataFresh === false || o.regimeOk === false || o.reversalBlocked === true) return false;
    if (o.trendAligned !== true) return false;
    if (confidence < 82 || edge < 16 || rank < 62 || regime < 0.12) return false;
    if (risk > 4) return false;
    return true;
  };

  const isM1RegularProfile = strategyTimeframe() === "M1" && currentEnginePrefs().marketMode === "REGULAR";
  const m1RegularQualityEligible = o => {
    if (!o || o.isOtc === true) return false;
    const confidence = Number(o.confidence) || 0;
    const edge = Number(o.edge) || 0;
    const rank = Number(o.precisionRank) || 0;
    const regime = Number(o.regimeStrength) || 0;
    const risk = Number(o.reversalRisk) || 0;
    if (o.dataFresh === false || o.regimeOk === false || o.reversalBlocked === true) return false;
    if (o.trendAligned !== true) return false;
    // Mercado aberto recebe piso próprio, ligeiramente menos rígido que OTC.
    if (confidence < 80 || edge < 14 || rank < 58 || regime < 0.10) return false;
    if (risk > 4) return false;
    return true;
  };

  const m1QualitySelectable = isM1OtcProfile
    ? selectable.filter(m1OtcQualityEligible)
    : isM1RegularProfile
      ? selectable.filter(m1RegularQualityEligible)
      : selectable;

  const best = strategyTimeframe() === "M5"
    ? directInverseCandidate(selectable[0])
    : (m1QualitySelectable[0] || null);
  if (!best) {
    latestScan = {
      ...scanState,
      best: null,
      signalRejectedReason: analysisCandidates.length ? "no_executable_candidate_in_selected_market" : "no_analysis_candidate"
    };
    return;
  }

  // Regra central mantida na v3.11: havendo ao menos um par disponível, o horário
  // decide que haverá sinal. A análise apenas escolhe par e direção.
  const started = startDirect({ ...scanState, entryAt: scheduledEntryAt }, best);
  if (!started) {
    latestScan = {
      ...scanState,
      signalAccepted: false,
      signalRejectedReason: operation ? "active_operation" : "direct_start_blocked",
      best: operation ? (operation.g2 || operation.g1 || operation.direct) : best
    };
    saveState();
    return;
  }
  lastTimedEntryAt = scheduledEntryAt;
  saveState();

  latestScan = {
    ...scanState,
    signalAccepted: true,
    best,
    selectionMode: strategyTimeframe()==="M5"?"M5_DYNAMIC_CYCLE_BEST_PAIR":"TIMED_3_MIN_BEST_PAIR",
    signalRejectedReason: null
  };
}

function currentM1Boundary() {
  return Math.floor(now() / M1) * M1;
}
function currentStrategyBoundary() {
  // v3.20.33: M5 volta ao relógio nativo que existia quando era o único motor.
  // M1 permanece com boundary de 1 minuto; M5 trabalha em boundary real de 5 min.
  if (strategyTimeframe() === "M5") return Math.floor(now() / M5) * M5;
  return currentM1Boundary();
}

function requestOperationHistory(asset) {
  if (!asset || !ws || ws.readyState !== WebSocket.OPEN) return false;

  const activeId = Number(ASSET_TO_ID.get(asset) ?? market[asset]?.activeId);
  if (!Number.isFinite(activeId)) return false;

  const isM5 = strategyTimeframe() === "M5";
  const stage = operation?.g2 || operation?.g1 || operation?.direct;
  // A recuperação precisa pedir o histórico até o tempo ATUAL. Limitar "to"
  // a expiryAt + 1 timeframe fazia alguns pares REGULAR devolverem uma janela
  // sem a vela fechada necessária para liquidar o sinal.
  const nowSec = Math.floor(now() / 1000);
  send({
    name: "sendMessage",
    msg: {
      name: "get-candles",
      version: "2.0",
      body: {
        active_id: activeId,
        size: isM5 ? 300 : 60,
        // Ask immediately past the closed stage boundary. A huge rolling
        // window can arrive noticeably later on some OTC assets; a compact
        // result window is enough to confirm reference + result candles.
        to: Math.max(nowSec,Math.floor(Number(stage?.expiryAt||now())/1000)+1),
        count: isM5 ? 8 : 6
      }
    },
    request_id: `${isM5 ? "hist5" : "hist"}-${activeId}-operation-recovery-${now()}`
  });
  return true;
}

function recoverStuckOperation() {
  if (!operation || !["DIRECT","MG1","MG2"].includes(operation.status)) return false;
  const stage=operation.status==="MG2"?operation.g2:operation.status==="MG1"?operation.g1:operation.direct;
  if (!stage?.entryAt || !stage?.expiryAt) return false;
  const t=now();
  if (t < Number(stage.expiryAt)+OPERATION_HISTORY_RETRY_AFTER_MS) return false;
  const resolved=String(stage.timeframe).toUpperCase()==="M5" ? m5FreshResolveOperation() : resolveOperation();
  if (resolved) return true;
  if (t-lastOperationHistoryRequestAt>=OPERATION_HISTORY_RETRY_INTERVAL_MS) {
    lastOperationHistoryRequestAt=t;
    requestOperationHistory(stage.asset);
  }
  if (t>=Number(stage.expiryAt)+OPERATION_DATA_TIMEOUT_MS) return waitForResultData(stage);
  return false;
}

function forceIqReconnect(reason = "feed_stale") {
  const t = now();
  if (t - lastForcedReconnectAt < FEED_RECONNECT_COOLDOWN_MS) return false;
  lastForcedReconnectAt = t;

  console.error(`NEXUS • reconexão forçada da IQ Option: ${reason}`);
  connected = false;

  const socket = ws;
  if (socket) {
    try {
      if (typeof socket.terminate === "function") socket.terminate();
      else socket.close();
      return true;
    } catch (e) {
      console.error("Falha ao encerrar socket congelado:", e.message);
    }
  }

  scheduleReconnect();
  return true;
}



// ============================================================================
// NEXUS M5 FRESH ENGINE v3.20.36
// Motor M5 reconstruido do zero e isolado do scan/score/agendamento do M1.
// Infraestrutura compartilhada: websocket IQ, candles nativos, persistencia e push.
// ============================================================================
function m5FreshBoundary() {
  return Math.floor(now() / M5) * M5;
}

function m5FreshRows(asset, boundary, limit = 260) {
  return candleRowsForEngine(asset, "M5")
    .filter(c => Number(c.to) <= Number(boundary))
    .slice(-limit);
}

function m5FreshCandidate(asset, boundary, options = {}) {
  const relaxed = Boolean(options.relaxed);
  const rows = m5FreshRows(asset, boundary, 260);
  if (rows.length < 80) return null;

  const last = rows.at(-1);
  const prev = rows.at(-2);
  if (!last || !prev) return null;

  const closes = rows.map(c => Number(c.close)).filter(Number.isFinite);
  if (closes.length < 80) return null;

  const e9 = emaLast(closes, 9);
  const e21 = emaLast(closes, 21);
  const e50 = emaLast(closes, 50);
  const rsi = rsiLast(closes, 14);
  const mh = macdHistLast(closes);
  const atrs = atrSeries(rows, 14).filter(Number.isFinite);
  const atr = atrs.at(-1) || 0;
  const atrAvg = atrs.slice(-30).length ? atrs.slice(-30).reduce((a,b)=>a+b,0) / atrs.slice(-30).length : 0;

  // Confirmacao M15 feita exclusivamente a partir dos M5 nativos.
  const m15 = aggregateCandles(rows, M15).filter(c => Number(c.to) <= Number(boundary)).slice(-90);
  const m15c = m15.map(c => Number(c.close)).filter(Number.isFinite);
  const m15e9 = emaLast(m15c, 9);
  const m15e21 = emaLast(m15c, 21);
  const m15rsi = rsiLast(m15c, 14);
  const confirmUp = m15e9 !== null && m15e21 !== null && m15e9 > m15e21 && (m15rsi === null || m15rsi >= 48);
  const confirmDown = m15e9 !== null && m15e21 !== null && m15e9 < m15e21 && (m15rsi === null || m15rsi <= 52);

  let call = 0, put = 0;
  if (e9 !== null && e21 !== null && e9 > e21) call += 22;
  if (e9 !== null && e21 !== null && e9 < e21) put += 22;
  if (e50 !== null && Number(last.close) > e50) call += 12;
  if (e50 !== null && Number(last.close) < e50) put += 12;
  if (rsi !== null && rsi >= 51) call += 12;
  if (rsi !== null && rsi <= 49) put += 12;
  if (mh !== null && mh > 0) call += 12;
  if (mh !== null && mh < 0) put += 12;
  if (Number(last.close) > Number(last.open)) call += 8;
  if (Number(last.close) < Number(last.open)) put += 8;
  if (Number(last.close) > Number(prev.high)) call += 8;
  if (Number(last.close) < Number(prev.low)) put += 8;
  if (confirmUp) call += 20;
  if (confirmDown) put += 20;

  const direction = call > put ? 'CALL' : put > call ? 'PUT' : null;
  if (!direction) return null;

  const confidence = Math.max(call, put);
  const edge = Math.abs(call - put);
  const source = normalizeEngineSource(currentEnginePrefs().engineSource);
  const meta = source === "QUOTEX" ? {} : (market[asset] || {});
  const isOtc = source === "QUOTEX" || Boolean(meta.isOtc) || String(asset).toUpperCase().endsWith('-OTC');
  const lastTo = Number(last.to) || 0;
  const feedFresh = lastTo > 0 && Number(boundary) - lastTo <= M5;

  // v3.20.40: Mercado / OTC é aplicado ANTES da seleção do sinal.
  // Assim o M5 não mistura universos: REGULAR só escolhe regular, OTC só OTC,
  // sem perfil combinado.
  const marketMode = currentEnginePrefs().marketMode;
  if (marketMode === 'REGULAR' && isOtc) return null;
  if (marketMode === 'OTC' && !isOtc) return null;
  if (isOtc && !otcModeEnabled()) return null;
  if (!isOtc && !regularModeEnabled()) return null;
  // OTC mantém feed vivo obrigatório; REGULAR não é interrompido por esse marcador.
  if (isOtc && !feedFresh) return null;

  const payout = knownPayout(meta);
  if (payout !== null && payout < MIN_PAYOUT) return null;

  const confirmOk = direction === 'CALL' ? confirmUp : confirmDown;
  const volatilityOk = atr > 0 && (atrAvg <= 0 || atr >= atrAvg * 0.65);
  const trendAligned = direction === 'CALL'
    ? e9 !== null && e21 !== null && e9 > e21 && (e50 === null || Number(last.close) > e50)
    : e9 !== null && e21 !== null && e9 < e21 && (e50 === null || Number(last.close) < e50);
  const trendStrength = atr > 0 && e9 !== null && e21 !== null ? Math.abs(e9 - e21) / atr : 0;
  const macdAligned = mh !== null && (direction === 'CALL' ? mh > 0 : mh < 0);
  const rsiOk = rsi !== null && (direction === 'CALL' ? rsi >= 53 && rsi <= 68 : rsi >= 32 && rsi <= 47);
  const body = candleBodyRatio(last);
  const oppositeCandle = candleBias(last) === (direction === 'CALL' ? -1 : 1) && body >= 0.55;

  // v3.20.40: filtros mais fortes para reduzir entradas de baixa qualidade.
  // OTC recebe limiar um pouco maior por ser mais ruidoso.
  const minScore = isOtc ? M5_MIN_SCORE_OTC : M5_MIN_SCORE_REGULAR;
  const minEdge = isOtc ? M5_MIN_EDGE_OTC : M5_MIN_EDGE_REGULAR;
  const scoreOk = confidence >= minScore && edge >= minEdge;

  if (!relaxed) {
    if (!confirmOk || !volatilityOk || !trendAligned || trendStrength < M5_MIN_TREND_STRENGTH ||
        !macdAligned || !rsiOk || oppositeCandle || !scoreOk) return null;
  } else {
    // Fallback anti-silêncio: só entra depois de um ciclo inteiro sem novo DIRECT.
    // Continua exigindo confirmação M15, tendência, MACD, feed/mercado/payout e
    // um mínimo de força; apenas afrouxa a faixa de RSI e os limiares extremos.
    const fallbackScore = confidence >= (isOtc ? 74 : 72);
    const fallbackEdge = edge >= 10;
    const fallbackTrend = trendStrength >= 0.04;
    if (!confirmOk || !volatilityOk || !trendAligned || !macdAligned ||
        !fallbackTrend || !fallbackScore || !fallbackEdge || oppositeCandle) return null;
  }

  const qualityScore = confidence + edge + Math.min(20, trendStrength * 40) + (payout !== null ? Math.min(10, payout / 10) : 0);

  return {
    asset,
    timeframe: 'M5',
    direction,
    confidence,
    edge,
    qualityScore,
    payout,
    price: Number(last.close),
    rsi: rsi ?? 0,
    trend: direction === 'CALL' ? 'Alta' : 'Baixa',
    momentum: confidence >= 88 ? 'Muito forte' : confidence >= 80 ? 'Forte' : 'Moderado',
    confirm: 'M15 OK',
    isOtc,
    open: true,
    dataFresh: true,
    volatilityOk: true,
    regimeOk: true,
    trendAligned: true,
    trendStrength,
    macdAligned: true,
    rsiQuality: 1 - Math.min(1, Math.abs(rsi - (direction === 'CALL' ? 60 : 40)) / 20),
    executionMode: relaxed ? 'M5_FRESH_ENGINE_32051_FALLBACK' : 'M5_FRESH_ENGINE_32040_STRICT'
  };
}

function m5FreshNextEntryAt(boundary) {
  // Primeira sequencia: analisa a fronteira M5 atual e reserva a proxima vela.
  if (!Number(lastSequenceEndAt)) return Number(boundary) + M5;

  // Depois disso: 5 minutos apos o fechamento REAL da ultima etapa executada.
  const target = Number(lastSequenceEndAt) + M5;
  if (target <= Number(boundary)) {
    // Se houve restart/atraso, nunca cria entrada retroativa: alinha para a
    // proxima fronteira M5 futura.
    return Number(boundary) + M5;
  }
  return target;
}

function m5FreshRecoveryCandidate(entryAt) {
  if (!operation?.asset) return null;
  const analyzed = m5FreshCandidate(operation.asset, Math.floor(Number(entryAt) / M5) * M5);
  const base = analyzed || operation.direct || operation.g1 || {};
  return {
    ...base,
    asset: operation.asset,
    timeframe: 'M5',
    direction: operation.direction || operation.direct?.direction,
    isOtc: Boolean(operation.isOtc),
    payout: operation.payout ?? base.payout ?? null,
    confidence: Number(base.confidence) || 60,
    edge: Number(base.edge) || 10,
    price: Number(base.price) || Number(base.entryPrice) || 0,
    rsi: Number(base.rsi) || 50,
    trend: base.trend || 'Continuidade',
    momentum: base.momentum || 'Moderado',
    confirm: analyzed ? 'M15 OK' : 'DIRECAO FIXA DA SEQUENCIA'
  };
}

function m5FreshResolveOperation() {
  if (!operation || !['DIRECT','MG1','MG2'].includes(operation.status)) return false;
  const stage = operation.status === 'MG2' ? operation.g2 : operation.status === 'MG1' ? operation.g1 : operation.direct;
  if (!stage || String(stage.timeframe || '').toUpperCase() !== 'M5') return false;

  const entryAt = Number(stage.entryAt);
  const expiryAt = Number(stage.expiryAt);
  const source = normalizeEngineSource(operation?.engineSource || currentEnginePrefs().engineSource);
  const rows = candleStoreFor(source, "M5")[stage.asset] || [];
  const reference = rows.find(c => Number(c.from) === entryAt - M5);
  const result = rows.find(c => Number(c.from) === entryAt);
  if (!reference || !result) return false;
  if (now() < expiryAt + RESULT_SETTLE_DELAY_MS) return false;

  const confirmed = confirmedStagePrices(stage);
  if (!confirmed) return false;
  const {entry,exit} = confirmed;
  operation.awaitingData = false;

  const r = tradeResult(stage.direction, entry, exit);
  stage.entryPrice = entry;
  stage.exitPrice = exit;
  stage.referencePrice = entry;
  stage.finalPrice = exit;
  stage.priceDelta = exit - entry;
  stage.result = r;
  stage.resultTimestamp = expiryAt;
  stage.resultRule = 'M5_FRESH_NATIVE_300_PREVIOUS_CLOSE_VS_ENTRY_CLOSE';
  recordOperation();

  if (operation.status === 'DIRECT') {
    operation.direct = stage;
    if (r === 'WIN') { finalize('WIN_DIRECT'); return true; }
    if (r === 'DRAW') { finalize('DRAW'); return true; }
    if (recoveryAllows(1)) {
      operation.status = 'WAIT_G1';
      operation.waitG1Since = expiryAt;
      recordOperation();
      const c = m5FreshRecoveryCandidate(expiryAt);
      startG1({generatedAt: now(), entryAt: expiryAt, timeframe:'M5'}, c, {source:'M5_FRESH_FIXED_DIRECTION', analyzedAt:now()});
      latestScan = {...(latestScan||{}), timeframe:'M5', entryAt:expiryAt, signalAccepted:true, best:c, selectionMode:'M5_FRESH_G1', signalRejectedReason:null};
      return true;
    }
    finalize('LOSS','m5_g1_disabled');
    return true;
  }

  if (operation.status === 'MG1') {
    operation.g1 = stage;
    if (r === 'WIN') { finalize('WIN_G1'); return true; }
    if (r === 'DRAW') { finalize('DRAW','m5_g1_draw'); return true; }
    if (recoveryAllows(2)) {
      operation.status = 'WAIT_G2';
      operation.waitG2Since = expiryAt;
      recordOperation();
      const c = m5FreshRecoveryCandidate(expiryAt);
      startG2({generatedAt: now(), entryAt: expiryAt, timeframe:'M5'}, c, {source:'M5_FRESH_FIXED_DIRECTION', analyzedAt:now()});
      latestScan = {...(latestScan||{}), timeframe:'M5', entryAt:expiryAt, signalAccepted:true, best:c, selectionMode:'M5_FRESH_G2', signalRejectedReason:null};
      return true;
    }
    finalize('LOSS','m5_g1_loss');
    return true;
  }

  operation.g2 = stage;
  if (r === 'WIN') finalize('WIN_G2');
  else if (r === 'DRAW') finalize('DRAW','m5_g2_draw');
  else finalize('LOSS','m5_g2_loss');
  return true;
}

function m5FreshScan(boundary) {
  if (currentEnginePrefs().engineSource === "QUOTEX" ? quotexFeedState !== "READY" : !connected) return;
  if (activeEngineKey && engines[activeEngineKey]) engines[activeEngineKey].lastScanAt = now();
  if (!operation && !engineAcceptsNewSignals()) return;
  // v3.20.40: FINALIZED é histórico, não operação ativa.
  // Auto-limpa qualquer estado residual antes de aplicar o active_operation gate.
  if (String(operation?.status || "").toUpperCase() === "FINALIZED") {
    operation = null;
    saveState();
  }
  if (operation) {
    latestScan = {
      ...(latestScan || {}), event:'scan', scannerId:'NEXUS-CLOUD-v3.20.45-M5-INVERSE',
      timeframe:'M5', generatedAt:now(), boundary, signalAccepted:false,
      signalRejectedReason:'active_operation', best: operation.g2 || operation.g1 || operation.direct || null
    };
    return;
  }

  const scheduledEntryAt = m5FreshNextEntryAt(boundary);
  const isPrepBoundary = Number(scheduledEntryAt) === Number(boundary) + M5;
  if (!isPrepBoundary) {
    latestScan = {
      event:'scan', scannerId:'NEXUS-CLOUD-v3.20.45-M5-INVERSE', timeframe:'M5',
      generatedAt:now(), boundary, entryAt:scheduledEntryAt, signalAccepted:false,
      signalRejectedReason:'waiting_m5_fresh_cycle', opportunities:[]
    };
    return;
  }

  if (Number(lastTimedEntryAt) === Number(scheduledEntryAt)) return;

  const liveAssets = (currentEnginePrefs().engineSource === "QUOTEX"
    ? quotexKnownAssets("M5")
    : [...new Set(ACTIVES.values())])
    .filter(asset=>executionMarketAllowed({asset,isOtc:String(asset).toUpperCase().endsWith("-OTC") || market[asset]?.isOtc}));
  let opportunities = liveAssets
    .map(asset => m5FreshCandidate(asset, boundary))
    .filter(Boolean)
    .filter(executionMarketAllowed)
    .filter(entryMarketAvailable)
    .filter(o => !pairIsQuarantined(o.asset))
    .sort((a,b) => (Number(b.qualityScore) || 0) - (Number(a.qualityScore) || 0) || (b.confidence - a.confidence) || (b.edge - a.edge));

  const silentFor = Number(lastSequenceEndAt) > 0 ? Number(scheduledEntryAt) - Number(lastSequenceEndAt) : 0;
  let fallbackUsed = false;
  if (!opportunities.length && silentFor >= M15) {
    opportunities = liveAssets
      .map(asset => m5FreshCandidate(asset, boundary, {relaxed:true}))
      .filter(Boolean)
      .filter(executionMarketAllowed)
      // Mesmo comportamento do caminho principal: REGULAR não é bloqueado
      // pelo gate operacional; OTC mantém entryMarketAvailable.
      .filter(entryMarketAvailable)
      .filter(o => !pairIsQuarantined(o.asset))
      .sort((a,b) => (Number(b.qualityScore) || 0) - (Number(a.qualityScore) || 0) || (b.confidence - a.confidence) || (b.edge - a.edge));
    fallbackUsed = opportunities.length > 0;
  }

  // v3.20.43 — inversão EXCLUSIVA do M5.
  // A seleção continua sendo feita com a análise original, mas a direção
  // apresentada/executada no M5 é invertida: CALL -> PUT e PUT -> CALL.
  // O M1 não passa por este motor e permanece intocado.
  const invertedOpportunities = opportunities
    .map(directInverseCandidate)
    .filter(Boolean)
    .filter(o => repeatGuardAllows(o, boundary));
  const best = invertedOpportunities[0] || null;
  latestScan = {
    event:'scan', scannerId:'NEXUS-CLOUD-v3.20.45-M5-INVERSE', timeframe:'M5',
    generatedAt:boundary, receivedAt:now(), boundary, entryAt:scheduledEntryAt,
    deadlineAt:scheduledEntryAt - 4000, expiryBars:1,
    monitored:liveAssets.length, opportunities:invertedOpportunities, best,
    signalAccepted:false,
    signalRejectedReason: best ? null : 'no_m5_fresh_candidate',
    selectionMode:fallbackUsed?'M5_FRESH_NATIVE_300_M15_FALLBACK':'M5_FRESH_NATIVE_300_M15'
  };

  if (!best) return;

  const started = startDirect({...latestScan, entryAt:scheduledEntryAt}, best);
  if (!started) {
    latestScan = {
      ...latestScan,
      signalAccepted:false,
      signalRejectedReason:operation ? 'active_operation' : 'direct_start_blocked',
      best:operation ? (operation.g2 || operation.g1 || operation.direct) : best
    };
    saveState();
    return;
  }
  lastTimedEntryAt = scheduledEntryAt;
  latestScan = {...latestScan, signalAccepted:true, signalRejectedReason:null};
  saveState();
}

function m5FreshTick() {
  const source = normalizeEngineSource(currentEnginePrefs().engineSource);
  if (source === "QUOTEX" ? quotexFeedState !== "READY" : !connected) return;
  restorePendingOperationForActiveProfile();
  // v3.20.40: limpa operação M5 já encerrada que tenha sobrevivido no estado.
  if (String(operation?.status || "").toUpperCase() === "FINALIZED") {
    operation = null;
    saveState();
  }
  m5FreshResolveOperation();
  // Missing results remain pending and retry the exact candle interval.
  if (operation) recoverStuckOperation();
  if (operation) return;

  const boundary = m5FreshBoundary();
  if (boundary <= 0) return;

  // O M5 novo so trabalha quando existe historico nativo de 300s suficiente.
  const liveAssets = source === "QUOTEX" ? quotexKnownAssets("M5") : [...new Set(ACTIVES.values())];
  const m5Store = candleStoreFor(source, "M5");
  const ready = liveAssets.some(a => (m5Store[a] || []).filter(c => Number(c.to) <= boundary).length >= 80);
  if (!ready) {
    latestScan = {
      event:'scan', scannerId:'NEXUS-CLOUD-v3.20.45-M5-INVERSE', timeframe:'M5',
      generatedAt:now(), boundary, signalAccepted:false, signalRejectedReason:'warming_m5_native_history', opportunities:[]
    };
    return;
  }

  // Uma analise por fronteira M5. Se a primeira tentativa nao achou candidato,
  // pode reavaliar no mesmo boundary enquanto a entrada futura ainda nao foi enviada.
  if (boundary !== lastScanBoundary) {
    lastScanBoundary = boundary;
    m5FreshScan(boundary);
    return;
  }

  const target = m5FreshNextEntryAt(boundary);
  if (!operation && Number(lastTimedEntryAt) !== Number(target) && Number(target) === Number(boundary) + M5) {
    m5FreshScan(boundary);
  }
}

function scanEngineTick() {
  if (currentEnginePrefs().engineSource === "QUOTEX" ? quotexFeedState !== "READY" : !connected) return;

  restorePendingOperationForActiveProfile();
  updateG1Preview();
  resolveRecoveryTests();
  resolveOperation();
  recoverStuckOperation();
  activateQueuedDirectIfFree();

  // Se o websocket aparenta conectado mas parou de entregar candles ao vivo,
  // força uma sessão nova em vez de deixar o NEXUS eternamente "online" sem dados.
  if (currentEnginePrefs().engineSource !== "QUOTEX" && lastLiveCandleAt > 0 && now() - lastLiveCandleAt > FEED_STALE_MS) {
    forceIqReconnect("live_candle_feed_stale");
    return;
  }
  if (currentEnginePrefs().engineSource === "QUOTEX" && quotexLastCandleAt > 0 && now() - quotexLastCandleAt > FEED_STALE_MS) {
    return;
  }

  const boundary = currentStrategyBoundary();
  if (boundary <= 0) return;

  // v3.20.20: ACTIVES cresce durante a sessão quando a IQ anuncia novos ativos.
  // ASSETS é apenas o snapshot inicial e podia deixar o watchdog M5 sem rodar
  // mesmo com dezenas de pares dinâmicos já visíveis no Radar.
  const liveAssets = currentEnginePrefs().engineSource === "QUOTEX"
    ? quotexKnownAssets(strategyTimeframe())
    : [...new Set(ACTIVES.values())];
  const activeStore = activeCandleStore(strategyTimeframe());
  const assetsWithHistory = liveAssets.filter(a => (activeStore[a] || []).length >= 80).length;
  if (assetsWithHistory <= 0) return;

  const scheduledEntryAt = nextTimedEntryAt(boundary);
  const scanLead = strategyTimeframe() === "M5" ? M5 : M1;
  const isPreparationMinute = scheduledEntryAt === Number(boundary) + scanLead;
  const slotStillPending =
    isPreparationMinute &&
    Number(lastTimedEntryAt) !== Number(scheduledEntryAt);

  // Cada motor precisa processar exatamente a fronteira atual.
  // Usar apenas boundary > lastScanBoundary podia congelar um timeframe
  // depois de restart/estado persistido com fronteira futura.
  if (boundary !== lastScanBoundary) {
    lastScanBoundary = boundary;
    scan(boundary);
    return;
  }

  // v3.8+ preservado na v3.11: se a primeira tentativa aconteceu enquanto a
  // operação/G1 anterior ainda finalizava, reanalisa o MESMO minuto assim que
  // ficar livre. Isso evita pular slots como 22:06 / 22:15.
  if (slotStillPending && !operation) {
    scan(boundary);
  }
}



// v3.20.40 — reconciliador de resultados independente do APK e do estado
// ativo do motor. Corrige registros PENDING expirados usando os candles já
// recebidos pelo Cloud. Isso evita que uma linha antiga permaneça "EM ANDAMENTO"
// quando o motor já seguiu para outras operações.
// Rate-limited requests target the original candle interval, including after restart.
const deferredHistoryRequests = new Map();
let lastDeferredHistoryRequestAt = 0;
function requestDeferredStageHistory(row, stage, tf, asset) {
  const t = now(), expiryAt = Number(stage?.expiryAt || 0);
  if (!expiryAt || t < expiryAt || !connected || !ws || ws.readyState !== WebSocket.OPEN) return false;
  const key = `${row.id}:${stage.entryAt}`;
  if (t-lastDeferredHistoryRequestAt < 1000 || t-Number(deferredHistoryRequests.get(key)||0) < 15000) return false;
  const activeId = Number(ASSET_TO_ID.get(asset) ?? market[asset]?.activeId);
  if (!Number.isFinite(activeId)) return false;
  if (deferredHistoryRequests.size > 2000) deferredHistoryRequests.clear();
  deferredHistoryRequests.set(key,t);lastDeferredHistoryRequestAt=t;
  send({name:"sendMessage",msg:{name:"get-candles",version:"2.0",body:{
    active_id:activeId,size:tf === "M5" ? 300 : 60,to:Math.floor(expiryAt/1000)+1,count:4
  }},request_id:`${tf === "M5" ? "hist5" : "hist"}-${activeId}-deferred-result-${t}`});
  return true;
}
let lastHistoryReconcileAt = 0;
function reconcileExpiredHistoryRows() {
  const t = now();
  if (t - lastHistoryReconcileAt < 1000) return false;
  lastHistoryReconcileAt = t;

  const activeIds = new Set(Object.values(engines).flatMap(e=>[e.operation?.id,e.queuedDirect?.id]).filter(Boolean).map(String));

  let changed = false;
  for (const row of history) {
    if (!row?.id || activeIds.has(String(row.id))) continue;
    if (String(row.result || 'PENDING').toUpperCase() !== 'PENDING') continue;

    const tf = String(row.timeframe || row.direct?.timeframe || 'M1').toUpperCase() === 'M5' ? 'M5' : 'M1';
    const duration = tf === 'M5' ? M5 : M1;
    const source = normalizeEngineSource(row.engineSource || (String(row.profileKey || "").startsWith("QUOTEX:") ? "QUOTEX" : "CURRENT"));
    const store = candleStoreFor(source, tf);
    const asset = row.asset || row.direct?.asset;
    const rows = store[asset] || [];
    if (!asset) continue;

    const settleStage = (stage) => {
      if (!stage || String(stage.result || 'PENDING').toUpperCase() !== 'PENDING') return false;
      const entryAt = Number(stage.entryAt || 0);
      const expiryAt = Number(stage.expiryAt || (entryAt + duration));
      if (!entryAt || t < expiryAt + RESULT_SETTLE_DELAY_MS) return false;
      const ref = rows.find(c => Number(c.from) === entryAt - duration);
      const out = rows.find(c => Number(c.from) === entryAt);
      const confirmed = ref && out && confirmedStagePrices({...stage,timeframe:tf,asset,expiryAt}, true);
      if (!confirmed) {
        requestDeferredStageHistory(row, stage, tf, asset);
        return false;
      }
      const {entry,exit} = confirmed;
      stage.entryPrice = entry;
      stage.referencePrice = entry;
      stage.exitPrice = exit;
      stage.finalPrice = exit;
      stage.priceDelta = exit - entry;
      stage.result = tradeResult(stage.direction, entry, exit);
      stage.resultTimestamp = expiryAt;
      stage.resultRule = `${tf}_CLOUD_HISTORY_RECONCILER`;
      return true;
    };

    let rowChanged = false;
    rowChanged = settleStage(row.direct) || rowChanged;
    rowChanged = settleStage(row.g1) || rowChanged;
    rowChanged = settleStage(row.g2) || rowChanged;

    const d = String(row.direct?.result || '').toUpperCase();
    const g1 = String(row.g1?.result || '').toUpperCase();
    const g2 = String(row.g2?.result || '').toUpperCase();
    const rec = String(row.recoveryMode || 'NONE').toUpperCase();
    let final = null;
    if (d === 'WIN') final = 'WIN_DIRECT';
    else if (d === 'DRAW') final = 'DRAW';
    else if (d === 'LOSS') {
      if (rec === 'NONE') final = 'LOSS';
      else if (g1 === 'WIN') final = 'WIN_G1';
      else if (g1 === 'DRAW') final = 'DRAW';
      else if (g1 === 'LOSS') {
        if (rec === 'G1') final = 'LOSS';
        else if (g2 === 'WIN') final = 'WIN_G2';
        else if (g2 === 'DRAW') final = 'DRAW';
        else if (g2 === 'LOSS') final = 'LOSS';
      }
    }

    if (final) {
      row.result = final;
      row.status = 'FINALIZED';
      row.awaitingData = false;
      row.reason = 'confirmed_history_reconciliation';
      row.finalizedAt = Math.max(
        Number(row.g2?.resultTimestamp || 0),
        Number(row.g1?.resultTimestamp || 0),
        Number(row.direct?.resultTimestamp || 0),
        t
      );
      rowChanged = true;
    }

    // Never invent a recovery entry which was not emitted before the release.
    if (!final && row.releasedAt && d === 'LOSS' &&
        ((rec !== 'NONE' && !row.g1) || (rec === 'G2' && g1 === 'LOSS' && !row.g2)) &&
        row.reason !== 'recovery_not_executed') {
      row.reason = 'recovery_not_executed';
      row.awaitingData = false;
      rowChanged = true;
    }
    if (rowChanged) {
      row.updatedAt = t;
      archiveHistoryRecord(row);
      changed = true;
    }
  }

  if (changed) {
    saveState();
  }
  return changed;
}

function scanWatchdogTick() {
  if (!connected && quotexFeedState !== "READY") return;

  reconcileExpiredHistoryRows();
  const tickAt = now();

  // M1 e M5 são supervisionados pelo Cloud, independentemente do navegador.
  // Se um motor livre ficar sem varrer por tempo anormal, rearmamos somente
  // a fronteira de scan. Operações PENDING continuam preservadas/reconciliadas.
  for (const key of runnableEngineKeys()) {
    try {
      enterEngine(key);
      const state = engines[activeEngineKey];
      if (state) {
        state.lastTickAt = tickAt;
        const tf = strategyTimeframe();
        const stallLimit = tf === "M5" ? ENGINE_SCAN_STALL_M5_MS : ENGINE_SCAN_STALL_M1_MS;
        const lastScan = Number(state.lastScanAt || state.latestScan?.receivedAt || state.latestScan?.generatedAt || 0);
        if (!operation && !queuedDirect && lastScan > 0 && tickAt - lastScan > stallLimit) {
          lastScanBoundary = 0;
          state.lastScanBoundary = 0;
          state.watchdogRecoveries = Number(state.watchdogRecoveries || 0) + 1;
          console.warn(`NEXUS ${activeEngineKey} • watchdog rearmou scanner após silêncio`);
        }
      }

      if (strategyTimeframe() === "M5") m5FreshTick();
      else scanEngineTick();
    } catch (e) {
      console.error(`NEXUS ${key} watchdog:`, e.message);
    } finally {
      syncActiveEngine();
    }
  }
  leaveEngine();
}
function startScanWatchdog() {
  clearInterval(scanWatchdog);
  scanWatchdog = setInterval(scanWatchdogTick, SCAN_WATCHDOG_INTERVAL_MS);
  setTimeout(scanWatchdogTick, 700);
}

function payoutFromCommission(value) {
  let c = Number(value);
  if (!Number.isFinite(c)) return null;
  if (c >= 0 && c <= 1) c *= 100;
  return Math.round(Math.max(0, Math.min(100, 100 - c)));
}

function requestMarketMeta() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  // Current IQ instrument catalogue (binary/turbo/blitz).
  send({
    name: "sendMessage",
    msg: {
      name: "get-initialization-data",
      version: "4.0",
      body: {}
    },
    request_id: "nexus-market-meta"
  });

  // Digital uses its own catalogue endpoint.
  send({
    name: "sendMessage",
    msg: {
      name: "digital-option-instruments.get-underlying-list",
      version: "3.0",
      body: { filter_suspended:true }
    },
    request_id: "nexus-digital-underlyings"
  });

  // Payout/commission is supplied independently from the instrument catalogue.
  for (const instrumentType of IQ_OPTION_PRODUCTS) {
    send({
      name: "sendMessage",
      msg: {
        name: "trading-settings.get-trading-group-params",
        version: "2.0",
        body: { instrument_type:instrumentType }
      },
      request_id: `nexus-profit-${instrumentType}`
    });
  }
}

function subscribeCommission() {
  // A IQ publica comissões separadas por tipo de instrumento. OTC/turbo já
  // funcionava; Mercado regular também precisa do canal binary-option para
  // manter payout atual e passar pelo mesmo gate rígido de disponibilidade.
  for (const instrumentType of IQ_OPTION_PRODUCTS) {
    send({
      name: "subscribeMessage",
      msg: {
        name: "commission-changed",
        params: {
          routingFilters: {
            instrument_type: instrumentType
          }
        },
        version: "1.0"
      },
      request_id: `nexus-${instrumentType}-commission`
    });
  }
}

function subscribeActive(activeId, asset) {
  const nowSec = Math.floor(Date.now() / 1000);

  // M1 nativo — fluxo existente, preservado.
  send({
    name: "subscribeMessage",
    msg: {
      name: "candle-generated",
      params: { routingFilters: { active_id: activeId, size: 60 } }
    },
    request_id: `sub-m1-${activeId}`
  });

  send({
    name: "sendMessage",
    msg: {
      name: "get-candles",
      version: "2.0",
      body: { active_id: activeId, size: 60, to: nowSec, count: 360 }
    },
    request_id: `hist-${activeId}-${asset.replace("/", "")}`
  });

  // v3.20.33 — M5 nativo, igual à arquitetura do NEXUS v6.3.4.
  send({
    name: "subscribeMessage",
    msg: {
      name: "candle-generated",
      params: { routingFilters: { active_id: activeId, size: 300 } }
    },
    request_id: `sub-m5-${activeId}`
  });

  send({
    name: "sendMessage",
    msg: {
      name: "get-candles",
      version: "2.0",
      body: { active_id: activeId, size: 300, to: nowSec, count: 260 }
    },
    request_id: `hist5-${activeId}-${asset.replace("/", "")}`
  });
}

function subscribeMarket() {
  for (const [activeId, asset] of ACTIVES.entries()) {
    subscribeActive(activeId, asset);
  }
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function emitInitialization(msg) {
  recordIqRawDiagnostic("initialization",msg,"nexus-market-meta");
  const sources = [
    ["binary-option", msg?.binary?.actives],
    ["turbo-option", msg?.turbo?.actives],
    ["blitz-option", msg?.blitz?.actives]
  ].filter(([,x]) => x && typeof x === "object");

  if (!sources.length) return;

  resetProductListing("binary-option");
  resetProductListing("turbo-option");
  resetProductListing("blitz-option");

  for (const [instrumentType, source] of sources) {
    for (const [idRaw, a] of Object.entries(source)) {
      const activeId = Number(idRaw);
      const asset = iqCodeToAsset(a?.name || a?.description || a?.ticker);
      if (!asset) continue;

      const changed = registerActive(activeId, asset);
      if (changed) subscribeActive(activeId, asset);

      const product = ensureProductState(asset, instrumentType);
      if (!product) continue;

      const enabled = a?.enabled !== false;
      const suspended = a?.is_suspended === true;
      const commission = a?.option?.profit?.commission;
      const payout = payoutFromCommission(commission);
      const schedule = Array.isArray(a?.schedule) ? a.schedule : [];
      const scheduleOpen = scheduleWindowOpen({schedule});
      const officiallyOpen = !suspended && enabled && (scheduleOpen === null ? true : scheduleOpen);

      Object.assign(product,{
        listedNow:true,
        listedAt:now(),
        open:officiallyOpen,
        schedule,
        metaUpdatedAt:now()
      });
      if (payout !== null) {
        product.payout=payout;
        product.payoutUpdatedAt=now();
      }
      refreshMarketAggregate(asset);
    }
  }

  for (const asset of new Set(ACTIVES.values())) refreshMarketAggregate(asset);

  const discovered = [...new Set(ACTIVES.values())];
  console.log(
    `NEXUS • initialization: ${discovered.filter(a => !market[a]?.isOtc).length} regulares / ` +
    `${discovered.filter(a => market[a]?.isOtc).length} OTC mapeados`
  );
}

function emitDigitalUnderlyings(msg) {
  recordIqRawDiagnostic("digital",msg,"nexus-digital-underlyings");
  resetProductListing("digital-option");
  const rows = Array.isArray(msg?.underlying) ? msg.underlying
    : Array.isArray(msg?.underlyings) ? msg.underlyings
    : Array.isArray(msg?.data) ? msg.data
    : [];

  for (const row of rows) {
    const activeId = Number(row?.active_id ?? row?.activeId ?? row?.id);
    let asset = Number.isFinite(activeId) ? ACTIVES.get(activeId) : null;
    if (!asset) asset = iqCodeToAsset(row?.underlying || row?.name || row?.ticker || row?.symbol);
    if (!asset) continue;

    if (Number.isFinite(activeId) && ACTIVES.get(activeId) !== asset) {
      const changed=registerActive(activeId,asset);
      if(changed) subscribeActive(activeId,asset);
    }
    if (!market[asset]) continue;

    const product = ensureProductState(asset,"digital-option");
    const schedule = Array.isArray(row?.schedule) ? row.schedule : [];
    const scheduleOpen = scheduleWindowOpen({schedule});
    const enabled = row?.enabled !== false && row?.is_suspended !== true;
    Object.assign(product,{
      listedNow:true,
      listedAt:now(),
      open:enabled && (scheduleOpen === null ? true : scheduleOpen),
      schedule,
      metaUpdatedAt:now()
    });
    const rawPayout = row?.payout ?? row?.profit ?? row?.profit_percent;
    const payout = Number(rawPayout);
    if (Number.isFinite(payout)) {
      product.payout = payout <= 1 ? Math.round(payout*100) : Math.round(payout);
      product.payoutUpdatedAt=now();
    }
    refreshMarketAggregate(asset);
  }
  for (const asset of new Set(ACTIVES.values())) refreshMarketAggregate(asset);
}

function emitTradingGroupParams(msg, requestId="") {
  const type=String(requestId||"").match(/^nexus-profit-(turbo-option|binary-option|digital-option|blitz-option)$/)?.[1] || "";
  if(!type) return;

  const rows = type === "digital-option"
    ? (Array.isArray(msg?.spot_profits) ? msg.spot_profits : [])
    : (Array.isArray(msg?.commissions) ? msg.commissions : []);

  for(const row of rows){
    const activeId=Number(row?.active_id ?? row?.activeId);
    const asset=ACTIVES.get(activeId);
    if(!asset || !market[asset]) continue;

    let payout=null;
    if(type==="digital-option"){
      const raw=Number(row?.profit);
      if(Number.isFinite(raw)) payout=raw<=1?Math.round(raw*100):Math.round(raw);
    } else {
      payout=payoutFromCommission(row?.value);
    }
    if(payout===null) continue;

    const product=ensureProductState(asset,type);
    if(!product) continue;
    product.payout=payout;
    product.payoutUpdatedAt=now();
    refreshMarketAggregate(asset);
  }
}

function emitBlitzInstruments(msg) {
  recordIqRawDiagnostic("blitz",msg,"nexus-blitz-instruments");
  resetProductListing("blitz-option");
  const rows = Array.isArray(msg?.instruments) ? msg.instruments
    : Array.isArray(msg?.data) ? msg.data
    : Array.isArray(msg) ? msg
    : [];

  for (const row of rows) {
    const asset = iqCodeToAsset(row?.underlying || row?.name || row?.ticker || row?.symbol || row?.id);
    if (!asset) continue;
    const activeId = Number(row?.active_id ?? row?.activeId);
    if (Number.isFinite(activeId)) {
      const changed=registerActive(activeId,asset);
      if (changed) subscribeActive(activeId,asset);
    }
    if (!market[asset]) continue;

    const product=ensureProductState(asset,"blitz-option");
    const schedule=Array.isArray(row?.schedule)?row.schedule:[];
    const scheduleOpen=scheduleWindowOpen({schedule});
    const enabled=row?.enabled !== false && row?.is_suspended !== true;
    Object.assign(product,{
      listedNow:true,
      listedAt:now(),
      open:enabled && (scheduleOpen === null ? true : scheduleOpen),
      schedule,
      metaUpdatedAt:now()
    });
    const rawPayout=row?.payout ?? row?.profit ?? row?.profit_percent;
    const payout=Number(rawPayout);
    if(Number.isFinite(payout)){
      product.payout=payout<=1?Math.round(payout*100):Math.round(payout);
      product.payoutUpdatedAt=now();
    }
    refreshMarketAggregate(asset);
  }
  for (const asset of new Set(ACTIVES.values())) refreshMarketAggregate(asset);
}

function emitCommission(msg, requestId = "") {
  recordIqRawDiagnostic("commission",msg,requestId);
  const activeId = Number(msg?.active_id);
  const asset = ACTIVES.get(activeId);
  if (!asset) return;

  const payout = payoutFromCommission(msg?.commission?.value);
  if (payout === null) return;

  const fromPayload=String(msg?.instrument_type || msg?.instrumentType || msg?.type || "").toLowerCase();
  const fromRequest=String(requestId||"").match(/^nexus-(turbo-option|binary-option|digital-option|blitz-option)-commission$/)?.[1] || "";
  const instrumentType=IQ_OPTION_PRODUCTS.includes(fromPayload)?fromPayload:fromRequest;

  if (instrumentType) {
    const product=ensureProductState(asset,instrumentType);
    if(product){
      product.payout=payout;
      product.payoutUpdatedAt=now();
      // Uma comissão ao vivo prova que o produto está sendo anunciado pela IQ,
      // mas não força open=true se a fonte de agenda/lista o marcou fechado.
      if(!product.metaUpdatedAt) product.metaUpdatedAt=now();
    }
  } else {
    // Compatibilidade defensiva: se a IQ omitir o tipo, atualiza somente
    // produtos que já estão listados para não abrir um mercado inexistente.
    for(const product of Object.values(market[asset]?.products||{})){
      if(product?.listedNow===true){
        product.payout=payout;
        product.payoutUpdatedAt=now();
      }
    }
  }
  refreshMarketAggregate(asset);
}

function handleHistory(root) {
  const requestId = String(root.request_id || "");
  // Aceita tanto o histórico inicial quanto as requisições de recuperação
  // de resultado (hist-<id>-operation-recovery-* / hist5-...). Antes o regex
  // exigia um "-" depois do ID; o request de recovery usa exatamente esse
  // formato e deve cair no mesmo handler, como ocorre com o fluxo OTC.
  const m5Match = requestId.match(/^hist5-(\d+)(?:-|$)/);
  const m1Match = requestId.match(/^hist-(\d+)(?:-|$)/);
  const match = m5Match || m1Match;
  if (!match) return;

  const activeId = Number(match[1]);
  const asset = ACTIVES.get(activeId);
  if (!asset) return;

  const isM5History = Boolean(m5Match);
  const rows = Array.isArray(root.msg?.candles)
    ? root.msg.candles
    : Array.isArray(root.msg?.data)
    ? root.msg.data
    : Array.isArray(root.msg)
    ? root.msg
    : [];

  for (const row of rows) {
    const c = normalizeCandle(asset, row, isM5History ? M5 : M1);
    if (!c) continue;
    c.confirmed = c.to <= now();
    if (isM5History) upsertM5Candle(asset, c);
    else upsertCandle(asset, c);
  }

  // Resolve cada engine com sua fonte própria. O M1 nunca lê candlesM5.
  forEachEngineContext(() => {
    updateG1Preview();
    resolveRecoveryTests();
    if (strategyTimeframe() === "M5") m5FreshResolveOperation();
    else resolveOperation();
    if (strategyTimeframe() === "M1") recoverStuckOperation();
  });
}

function handleLiveCandle(msg) {
  const activeId = Number(msg?.active_id);
  const asset = ACTIVES.get(activeId);
  if (!asset) return;

  const candleSize = Number(msg?.size) === 300 ? 300 : 60;
  const isM5Candle = candleSize === 300;

  // TEMP DIAGNOSTIC — prove which mapped assets are actually receiving live candles.
  const diagnosticSecond = Math.floor(now() / 1000);
  const diagnosticKey = `${asset}:${candleSize}`;
  handleLiveCandle._diagnosticAt ||= new Map();
  if (diagnosticSecond - Number(handleLiveCandle._diagnosticAt.get(diagnosticKey) || 0) >= 60) {
    handleLiveCandle._diagnosticAt.set(diagnosticKey, diagnosticSecond);
    console.log(
      `NEXUS CANDLE DIAG • active_id=${activeId} • ${asset} • ${market[asset]?.isOtc ? "OTC" : "REGULAR"} • ${isM5Candle ? "M5" : "M1"} • ts=${Number(msg?.to || msg?.at || msg?.from || 0)}`
    );
  }
  const c = normalizeCandle(asset, msg, isM5Candle ? M5 : M1);
  if (!c) return;

  lastLiveCandleAt = now();
  c.confirmed = c.to <= now();

  if (isM5Candle) upsertM5Candle(asset, c);
  else upsertCandle(asset, c);

  // Frescor de mercado continua podendo ser alimentado por qualquer feed vivo.
  market[asset] = {
    ...market[asset],
    updatedAt: now(),
    lastCandleAt: Number(c.to) || now()
  };

  // Cada engine resolve seus próprios estágios usando a fonte correspondente.
  forEachEngineContext(() => {
    if (operation?.status === "DIRECT" && operation.asset === asset) {
      updateG1Preview();
    }
    resolveRecoveryTests();
    if (strategyTimeframe() === "M5") m5FreshResolveOperation();
    else resolveOperation();
    if (strategyTimeframe() === "M1") recoverStuckOperation();
  });

  // v3.20.40 — gatilho M5 dirigido pela própria vela da IQ, como no motor
  // antigo que funcionava. A chegada de uma nova vela nativa de 300 s marca
  // a fronteira M5: analisamos a vela que acabou de fechar e reservamos o
  // DIRECT para a próxima fronteira. O watchdog continua apenas como fallback.

  if (isM5Candle) {
    forEachEngineContext(tf => {
      if (tf !== "M5") return;
      const boundary = Number(c.from);
      if (boundary > 0 && boundary % M5 === 0) {
        if (boundary !== lastScanBoundary) lastScanBoundary = boundary;
        const target = m5FreshNextEntryAt(boundary);
        if (!operation && Number(target) === boundary + M5 && Number(lastTimedEntryAt) !== Number(target)) m5FreshScan(boundary);
      }
    });
  }
}

function handleSocketMessage(raw) {
  let root;
  try {
    root = JSON.parse(String(raw));
  } catch {
    return;
  }

  const name = String(root.name || "");
  recordIqMessageEnvelope(root);

  if (!connected && ["profile", "timeSync", "heartbeat"].includes(name)) {
    connected = true;
    reconnectAttempt = 0;
    lastLiveCandleAt = now();
    subscribeMarket();
    requestMarketMeta();
    subscribeCommission();

    clearInterval(metaTimer);
    metaTimer = setInterval(requestMarketMeta, 20 * 1000);
    startScanWatchdog();

    console.log("NEXUS Cloud • IQ Option conectada");
  }

  if (name === "initialization-data") {
    emitInitialization(root.msg || {});
    return;
  }

  if (String(root.request_id || "") === "nexus-digital-underlyings") {
    emitDigitalUnderlyings(root.msg || {});
    return;
  }

  if (String(root.request_id || "") === "nexus-blitz-instruments") {
    emitBlitzInstruments(root.msg || {});
    return;
  }

  if (/^nexus-profit-(turbo-option|binary-option|digital-option|blitz-option)$/.test(String(root.request_id || ""))) {
    emitTradingGroupParams(root.msg || {}, root.request_id || "");
    return;
  }

  if (name === "commission-changed") {
    emitCommission(root.msg || {}, root.request_id || "");
    return;
  }

  if (name === "candles") {
    handleHistory(root);
    return;
  }

  if (name === "candle-generated") {
    handleLiveCandle(root.msg || {});
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;

  const delays = [2000, 4000, 8000, 15000, 30000];
  const delay = delays[Math.min(reconnectAttempt, delays.length - 1)];
  reconnectAttempt++;

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startIq().catch(err => {
      console.error("Reconexão:", err.message);
      scheduleReconnect();
    });
  }, delay);
}

async function login() {
  if (!IQ_IDENTIFIER || !IQ_PASSWORD) {
    throw new Error("Configure IQ_IDENTIFIER e IQ_PASSWORD na nuvem.");
  }

  const body = new URLSearchParams();
  body.set("identifier", IQ_IDENTIFIER);
  body.set("password", IQ_PASSWORD);

  const response = await fetch(LOGIN_URL, {
    method: "POST",
    headers: {
      "Accept": "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "NEXUS-Cloud/1.0"
    },
    body
  });

  const raw = await response.text();
  let json = {};
  try { json = raw ? JSON.parse(raw) : {}; } catch {}

  if (!response.ok) {
    throw new Error(`IQ Option recusou o login (HTTP ${response.status}).`);
  }

  const token = String(json.ssid || json?.data?.ssid || "");
  if (!token) {
    throw new Error(json.message || json.description || "SSID não recebido.");
  }

  return token;
}

async function startIq() {
  if (ws) {
    try { ws.close(); } catch {}
    ws = null;
  }

  connected = false;
  lastLiveCandleAt = 0;
  lastOperationHistoryRequestAt = 0;
  clearInterval(metaTimer);
  metaTimer = null;

  ssid = await login();

  ws = new WebSocket(WS_URL, {
    headers: {
      Origin: "https://iqoption.com",
      "User-Agent": "NEXUS-Cloud/1.0"
    }
  });

  ws.on("open", () => {
    send({ name: "ssid", msg: ssid });
  });

  ws.on("message", handleSocketMessage);

  ws.on("close", () => {
    connected = false;
    lastLiveCandleAt = 0;
    lastOperationHistoryRequestAt = 0;
    clearInterval(metaTimer);
    metaTimer = null;
    clearInterval(scanWatchdog);
    scanWatchdog = null;
    console.log("IQ Option desconectada • tentando reconectar");
    scheduleReconnect();
  });

  ws.on("error", err => {
    connected = false;
    console.error("WebSocket:", err.message);
  });
}


function buildStats(rows = history) {
  const finalized = rows.filter(x =>
    ["WIN_DIRECT", "WIN_G1", "WIN_G2", "LOSS", "DRAW"].includes(String(x.result))
  );

  const direct = finalized.filter(x => x.result === "WIN_DIRECT").length;
  const g1 = finalized.filter(x => x.result === "WIN_G1").length;
  const g2 = finalized.filter(x => x.result === "WIN_G2").length;
  const losses = finalized.filter(x => x.result === "LOSS").length;
  const draws = finalized.filter(x => x.result === "DRAW").length;
  const resolved = direct + g1 + g2 + losses;


  return {
    winDirect: direct,
    winG1: g1,
    winG2: g2,
    losses,
    draws,
    resolved,
    accuracy: resolved
      ? Number((((direct + g1 + g2) / resolved) * 100).toFixed(1))
      : 0
  };
}

function normalizeHistoryFilter(value, allowed, fallback) {
  const v = String(value || fallback).toUpperCase();
  return allowed.includes(v) ? v : fallback;
}

function projectHistoryRow(row, recovery = "G2") {
  if (!row) return row;
  const rec = normalizeHistoryFilter(recovery, ["NONE", "G1", "G2"], "G2");
  const d = String(row?.direct?.result || "").toUpperCase();
  const g1 = String(row?.g1?.result || "").toUpperCase();
  const g2 = String(row?.g2?.result || "").toUpperCase();
  const original = String(row?.result || "PENDING").toUpperCase();
  let result = "PENDING";

  if (d === "WIN") result = "WIN_DIRECT";
  else if (d === "DRAW") result = "DRAW";
  else if (d === "LOSS") {
    if (rec === "NONE") result = "LOSS";
    else if (g1 === "WIN") result = "WIN_G1";
    else if (g1 === "DRAW") result = "DRAW";
    else if (g1 === "LOSS") {
      if (rec === "G1") result = "LOSS";
      else if (g2 === "WIN") result = "WIN_G2";
      else if (g2 === "DRAW") result = "DRAW";
      else if (g2 === "LOSS") result = "LOSS";
      else result = original === "LOSS" ? "LOSS" : "PENDING";
    } else result = original === "LOSS" ? "LOSS" : "PENDING";
  } else if (["WIN_DIRECT", "WIN_G1", "WIN_G2", "LOSS", "DRAW"].includes(original)) {
    if (rec === "NONE") result = original === "WIN_DIRECT" ? "WIN_DIRECT" : original === "DRAW" ? "DRAW" : "LOSS";
    else if (rec === "G1") result = original === "WIN_G2" ? "LOSS" : original;
    else result = original;
  }

  // UI phase is server-authoritative. This prevents a row whose scheduled
  // entry time has already arrived from remaining visually stuck as PREPARAR.
  // It does not settle WIN/LOSS; result remains candle-confirmation authority.
  const directEntryAt=Number(row?.direct?.entryAt||row?.createdAt||0);
  const activeStage=row?.g2 || row?.g1 || row?.direct || null;
  const activeEntryAt=Number(activeStage?.entryAt||directEntryAt||0);
  const activeExpiryAt=Number(activeStage?.expiryAt||0);
  const resolved=["WIN_DIRECT","WIN_G1","WIN_G2","LOSS","DRAW"].includes(result);
  let uiPhase="PREPARE";
  if(resolved) uiPhase="RESULT";
  else if(directEntryAt>0 && now()>=directEntryAt) uiPhase="IN_PROGRESS";
  if(!resolved && activeExpiryAt>0 && now()>=activeExpiryAt) uiPhase="AWAITING_RESULT";

  return {
    ...row,
    recoveryMode:rec,
    strategyRecovery:rec,
    result,
    uiPhase,
    uiServerTime:now(),
    uiEntryAt:activeEntryAt||directEntryAt||null,
    uiExpiryAt:activeExpiryAt||null
  };
}

function normalizedProfileKeyFromRow(row) {
  const raw = String(row?.profileKey || "").toUpperCase();
  const q = raw.match(/^QUOTEX:(M1|M5):OTC(?::(?:NONE|G1|G2))?$/);
  if (q) return `QUOTEX:${q[1]}:OTC`;
  const m = raw.match(/^(M1|M5):(REGULAR|OTC|BOTH)(?::(?:NONE|G1|G2))?$/);
  if (m) return `${m[1]}:${m[2]}`;
  return "";
}

function historyForProfile(rows,prefs) {
  // Recovery é somente visualização. O histórico real precisa continuar preso
  // ao ÚNICO motor timeframe+mercado da conta.
  //
  // Antes da remoção de BOTH, o mesmo horário podia existir duas vezes:
  // ex. M1:OTC + M1:BOTH apontando para o mesmo sinal. Agora cada slot
  // timeframe+mercado+entrada aparece uma única vez, sempre priorizando o
  // registro do perfil específico REGULAR/OTC.
  const wantedKey = profileKey(prefs);
  const tf = String(prefs?.timeframe || "M1").toUpperCase();
  const mode = String(prefs?.marketMode || "REGULAR").toUpperCase();
  const source = normalizeEngineSource(prefs?.engineSource);
  const chosen = new Map();

  const priority = row => {
    const rowKey = normalizedProfileKeyFromRow(row);
    if (rowKey === wantedKey) return 3;
    if (rowKey === `${tf}:BOTH`) return 1;
    if (!rowKey) return 2;
    return 0;
  };

  for (const row of rows) {
    const rowTf = String(row?.timeframe || row?.direct?.timeframe || "M1").toUpperCase();
    if (rowTf !== tf) continue;
    const rowSource = normalizeEngineSource(row?.engineSource || (String(row?.profileKey || "").toUpperCase().startsWith("QUOTEX:") ? "QUOTEX" : "CURRENT"));
    if (rowSource !== source) continue;

    const rowKey = normalizedProfileKeyFromRow(row);
    const rowOtc = Boolean(row?.isOtc) || String(row?.market || "").toUpperCase() === "OTC";
    const marketMatches = mode === "OTC" ? rowOtc : !rowOtc;

    if (rowKey) {
      if (rowKey !== wantedKey && rowKey !== `${tf}:BOTH`) continue;
      if (!marketMatches) continue;
    } else if (!marketMatches) {
      continue;
    }

    const entryAt = historyRowEpoch(row);
    const slotKey = `${source}|${tf}|${mode}|${entryAt}`;
    const prev = chosen.get(slotKey);
    if (!prev || priority(row) > priority(prev)) chosen.set(slotKey,row);
  }

  return [...chosen.values()].sort((a,b)=>historyRowEpoch(b)-historyRowEpoch(a));
}
function filterHistoryRows(rows = history, filters = {}) {
  const tf = normalizeHistoryFilter(filters.timeframe, ["ALL", "M1", "M5"], "ALL");
  const recovery = normalizeHistoryFilter(filters.recovery, ["ALL", "NONE", "G1", "G2"], "ALL");
  const marketFilter = normalizeHistoryFilter(filters.market, ["ALL", "REGULAR", "OTC"], "ALL");
  const base = rows.filter(row => {
    const rowTf = String(row?.timeframe || row?.direct?.timeframe || "M1").toUpperCase();
    const rowMarket = (row?.isOtc || String(row?.market || "").toUpperCase() === "OTC") ? "OTC" : "REGULAR";
    return (tf === "ALL" || rowTf === tf) && (marketFilter === "ALL" || rowMarket === marketFilter);
  });
  if (recovery === "ALL") return base;
  return base.map(row => projectHistoryRow(row, recovery));
}

function buildStatsMatrix(rowsSource = history) {
  const out = {};
  for (const tf of ["M1", "M5"]) {
    out[tf] = {};
    for (const recovery of ["NONE", "G1", "G2"]) {
      out[tf][recovery] = {};
      for (const marketFilter of ["ALL", "REGULAR", "OTC"]) {
        const rows = filterHistoryRows(rowsSource, { timeframe: tf, recovery, market: marketFilter });
        const stats = buildStats(rows);
        out[tf][recovery][marketFilter] = { ...stats, total: rows.filter(x => ["WIN_DIRECT","WIN_G1","WIN_G2","LOSS","DRAW"].includes(String(x.result))).length };
      }
    }
  }
  return out;
}

function engineStatusForUser(tf, prefs) {
  const normalizedTf = String(tf).toUpperCase() === "M5" ? "M5" : "M1";
  const state = engineData(normalizedTf, {...prefs,timeframe:normalizedTf});
  const online = normalizeEngineSource(prefs?.engineSource) === "QUOTEX" ? quotexFeedState === "READY" : connected;
  const tickAt = Number(state?.lastTickAt || 0);
  const scanAt = Number(state?.lastScanAt || state?.latestScan?.receivedAt || state?.latestScan?.generatedAt || 0);
  const stallLimit = normalizedTf === "M5" ? ENGINE_SCAN_STALL_M5_MS : ENGINE_SCAN_STALL_M1_MS;
  const stale = online && scanAt > 0 && now() - scanAt > stallLimit;
  const op = state?.queuedDirect || state?.operation || null;
  return {
    timeframe: normalizedTf,
    active: Boolean(online && !stale),
    state: !online ? "OFFLINE" : stale ? "RECOVERING" : op ? String(op.status || "ACTIVE").toUpperCase() : "SCANNING",
    operationId: op?.id || null,
    lastTickAt: tickAt,
    lastScanAt: scanAt,
    lastScanBoundary: Number(state?.lastScanBoundary || 0),
    watchdogRecoveries: Number(state?.watchdogRecoveries || 0)
  };
}

function snapshotChart(tf = config.timeframe, prefs = null) {
  const state = engineData(tf, prefs);
  const opAsset = state.operation?.asset || null;
  const scanAsset = state.latestScan?.best?.asset
    || (Array.isArray(state.latestScan?.opportunities) ? state.latestScan.opportunities[0]?.asset : null)
    || null;
  const asset = opAsset || scanAsset;
  if (!asset) return { asset: null, candles: [] };
  const source = prefs?.engineSource || state?.prefs?.engineSource || "CURRENT";
  return { asset, candles: (candleStoreFor(source, tf)[asset] || []).slice(-44), engineSource:normalizeEngineSource(source) };
}

function apiAuth(req, res, next) {
  if (!API_KEY) {
    securityLog("legacy_api_closed",req);
    return res.status(503).json({ ok:false, error:"legacy_api_disabled" });
  }

  const got = String(req.headers["x-nexus-key"] || "");
  const expected = Buffer.from(API_KEY);
  const received = Buffer.from(got);
  const valid = expected.length === received.length && crypto.timingSafeEqual(expected,received);
  if (!valid) {
    securityLog("legacy_api_unauthorized",req);
    return res.status(401).json({ ok:false, error:"unauthorized" });
  }
  next();
}

app.get("/health", rateLimit("health",120,60000), (req,res)=>{
  res.json({
    ok:true,
    nexus:"online",
    version:"3.27.6",
    iq:Boolean(connected),
    time:now(),
    iqRawDiagnostics,
    diagnostics:{
      regular:{
        M1:marketDiagnosticsSnapshot("M1","REGULAR"),
        M5:marketDiagnosticsSnapshot("M5","REGULAR")
      },
      otc:{
        M1:marketDiagnosticsSnapshot("M1","OTC"),
        M5:marketDiagnosticsSnapshot("M5","OTC")
      }
    }
  });
});
// O endpoint de atualização precisa continuar acessível a APKs antigos.
// Ele expõe apenas metadados públicos da release; dados comerciais continuam atrás do apiAuth.
app.get("/api/app-update", (req, res) => {
  const versionCode = Number(process.env.NEXUS_APP_VERSION_CODE || 0);
  const versionName = String(process.env.NEXUS_APP_VERSION || "").trim();
  const downloadUrl = String(process.env.NEXUS_APP_DOWNLOAD_URL || "").trim();
  const notes = String(process.env.NEXUS_APP_UPDATE_NOTES || "Atualização do NEXUS.").trim();
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  res.json({
    available: versionCode > 0 && Boolean(versionName) && /^https:\/\//i.test(downloadUrl),
    versionCode, versionName, downloadUrl, notes
  });
});

app.use("/api", apiAuth);

// Migração segura: a API legada permanece disponível até o cutoff configurado.
// Depois dele, somente rotas de atualização/onboarding continuam abertas; os dados
// comerciais passam exclusivamente pelo /mobile-api com prova criptográfica.
const LEGACY_MOBILE_SENSITIVE_PATHS = [
  "/api/state", "/api/history", "/api/stats", "/api/user-config", "/api/user-snapshot",
  "/api/snapshot", "/api/market", "/api/config", "/api/rescan"
];
app.use("/api", (req, res, next) => {
  if (!LEGACY_MOBILE_CUTOFF_MS || Date.now() < LEGACY_MOBILE_CUTOFF_MS) return next();
  const pathname = String(req.originalUrl || req.url || "").split("?")[0];
  const blocked = LEGACY_MOBILE_SENSITIVE_PATHS.some(base => pathname === base || pathname.startsWith(base + "/"));
  if (!blocked) return next();
  securityLog("legacy_mobile_api_blocked", req, { minimumVersion:"6.7.61" });
  return res.status(426).set("Cache-Control","no-store").json({
    ok:false,
    error:"secure_update_required",
    minimumVersion:"6.7.61",
    versionCode:6761,
    downloadUrl:String(process.env.NEXUS_APP_DOWNLOAD_URL || "")
  });
});

app.post("/api/device/challenge", async (req, res) => {
  const user = await requireFirebaseUser(req, res);
  if (!user) return;
  const deviceId = String(req.body?.deviceId || "").trim();
  const publicKey = cleanB64(req.body?.publicKey);
  if (!deviceId || deviceId.length < 8 || deviceId.length > 256 || !publicKey) {
    return res.status(400).json({ ok:false, error:"invalid_device" });
  }
  const fp = deviceHash(deviceId);
  const challenge = crypto.randomBytes(32).toString("base64url");
  deviceChallenges.set(`${user.uid}|${fp}`, { challenge, publicKey, expiresAt:Date.now()+DEVICE_CHALLENGE_TTL_MS });
  for (const [k,v] of deviceChallenges) if (Date.now() > Number(v.expiresAt||0)) deviceChallenges.delete(k);
  const status = accessStatus(user.uid, fp);
  res.set("Cache-Control", "no-store");
  res.json({ ok:true, challenge, deviceFingerprint:fp, ...status });
});

app.post("/api/access/trial/activate", async (req, res) => {
  const user = await requireFirebaseUser(req, res);
  if (!user) return;
  const deviceId = String(req.body?.deviceId || "").trim();
  const publicKey = cleanB64(req.body?.publicKey);
  const challenge = String(req.body?.challenge || "");
  const signature = cleanB64(req.body?.signature);
  if (!deviceId || !publicKey || !challenge || !signature) return res.status(400).json({ok:false,error:"invalid_request"});
  const fp = deviceHash(deviceId);
  const pending = deviceChallenges.get(`${user.uid}|${fp}`);
  if (!pending || pending.expiresAt < Date.now() || pending.challenge !== challenge || pending.publicKey !== publicKey) {
    return res.status(401).json({ok:false,error:"challenge_expired"});
  }
  deviceChallenges.delete(`${user.uid}|${fp}`);
  if (!verifyDeviceSignature(publicKey, challenge, signature)) return res.status(401).json({ok:false,error:"invalid_device_proof"});

  const existing = deviceTrials[fp];
  if (existing?.trialConsumedAt || existing?.startedAt) {
    const status = accessStatus(user.uid, fp);
    return res.status(409).json({ok:false,error:"trial_already_used",...status});
  }
  const uidKey = "uid:" + user.uid;
  const accountExisting = deviceTrials[uidKey];
  if (accountExisting?.trialConsumedAt || accountExisting?.startedAt) {
    const status = accessStatus(user.uid, fp);
    return res.status(409).json({ok:false,error:"trial_already_used_account",...status});
  }

  const nowMs = Date.now();
  const rec = { uid:user.uid, deviceFingerprint:fp, publicKey, firstSeenAt:nowMs, lastSeenAt:nowMs,
    startedAt:nowMs, endsAt:nowMs + DEVICE_TRIAL_DAYS*24*60*60*1000, trialConsumedAt:nowMs, status:"TRIAL" };
  deviceTrials[fp] = rec;
  deviceTrials[uidKey] = { ...rec, deviceFingerprint:fp };
  persistDeviceTrials();
  res.set("Cache-Control", "no-store");
  res.json({ok:true, ...accessStatus(user.uid, fp)});
});

app.get("/api/access/status", async (req, res) => {
  const user = await requireFirebaseUser(req, res);
  if (!user) return;
  const deviceId = String(req.query.deviceId || "").trim();
  if (!deviceId) return res.status(400).json({ok:false,error:"invalid_device"});
  const fp = deviceHash(deviceId);
  const status = accessStatus(user.uid, fp);
  if (deviceTrials[fp]) { deviceTrials[fp].lastSeenAt = Date.now(); persistDeviceTrials(); }
  // The APK uses this response to keep its Cloud session alive. A missing or
  // expired trial must not override server-verified admin/subscription access.
  const entitlement = await commercialAccessStatus(user);
  const allowed = Boolean(entitlement.allowed);
  res.set("Cache-Control", "no-store");
  res.json({
    ok:true, ...status,
    active:allowed,
    accessAllowed:allowed,
    accessType:entitlement.type,
    plan:entitlement.plan || null,
    // Older APKs require startedAt even for permanent access. This is response
    // compatibility only: it does not create or extend a trial in the ledger.
    startedAt:allowed ? Number(entitlement.startedAt || status.startedAt || Date.now()) : Number(status.startedAt || 0),
    endsAt:allowed ? Number(entitlement.endsAt || 0) : Number(status.endsAt || 0)
  });
});

app.get("/api/state", (req, res) => {
  const m1 = engineData("M1"), m5 = engineData("M5");
  const selected = config.timeframe === "M5" ? m5 : m1;
  res.json({
    connected,
    config,
    operation: selected.queuedDirect || selected.operation,
    operations: { M1: m1.queuedDirect || m1.operation, M5: m5.queuedDirect || m5.operation },
    radars: { M1: m1.latestScan, M5: m5.latestScan },
    pairRecovery: selected.pairRecovery,
    pairRecoveries: { M1: m1.pairRecovery, M5: m5.pairRecovery },
    cooldownUntil: 0,
    time: now()
  });
});

app.get("/api/history", async (req, res) => {
  let prefs=null;
  if(req.headers.authorization){const user=await requireFirebaseUser(req,res);if(!user)return;prefs=getUserPrefs(user.uid);}
  const limit = Math.max(1, Math.min(HISTORY_PAGE_MAX, Number(req.query.limit) || 250));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const timeframe = normalizeHistoryFilter(req.query.timeframe, ["ALL", "M1", "M5"], prefs?.timeframe || "ALL");
  const recovery = normalizeHistoryFilter(req.query.recovery, ["ALL", "NONE", "G1", "G2"], "ALL");
  // Authenticated APK history must follow the market selected in the request.
  // Previously historyForProfile() was scoped with the stored preference first,
  // so switching OTC -> Mercado could still return the old OTC profile.
  const requestedMarket = normalizeHistoryFilter(req.query.market, ["ALL", "REGULAR", "OTC"], prefs?.marketMode || "ALL");
  const marketFilter = prefs && requestedMarket === "ALL" ? prefs.marketMode : requestedMarket;
  const date = validDateKey(req.query.date) || saoPauloDateKey();
  const dayRows = rowsForDate(date);
  const scopedPrefs = prefs ? {
    ...prefs,
    timeframe: timeframe === "ALL" ? prefs.timeframe : timeframe,
    marketMode: marketFilter === "ALL" ? prefs.marketMode : marketFilter
  } : null;
  const scoped = scopedPrefs ? historyForProfile(dayRows,scopedPrefs) : dayRows;
  const filtered = filterHistoryRows(scoped, { timeframe, recovery, market: marketFilter });
  const rows = filtered.slice(offset, offset + limit);
  const stats = buildStats(filtered);
  res.set("Cache-Control", "no-store");
  res.json({
    rows,
    offset,
    limit,
    total: filtered.length,
    hasMore: offset + rows.length < filtered.length,
    stats: { ...stats, total: filtered.filter(x => ["WIN_DIRECT","WIN_G1","WIN_G2","LOSS","DRAW"].includes(String(x.result))).length },
    date,
    todayKey: saoPauloDateKey(),
    availableDays: listHistoryDays(),
    filters: { timeframe, recovery, market: marketFilter }
  });
});

function removeHistorySlot(dateValue, timeframeValue, marketModeValue, entryAtValue) {
  const date = validDateKey(dateValue) || saoPauloDateKey();
  const timeframe = normalizeHistoryFilter(timeframeValue, ["M1","M5"], "M1");
  const marketMode = normalizeHistoryFilter(marketModeValue, ["REGULAR","OTC"], "REGULAR");
  const entryAt = Number(entryAtValue) || 0;
  if (!entryAt) return { ok:false, removed:0, date, timeframe, marketMode, error:"invalid_entry" };

  const activeIds = new Set(
    Object.values(engines)
      .flatMap(e => [e.operation?.id, e.queuedDirect?.id])
      .filter(Boolean)
      .map(String)
  );

  const allRows = rowsForDate(date);
  const targetMinute = Math.floor(entryAt / M1);
  const shouldDelete = row => {
    if (!row?.id || activeIds.has(String(row.id))) return false;
    const rowTf = String(row?.timeframe || row?.direct?.timeframe || "M1").toUpperCase();
    const rowMarket = (Boolean(row?.isOtc) || String(row?.market || "").toUpperCase() === "OTC") ? "OTC" : "REGULAR";
    return rowTf === timeframe &&
      rowMarket === marketMode &&
      Math.floor(historyRowEpoch(row) / M1) === targetMinute;
  };

  const removedIds = new Set(allRows.filter(shouldDelete).map(row => String(row.id)));
  if (!removedIds.size) {
    return { ok:true, removed:0, date, timeframe, marketMode, entryAt, preservedIds:[...activeIds] };
  }

  history = history.filter(row => !removedIds.has(String(row?.id || "")));
  const remaining = allRows.filter(row => !removedIds.has(String(row?.id || "")));
  const file = dailyHistoryFile(date);
  if (remaining.length) writeDailyHistory(date, remaining);
  else if (file && fs.existsSync(file)) fs.unlinkSync(file);

  saveState();
  return { ok:true, removed:removedIds.size, date, timeframe, marketMode, entryAt, preservedIds:[...activeIds] };
}

function pruneHistoryProfileBefore(dateValue, timeframeValue, marketModeValue, beforeEpochValue) {
  const date = validDateKey(dateValue) || saoPauloDateKey();
  const timeframe = normalizeHistoryFilter(timeframeValue, ["M1","M5"], "M1");
  const marketMode = normalizeHistoryFilter(marketModeValue, ["REGULAR","OTC"], "REGULAR");
  const beforeEpoch = Number(beforeEpochValue) || 0;
  if (!beforeEpoch) return { ok:false, removed:0, date, timeframe, marketMode, error:"invalid_cutoff" };

  const activeIds = new Set(
    Object.values(engines)
      .flatMap(e => [e.operation?.id, e.queuedDirect?.id])
      .filter(Boolean)
      .map(String)
  );

  const allRows = rowsForDate(date);
  const scopedRows = historyForProfile(allRows, {
    ...defaultUserPrefs(),
    timeframe,
    marketMode,
    recovery:"G2"
  });
  const removedIds = new Set(
    scopedRows
      .filter(row => row?.id && !activeIds.has(String(row.id)) && historyRowEpoch(row) <= beforeEpoch)
      .map(row => String(row.id))
  );

  if (!removedIds.size) {
    return { ok:true, removed:0, date, timeframe, marketMode, beforeEpoch, preservedIds:[...activeIds] };
  }

  history = history.filter(row => !removedIds.has(String(row?.id || "")));
  const remaining = allRows.filter(row => !removedIds.has(String(row?.id || "")));
  const file = dailyHistoryFile(date);
  if (remaining.length) writeDailyHistory(date, remaining);
  else if (file && fs.existsSync(file)) fs.unlinkSync(file);

  saveState();
  return {
    ok:true,
    removed:removedIds.size,
    date,
    timeframe,
    marketMode,
    beforeEpoch,
    preservedIds:[...activeIds]
  };
}

function clearHistoryByTimeframe(dateValue, timeframeValue) {
  const date = validDateKey(dateValue) || saoPauloDateKey();
  const timeframe = normalizeHistoryFilter(timeframeValue, ["ALL","M1","M5"], "ALL");
  const activeIds = new Set(
    Object.values(engines)
      .flatMap(e=>[e.operation?.id,e.queuedDirect?.id])
      .filter(Boolean)
      .map(String)
  );

  const before = rowsForDate(date);
  const shouldDelete = row => {
    if (!row?.id || activeIds.has(String(row.id))) return false;
    const rowTf = String(row?.timeframe || row?.direct?.timeframe || "M1").toUpperCase();
    return historyRowDateKey(row) === date && (timeframe === "ALL" || rowTf === timeframe);
  };

  const removedIds = new Set(before.filter(shouldDelete).map(row=>String(row.id)));
  history = history.filter(row => !removedIds.has(String(row?.id || "")));

  const remaining = before.filter(row => !removedIds.has(String(row?.id || "")));
  const file = dailyHistoryFile(date);
  try {
    if (remaining.length) writeDailyHistory(date, remaining);
    else if (file && fs.existsSync(file)) fs.unlinkSync(file);
  } catch (_) {}

  historyResetOperationId = null;
  saveState();

  return {
    ok:true,
    removed:removedIds.size,
    date,
    timeframe,
    operationPreserved:[...activeIds].some(id=>remaining.some(row=>String(row?.id||"")===id)),
    preservedIds:[...activeIds]
  };
}

app.post("/api/history/clear", (req, res) => {
  if (String(req.body?.confirm || "") !== "CLEAR_HISTORY") {
    return res.status(400).json({ ok: false, error: "confirmation_required" });
  }
  res.json(clearHistoryByTimeframe(req.body?.date, req.body?.timeframe || "ALL"));
});

app.get("/api/stats", (req, res) => {
  const date = validDateKey(req.query.date) || saoPauloDateKey();
  const rows = filterHistoryRows(rowsForDate(date), {
    timeframe: req.query.timeframe || "ALL",
    recovery: req.query.recovery || "ALL",
    market: req.query.market || "ALL"
  });
  const stats = buildStats(rows);
  res.json({ ...stats, total: rows.filter(x => ["WIN_DIRECT","WIN_G1","WIN_G2","LOSS","DRAW"].includes(String(x.result))).length, date });
});



app.get("/api/user-config", async (req, res) => {
  const user = await requireFirebaseUser(req, res);
  if (!user) return;
  res.set("Cache-Control", "no-store");
  res.json({ ok:true, config:getUserPrefs(user.uid) });
});

app.post("/api/user-config",saveUserConfig);


function operationForUser(op, prefs) {
  if (!op) return null;
  const mode = String(prefs?.marketMode || "REGULAR").toUpperCase();
  const isOtc = Boolean(op?.isOtc) || String(op?.asset || "").toUpperCase().endsWith("-OTC");
  if (mode === "REGULAR" && isOtc) return null;
  if (mode === "OTC" && !isOtc) return null;

  // Recovery belongs to the operation from the instant it was created.
  // Changing the selector must never hide, downgrade or reroute an active G1/G2.
  return op;
}

function radarForUser(scanState, prefs, preparedOperation = null) {
  // Once the engine has created a real operation, it is authoritative for the
  // Radar. A later empty scan must not hide an already scheduled entry.
  if (!scanState && !preparedOperation) return null;
  scanState = scanState || {};
  const mode = String(prefs?.marketMode || "REGULAR").toUpperCase();

  const isOtcAsset = asset =>
    Boolean(market?.[asset]?.isOtc) || String(asset || "").toUpperCase().endsWith("-OTC");

  const wants = asset => {
    const isOtc = isOtcAsset(asset);
    if (mode === "REGULAR") return !isOtc;
    if (mode === "OTC") return isOtc;
    return true;
  };

  // O contador do Radar representa os pares mapeados para o perfil escolhido.
  // REGULAR não deve aparecer como "0 pares" apenas porque o marcador de frescor
  // da IQ atrasou; OTC mantém a regra de frescor existente.
  const monitoredAssets = (normalizeEngineSource(prefs?.engineSource) === "QUOTEX"
    ? quotexKnownAssets(prefs.timeframe)
    : [...new Set(ACTIVES.values())]).filter(wants).filter(a=>{
    if (normalizeEngineSource(prefs?.engineSource) === "QUOTEX") return marketUsableForPrefs(a,prefs);
    if (!isOtcAsset(a)) return true;
    return prefs.timeframe === "M5" ? m5MarketIsFresh(a) : marketIsFresh(a);
  });
  let opportunities = Array.isArray(scanState.opportunities)
    ? scanState.opportunities.filter(o => wants(o?.asset))
    : [];

  const prepared = operationForUser(preparedOperation,prefs);
  const preparedStage = prepared ? (prepared.g2 || prepared.g1 || prepared.direct) : null;
  if (preparedStage?.asset && wants(preparedStage.asset)) {
    const opCandidate={
      ...preparedStage,
      asset:preparedStage.asset || prepared.asset,
      direction:preparedStage.direction || prepared.direction,
      isOtc:Boolean(prepared.isOtc),
      entryAt:Number(preparedStage.entryAt || 0),
      expiryAt:Number(preparedStage.expiryAt || 0),
      confidence:Number(preparedStage.confidence || prepared.confidence || 0),
      qualityScore:Number(preparedStage.qualityScore || prepared.qualityScore || 0),
      operationId:prepared.id,
      prepared:true
    };
    opportunities=[opCandidate,...opportunities.filter(o=>o?.asset!==opCandidate.asset)];
  }

  // A operação já criada tem prioridade sobre um scan vazio/novo.
  const best = preparedStage?.asset ? opportunities[0] : (opportunities[0] || null);

  return {
    ...scanState,
    ...(preparedStage ? {
      entryAt:Number(preparedStage.entryAt || scanState.entryAt || 0),
      signalAccepted:true,
      signalRejectedReason:null,
      selectionMode:scanState.selectionMode || "PREPARED_OPERATION",
      preparedOperation:true
    } : {}),
    monitored: monitoredAssets.length,
    regularMonitored: monitoredAssets.filter(a => !isOtcAsset(a)).length,
    otcMonitored: monitoredAssets.filter(a => isOtcAsset(a)).length,
    candidateCount: opportunities.length,
    opportunities,
    best,
    marketMode: mode
  };
}

function marketUsableForPrefs(asset,prefs) {
  if (normalizeEngineSource(prefs?.engineSource) !== "QUOTEX") return true;
  const store = candleStoreFor("QUOTEX", prefs?.timeframe);
  const last = (store[asset] || []).at(-1);
  const duration = String(prefs?.timeframe).toUpperCase() === "M5" ? M5 : M1;
  return quotexFeedState === "READY" && Number(last?.to || 0) > 0 && now() - Number(last.to) <= duration * 3;
}

function userSnapshot(prefs,uid=null) {
  const tf = prefs.timeframe === "M5" ? "M5" : "M1";
  const today=saoPauloDateKey();
  const profileRows=historyForProfile(rowsForDate(today),prefs);
  const userRows = filterHistoryRows(applyUserHistoryClear(profileRows,uid,today,prefs.timeframe,prefs.marketMode,prefs.engineSource),{
    timeframe:prefs.timeframe,recovery:"ALL",market:prefs.marketMode
  });
  return {
    nexus:"online",
    version:"3.27.6",
    module:"Commercial Web/PWA • CURRENT + QUOTEX isolated engines",
    connected: normalizeEngineSource(prefs.engineSource) === "QUOTEX" ? quotexFeedState === "READY" : connected,
    engineSource: normalizeEngineSource(prefs.engineSource),
    quotex:{state:quotexFeedState,lastCandleAt:quotexLastCandleAt},
    time:now(),
    config:{
      timeframe:prefs.timeframe,
      recovery:prefs.recovery,
      marketMode:prefs.marketMode,
      engineSource:normalizeEngineSource(prefs.engineSource),
      otc:prefs.marketMode !== "REGULAR",
      mg1:prefs.recovery !== "NONE"
    },
    operation:operationForUser(engineData(tf,prefs).queuedDirect || engineData(tf,prefs).operation,prefs),
    operations:{
      M1:operationForUser(engineData("M1",prefs).queuedDirect || engineData("M1",prefs).operation,prefs),
      M5:operationForUser(engineData("M5",prefs).queuedDirect || engineData("M5",prefs).operation,prefs)
    },
    pairRecovery:engineData(tf,prefs).pairRecovery,
    pairRecoveries:{M1:engineData("M1",prefs).pairRecovery,M5:engineData("M5",prefs).pairRecovery},
    cooldownUntil:0,
    todayKey:saoPauloDateKey(),
    historyDays:listHistoryDays(),
    history:userRows.slice(0,SNAPSHOT_HISTORY_LIMIT),
    historyMeta:{retainedToday:userRows.length,rollingRetention:history.length,retentionLimit:HISTORY_RETENTION,snapshotLimit:SNAPSHOT_HISTORY_LIMIT},
    stats:buildStats(userRows),
    // Precompute every navigation profile in the same snapshot so clients can
    // switch M1/M5 and REGULAR/OTC without waiting for another history request.
    // Existing fields above remain unchanged for backward compatibility.
    profileCache:Object.fromEntries(["REGULAR","OTC"].flatMap(marketMode =>
      ["M1","M5"].map(timeframe => {
        const scopedPrefs={...prefs,timeframe,marketMode};
        const scopedRows=filterHistoryRows(
          applyUserHistoryClear(historyForProfile(rowsForDate(today),scopedPrefs),uid,today,timeframe,marketMode),
          {timeframe,recovery:"ALL",market:marketMode}
        );
        const key=`${marketMode}:${timeframe}`;
        return [key,{
          timeframe,marketMode,
          operation:operationForUser(engineData(timeframe,scopedPrefs).queuedDirect || engineData(timeframe,scopedPrefs).operation,scopedPrefs),
          radar:radarForUser(engineData(timeframe,scopedPrefs).latestScan,scopedPrefs,engineData(timeframe,scopedPrefs).queuedDirect || engineData(timeframe,scopedPrefs).operation),
          history:scopedRows.slice(0,SNAPSHOT_HISTORY_LIMIT),
          stats:buildStats(scopedRows),
          engineStatus:engineStatusForUser(timeframe,scopedPrefs)
        }];
      })
    )),
    statsByStrategy:buildStatsMatrix(userRows),
    market,
    marketDiagnostics:{
      mappedRegular:[...new Set(ACTIVES.values())].filter(a => !market[a]?.isOtc).length,
      mappedOtc:[...new Set(ACTIVES.values())].filter(a => market[a]?.isOtc).length,
      freshRegular:[...new Set(ACTIVES.values())].filter(a => !market[a]?.isOtc && marketIsFresh(a)).length,
      freshOtc:[...new Set(ACTIVES.values())].filter(a => market[a]?.isOtc && marketIsFresh(a)).length,
      usableRegular:eligibleAssets().filter(a => !market[a]?.isOtc).length,
      usableOtc:eligibleAssets().filter(a => market[a]?.isOtc).length,
      listedNow:[...new Set(ACTIVES.values())].filter(a=>market[a]?.listedNow===true).length,
      listedOtc:[...new Set(ACTIVES.values())].filter(a=>market[a]?.listedNow===true&&market[a]?.isOtc).length,
      preferredOtcAvailable:[...PREFERRED_OTC_FX].filter(a=>market[a]?.listedNow===true&&platformTradeableNow(a))
    },
    radar:radarForUser(engineData(tf,prefs).latestScan,prefs,engineData(tf,prefs).queuedDirect || engineData(tf,prefs).operation),
    radars:{
      M1:radarForUser(engineData("M1",prefs).latestScan,prefs,engineData("M1",prefs).queuedDirect || engineData("M1",prefs).operation),
      M5:radarForUser(engineData("M5",prefs).latestScan,prefs,engineData("M5",prefs).queuedDirect || engineData("M5",prefs).operation)
    },
    chart:snapshotChart(tf,prefs),
    charts:{M1:snapshotChart("M1",prefs),M5:snapshotChart("M5",prefs)},
    engineStatus:{
      M1:engineStatusForUser("M1",prefs),
      M5:engineStatusForUser("M5",prefs)
    },
    // Lightweight monotonic markers let the UI detect a stale rendered snapshot
    // immediately after an operation/history transition, without changing any
    // trading or settlement rule.
    sync:{
      serverTime:now(),
      historyRevision:history.reduce((max,row)=>Math.max(max,Number(row?.finalizedAt||row?.createdAt||0)),0),
      operationRevision:Math.max(
        Number(engineData("M1",prefs)?.operation?.finalizedAt||engineData("M1",prefs)?.operation?.createdAt||0),
        Number(engineData("M5",prefs)?.operation?.finalizedAt||engineData("M5",prefs)?.operation?.createdAt||0)
      )
    }
  };
}

async function serveUserSnapshot(req,res) {
  const user = await requireFirebaseUser(req,res);
  if (!user) return;
  res.set("Cache-Control","no-store").json(userSnapshot(getUserPrefs(user.uid),user.uid));
}
app.get("/api/user-snapshot",serveUserSnapshot);

app.get("/api/snapshot", (req, res) => {
  if (req.headers.authorization) return serveUserSnapshot(req,res);
  res.set("Cache-Control", "no-store");
  res.json({
    nexus: "online",
    version: "3.20.43",
    module: "Parallel M1/M5 + Daily History + Strategy Replay + Market Mode",
    connected,
    time: now(),
    config,
    operation: engineData(config.timeframe).operation,
    operations: { M1: engineData("M1").operation, M5: engineData("M5").operation },
    pairRecovery: engineData(config.timeframe).pairRecovery,
    pairRecoveries: { M1: engineData("M1").pairRecovery, M5: engineData("M5").pairRecovery },
    cooldownUntil: 0,
    todayKey: saoPauloDateKey(),
    historyDays: listHistoryDays(),
    history: rowsForDate(saoPauloDateKey()).slice(0, SNAPSHOT_HISTORY_LIMIT),
    historyMeta: { retainedToday: rowsForDate(saoPauloDateKey()).length, rollingRetention: history.length, retentionLimit: HISTORY_RETENTION, snapshotLimit: SNAPSHOT_HISTORY_LIMIT },
    stats: buildStats(rowsForDate(saoPauloDateKey())),
    statsByStrategy: buildStatsMatrix(rowsForDate(saoPauloDateKey())),
    market,
    radar: engineData(config.timeframe).latestScan,
    radars: { M1: engineData("M1").latestScan, M5: engineData("M5").latestScan },
    chart: snapshotChart(config.timeframe),
    charts: { M1: snapshotChart("M1"), M5: snapshotChart("M5") }
  });
});

app.get("/api/market", (req, res) => {
  res.json(market);
});

async function saveUserConfig(req,res) {
  const user = await requireFirebaseUser(req,res);
  if (!user) return;
  const body = req.body || {};
  for (const [field,allowed] of Object.entries({timeframe:["M1","M5"],marketMode:["OTC","REGULAR"],engineSource:["CURRENT","QUOTEX"],recovery:["NONE","G1","G2"]})) {
    if (body[field] !== undefined && !allowed.includes(String(body[field]).toUpperCase())) return res.status(400).json({ok:false,error:"invalid_config"});
  }
  res.set("Cache-Control","no-store").json({ok:true,config:setUserPrefs(user.uid,body)});
}
app.post("/api/config",saveUserConfig);

async function rescanForUser(req,res) {
  const user = await requireFirebaseUser(req,res);
  if (!user) return;
  const prefs = getUserPrefs(user.uid);
  ensureProfileEngine(prefs);
  try {
    enterEngine(profileKey(prefs));
    if (prefs.timeframe === "M5") {
      m5FreshTick();
      if (!operation) m5FreshScan(m5FreshBoundary());
    } else {
      scanEngineTick();
      if (!operation) scan(currentStrategyBoundary());
    }
  } finally { leaveEngine(); }
  res.set("Cache-Control","no-store").json({ok:true,operation:engineData(prefs.timeframe,prefs).operation});
}
app.post("/api/rescan", rescanForUser);

// Web and Android now use the same authenticated configuration and execution state.
app.use("/web-api",(req,res,next)=>{
  const origin=String(req.headers.origin||"");
  if(origin && !allowedWebOrigin(origin)){
    securityLog("web_origin_blocked",req,{origin:origin.slice(0,160)});
    return res.status(403).json({ok:false,error:"origin_not_allowed"});
  }
  const limit=req.method==="GET" ? 240 : 90;
  return rateLimit(req.method==="GET"?"web_read":"web_write",limit,60000)(req,res,next);
});
const recentWebWriteRequests=new Map();
app.use("/web-api",(req,res,next)=>{
  if(["GET","HEAD","OPTIONS"].includes(String(req.method||"").toUpperCase()))return next();
  const requestId=String(req.headers["x-request-id"]||"").trim();
  if(requestId.length<8||requestId.length>128){
    securityLog("web_request_id_invalid",req);
    return res.status(400).json({ok:false,error:"request_id_required"});
  }
  const t=Date.now(),key=`${requestRateSubject(req,"web_write")}|${requestId}`,seen=recentWebWriteRequests.get(key);
  if(seen&&t-seen<10*60*1000){
    securityLog("web_replay_blocked",req);
    return res.status(409).json({ok:false,error:"duplicate_request"});
  }
  recentWebWriteRequests.set(key,t);
  if(recentWebWriteRequests.size>10000){
    for(const [k,at] of recentWebWriteRequests)if(t-at>=10*60*1000)recentWebWriteRequests.delete(k);
  }
  next();
});
async function webDeviceChallenge(req,res){
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const deviceId=String(req.body?.deviceId||"").trim();
  const publicKey=cleanB64(req.body?.publicKey);
  if(deviceId.length<8||deviceId.length>256||publicKey.length<32||publicKey.length>4096){
    return res.status(400).json({ok:false,error:"invalid_device"});
  }
  const fp=deviceHash(deviceId);
  const challenge=crypto.randomBytes(32).toString("base64url");
  deviceChallenges.set(`${user.uid}|${fp}`,{challenge,publicKey,expiresAt:Date.now()+DEVICE_CHALLENGE_TTL_MS});
  for(const [k,v] of deviceChallenges)if(Date.now()>Number(v.expiresAt||0))deviceChallenges.delete(k);
  res.json({ok:true,challenge,deviceFingerprint:fp,...accessStatus(user.uid,fp)});
}
async function webTrialActivate(req,res){
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const deviceId=String(req.body?.deviceId||"").trim();
  const publicKey=cleanB64(req.body?.publicKey);
  const challenge=String(req.body?.challenge||"");
  const signature=cleanB64(req.body?.signature);
  if(!deviceId||!publicKey||!challenge||!signature)return res.status(400).json({ok:false,error:"invalid_request"});
  const fp=deviceHash(deviceId);
  const pending=deviceChallenges.get(`${user.uid}|${fp}`);
  if(!pending||pending.expiresAt<Date.now()||pending.challenge!==challenge||pending.publicKey!==publicKey){
    securityLog("trial_challenge_rejected",req);
    return res.status(401).json({ok:false,error:"challenge_expired"});
  }
  deviceChallenges.delete(`${user.uid}|${fp}`);
  if(!verifyDeviceSignature(publicKey,challenge,signature)){
    securityLog("trial_device_proof_invalid",req);
    return res.status(401).json({ok:false,error:"invalid_device_proof"});
  }
  const existing=deviceTrials[fp],uidKey="uid:"+user.uid,accountExisting=deviceTrials[uidKey];
  if(existing?.trialConsumedAt||existing?.startedAt)return res.status(409).json({ok:false,error:"trial_already_used",...accessStatus(user.uid,fp)});
  if(accountExisting?.trialConsumedAt||accountExisting?.startedAt)return res.status(409).json({ok:false,error:"trial_already_used_account",...accessStatus(user.uid,fp)});
  const nowMs=Date.now();
  const rec={uid:user.uid,deviceFingerprint:fp,publicKey,firstSeenAt:nowMs,lastSeenAt:nowMs,startedAt:nowMs,
    endsAt:nowMs+DEVICE_TRIAL_DAYS*24*60*60*1000,trialConsumedAt:nowMs,status:"TRIAL"};
  deviceTrials[fp]=rec;deviceTrials[uidKey]={...rec,deviceFingerprint:fp};persistDeviceTrials();
  commercialAccessCache.delete(user.uid);
  res.json({ok:true,...accessStatus(user.uid,fp)});
}
async function webAccessStatus(req,res){
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const deviceId=String(req.query.deviceId||"").trim();
  if(deviceId.length<8||deviceId.length>256)return res.status(400).json({ok:false,error:"invalid_device"});
  const fp=deviceHash(deviceId),trialStatus=accessStatus(user.uid,fp);
  if(deviceTrials[fp]){deviceTrials[fp].lastSeenAt=Date.now();persistDeviceTrials();}
  const entitlement=await commercialAccessStatus(user);
  res.json({
    ok:true,
    ...trialStatus,
    active:Boolean(entitlement.allowed),
    accessAllowed:Boolean(entitlement.allowed),
    accessType:entitlement.type,
    plan:entitlement.plan||null,
    endsAt:Number(entitlement.endsAt||trialStatus.endsAt||0),
    startedAt:Number(entitlement.startedAt||trialStatus.startedAt||0)
  });
}
async function webAccountBind(req,res){
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const deviceId=String(req.body?.deviceId||"").trim(),publicKey=cleanB64(req.body?.publicKey);
  if(deviceId.length<8||deviceId.length>256||publicKey.length<32||publicKey.length>4096){
    return res.status(400).json({ok:false,error:"invalid_device"});
  }
  const fp=deviceHash(deviceId),existing=accountBindings[fp];
  // Administradores autenticados não ficam sujeitos ao limite comercial de dispositivos.
  // O vínculo continua sendo registrado, mas não bloqueia o login do administrador.
  const entitlement=await commercialAccessStatus(user);
  const isAdmin=String(entitlement?.type||"").toUpperCase()==="ADMIN";
  if(existing?.uid&&existing.uid!==user.uid&&!isAdmin){
    securityLog("device_secondary_account_blocked",req);
    return res.status(409).json({ok:false,error:"secondary_account_not_allowed"});
  }
  const otherDevices=Object.values(accountBindings).filter(x=>x?.uid===user.uid&&String(x?.deviceFingerprint||"")!==fp);
  if(!isAdmin&&!existing&&otherDevices.length>=MAX_DEVICES_PER_ACCOUNT){
    securityLog("account_device_limit",req,{count:otherDevices.length,max:MAX_DEVICES_PER_ACCOUNT});
    return res.status(409).json({ok:false,error:"account_device_limit_reached",maxDevices:MAX_DEVICES_PER_ACCOUNT});
  }
  const rec={uid:user.uid,deviceFingerprint:fp,publicKeyHash:crypto.createHash("sha256").update(publicKey).digest("hex"),
    firstBoundAt:Number(existing?.firstBoundAt||now()),lastSeenAt:now()};
  try{
    const next={...accountBindings,[fp]:rec},tmp=ACCOUNT_LEDGER_FILE+".tmp";
    fs.writeFileSync(tmp,JSON.stringify(next,null,2));fs.renameSync(tmp,ACCOUNT_LEDGER_FILE);accountBindings=next;
    res.json({ok:true,deviceFingerprint:fp,maxDevices:MAX_DEVICES_PER_ACCOUNT});
  }catch(e){res.status(500).json({ok:false,error:"device_bind_failed"});}
}
app.post("/web-api/device/challenge",rateLimit("device_challenge",12,600000),webDeviceChallenge);
app.post("/web-api/access/trial/activate",rateLimit("trial_activate",6,3600000),webTrialActivate);
app.get("/web-api/access/status",webAccessStatus);
app.post("/web-api/account/device/bind",rateLimit("device_bind",12,3600000),webAccountBind);

app.post("/web-api/session/end",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const revokedBefore=revokeSessionsForUid(user.uid);
  securityLog("session_revoked_by_user",req,{uidHash:crypto.createHash("sha256").update(user.uid).digest("hex").slice(0,12)});
  res.set("Cache-Control","no-store").json({ok:true,revokedBefore});
});
app.get("/web-api/admin/overview",async(req,res)=>{
  const user=await requireAdminUser(req,res);if(!user)return;
  let accountsTotal=null,countAvailable=true;
  try{accountsTotal=await firebaseRegisteredUserCount();}
  catch(err){
    countAvailable=false;
    securityLog("admin_account_count_failed",req,{reason:String(err?.message||"unavailable").slice(0,120)});
  }
  const boundAccounts=new Set(Object.values(accountBindings||{}).map(x=>String(x?.uid||"")).filter(Boolean)).size;
  res.set("Cache-Control","no-store").json({
    ok:true,
    admin:true,
    role:"ADMIN",
    accountsTotal,
    countAvailable,
    boundAccounts,
    maxDevicesPerAccount:MAX_DEVICES_PER_ACCOUNT
  });
});

app.get("/web-api/snapshot",requireCommercialAccess,serveUserSnapshot);
app.post("/web-api/rescan",requireCommercialAccess,rescanForUser);
app.post("/web-api/config",saveUserConfig);
app.get("/web-api/config",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);
  if(user)res.set("Cache-Control","no-store").json({ok:true,config:getUserPrefs(user.uid)});
});
app.get("/web-api/push-config",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const sa=readFirebaseServiceAccount();
  res.set("Cache-Control","no-store").json({ok:true,enabled:Boolean(sa?.project_id),vapidKey:WEB_PUSH_VAPID_KEY||null});
});
app.post("/web-api/push/register",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const token=String(req.body?.token||"").trim();
  if(token.length<32||token.length>4096)return res.status(400).json({ok:false,error:"invalid_push_token"});
  const prev=webPushTokens[user.uid]&&typeof webPushTokens[user.uid]==="object"?webPushTokens[user.uid]:{tokens:[]};
  const tokens=[token,...(Array.isArray(prev.tokens)?prev.tokens:[]).filter(x=>x&&x!==token)].slice(0,5);
  webPushTokens[user.uid]={tokens,updatedAt:now()};
  persistWebPushTokens();
  res.set("Cache-Control","no-store").json({ok:true});
});
app.post("/web-api/push/unregister",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const token=String(req.body?.token||"").trim();
  const prev=webPushTokens[user.uid];
  if(prev?.tokens){
    prev.tokens=prev.tokens.filter(x=>x!==token);
    prev.updatedAt=now();
    if(!prev.tokens.length)delete webPushTokens[user.uid];
    persistWebPushTokens();
  }
  res.set("Cache-Control","no-store").json({ok:true});
});

app.get("/web-api/health",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const access=await commercialAccessStatus(user);
  res.set("Cache-Control","no-store").json({ok:true,nexus:"online",preferences:"isolated",access});
});
app.get("/web-api/access/entitlement",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  res.set("Cache-Control","no-store").json({ok:true,access:await commercialAccessStatus(user)});
});
app.get("/web-api/history",requireCommercialAccess,async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const prefs=getUserPrefs(user.uid),date=validDateKey(req.query.date)||saoPauloDateKey();
  const offset=Math.max(0,Number(req.query.offset)||0),limit=Math.max(1,Math.min(500,Number(req.query.limit)||250));
  const viewRecovery=normalizeHistoryFilter(req.query.recovery,["NONE","G1","G2"],prefs.recovery);
  const viewTf=normalizeHistoryFilter(req.query.timeframe,["M1","M5"],prefs.timeframe);
  const engineSource=normalizeHistoryFilter(req.query.engineSource,["CURRENT","QUOTEX"],prefs.engineSource);
  const engineMode=engineSource==="QUOTEX" ? "OTC" : normalizeHistoryFilter(req.query.engineMode,["REGULAR","OTC"],prefs.marketMode);
  const viewMarket=normalizeHistoryFilter(req.query.market,["ALL","REGULAR","OTC"],engineMode);
  const scopedPrefs={...prefs,timeframe:viewTf,marketMode:engineMode,engineSource};
  const profileRows=historyForProfile(rowsForDate(date),scopedPrefs);
  const rows=filterHistoryRows(applyUserHistoryClear(profileRows,user.uid,date,viewTf,engineMode,scopedPrefs.engineSource),{
    timeframe:viewTf,recovery:viewRecovery,market:viewMarket
  });
  // Estatísticas devem refletir exatamente a recuperação selecionada na tela.
  // Antes, as linhas eram projetadas para G2/NONE/G1, mas o placar recebia
  // buildStats() sem essa projeção e podia ficar 0x0 com operações visíveis.
  const projectedRows = rows.map(row => projectHistoryRow(row, viewRecovery));
  res.set("Cache-Control","no-store").json({rows:projectedRows.slice(offset,offset+limit),offset,limit,total:projectedRows.length,
    hasMore:offset+limit<projectedRows.length,stats:buildStats(projectedRows),date,todayKey:saoPauloDateKey(),availableDays:listHistoryDays(),engineMode,engineSource});
});

app.post("/web-api/history/clear",async(req,res)=>{
  const user=await requireAdminUser(req,res);if(!user)return;
  if(String(req.body?.confirm||"")!=="CLEAR_HISTORY")return res.status(400).json({ok:false,error:"confirmation_required"});
  const prefs=getUserPrefs(user.uid);
  const date=validDateKey(req.body?.date)||saoPauloDateKey();
  const timeframe=normalizeHistoryFilter(req.body?.timeframe,["M1","M5"],prefs.timeframe);
  const engineSource=normalizeHistoryFilter(req.body?.engineSource,["CURRENT","QUOTEX"],prefs.engineSource);
  const marketMode=engineSource==="QUOTEX" ? "OTC" : normalizeHistoryFilter(req.body?.marketMode,["REGULAR","OTC"],prefs.marketMode);
  const scopedPrefs={...prefs,timeframe,marketMode,engineSource};
  const before=applyUserHistoryClear(historyForProfile(rowsForDate(date),scopedPrefs),user.uid,date,timeframe,marketMode,scopedPrefs.engineSource);
  const state=engineData(timeframe,scopedPrefs);
  const preservedIds=[state?.operation?.id,state?.queuedDirect?.id].filter(Boolean).map(String);
  setUserHistoryClear(user.uid,date,timeframe,preservedIds,marketMode,scopedPrefs.engineSource);
  const after=applyUserHistoryClear(historyForProfile(rowsForDate(date),scopedPrefs),user.uid,date,timeframe,marketMode,scopedPrefs.engineSource);
  const afterIds=new Set(after.map(x=>String(x?.id||"")));
  const removed=before.filter(x=>!afterIds.has(String(x?.id||""))).length;
  res.set("Cache-Control","no-store").json({ok:true,removed,date,timeframe,marketMode,engineSource,operationPreserved:preservedIds.length>0,preservedIds});
});

const ACCOUNT_LEDGER_FILE=path.join(DATA_DIR,"nexus-device-accounts.json");
const MAX_DEVICES_PER_ACCOUNT=Math.max(1,Math.min(5,Number(process.env.NEXUS_MAX_DEVICES_PER_ACCOUNT)||2));
let accountBindings={};
try {
  if(fs.existsSync(ACCOUNT_LEDGER_FILE))accountBindings=JSON.parse(fs.readFileSync(ACCOUNT_LEDGER_FILE,"utf8"));
} catch(e){console.error("NEXUS ACCOUNT BIND load:",e.message);}

function persistAccountDeviceBinding(uidValue,deviceIdValue,publicKeyValue){
  const uid=String(uidValue||"").trim();
  const deviceId=String(deviceIdValue||"").trim();
  const publicKey=cleanB64(publicKeyValue);
  if(!uid||deviceId.length<8||deviceId.length>256||!publicKey)throw deviceProofError("invalid_device",400);
  const fp=deviceHash(deviceId),existing=accountBindings[fp];
  if(existing?.uid&&existing.uid!==uid)throw deviceProofError("secondary_account_not_allowed",409);
  const otherDevices=Object.values(accountBindings).filter(x=>x?.uid===uid&&String(x?.deviceFingerprint||"")!==fp);
  if(!existing&&otherDevices.length>=MAX_DEVICES_PER_ACCOUNT)throw deviceProofError("account_device_limit_reached",409,{maxDevices:MAX_DEVICES_PER_ACCOUNT});
  const rec={uid,deviceFingerprint:fp,publicKeyHash:crypto.createHash("sha256").update(publicKey).digest("hex"),
    firstBoundAt:Number(existing?.firstBoundAt||now()),lastSeenAt:now()};
  const next={...accountBindings,[fp]:rec},tmp=ACCOUNT_LEDGER_FILE+".tmp";
  fs.writeFileSync(tmp,JSON.stringify(next,null,2));fs.renameSync(tmp,ACCOUNT_LEDGER_FILE);accountBindings=next;
  return rec;
}

app.post("/api/account/device/bind",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  try{
    const rec=persistAccountDeviceBinding(user.uid,req.body?.deviceId,req.body?.publicKey);
    res.set("Cache-Control","no-store").json({ok:true,deviceFingerprint:rec.deviceFingerprint});
  }catch(err){
    const status=Math.max(400,Math.min(500,Number(err?.status)||500));
    res.status(status).json({ok:false,error:String(err?.code||"device_bind_failed"),maxDevices:err?.maxDevices||undefined});
  }
});

function resetAccountDeviceBinding(deviceFingerprint,uidValue=""){
  const fp=String(deviceFingerprint||"").trim().toLowerCase();
  const uid=String(uidValue||"").trim();
  if(!/^[a-f0-9]{64}$/.test(fp))throw deviceProofError("invalid_device_fingerprint",400);
  const existing=accountBindings[fp];
  if(existing&&uid&&existing.uid!==uid)throw deviceProofError("device_not_found",404);
  if(!existing)return {ok:true,deviceFingerprint:fp,existed:false};
  const next={...accountBindings};delete next[fp];
  const tmp=ACCOUNT_LEDGER_FILE+".tmp";
  fs.writeFileSync(tmp,JSON.stringify(next,null,2));fs.renameSync(tmp,ACCOUNT_LEDGER_FILE);accountBindings=next;
  return {ok:true,deviceFingerprint:fp,existed:true};
}

app.post("/web-api/admin/device-proof/reset",async(req,res)=>{
  const user=await requireAdminUser(req,res);if(!user)return;
  const fp=String(req.body?.deviceFingerprint||"").trim().toLowerCase();
  const uid=String(req.body?.uid||"").trim();
  try{
    const proof=deviceProofAuthority.reset(fp,uid);
    const legacy=resetAccountDeviceBinding(fp,uid);
    securityLog("admin_device_proof_reset",req,{
      adminUidHash:crypto.createHash("sha256").update(user.uid).digest("hex").slice(0,12),
      deviceFingerprint:fp.slice(0,16),
      targetUidHash:uid?crypto.createHash("sha256").update(uid).digest("hex").slice(0,12):null
    });
    res.set("Cache-Control","no-store").json({ok:true,deviceFingerprint:fp,proofExisted:proof.existed,legacyExisted:legacy.existed});
  }catch(err){
    const status=Math.max(400,Math.min(500,Number(err?.status)||500));
    res.status(status).json({ok:false,error:String(err?.code||"device_reset_failed")});
  }
});

function sendMobileProofError(req,res,err){
  const code=String(err?.code||"device_proof_invalid");
  const status=Math.max(400,Math.min(500,Number(err?.status)||401));
  securityLog("mobile_device_proof_rejected",req,{
    reason:code,
    appVersionCode:String(req.headers["x-nexus-app-version-code"]||"").slice(0,16)
  });
  const payload={ok:false,error:code,serverTime:Number(err?.serverTime||Date.now())};
  if(err?.maxDevices)payload.maxDevices=Number(err.maxDevices);
  if(err?.deviceFingerprint)payload.deviceFingerprint=String(err.deviceFingerprint);
  res.set("Cache-Control","no-store");
  res.set("X-NEXUS-Device-Proof",code);
  return res.status(status).json(payload);
}

async function requireMobileDeviceProof(req,res,next){
  const user=await requireFirebaseUser(req,res);if(!user)return;
  if(String(req.headers["x-nexus-proof-version"]||"")!=="1"){
    return sendMobileProofError(req,res,deviceProofError("device_proof_required",401));
  }
  try{
    req.nexusDeviceProof=deviceProofAuthority.verifyRequest({
      uid:user.uid,
      keyId:req.headers["x-nexus-key-id"],
      timestamp:req.headers["x-nexus-request-time"],
      nonce:req.headers["x-nexus-request-nonce"],
      signature:req.headers["x-nexus-request-signature"],
      bodyHash:req.headers["x-nexus-content-sha256"],
      method:req.method,
      target:req.originalUrl,
      rawBody:req.nexusRawBody||Buffer.alloc(0)
    });
    return next();
  }catch(err){return sendMobileProofError(req,res,err);}
}

async function serveMobileHistory(req,res){
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const prefs=getUserPrefs(user.uid),date=validDateKey(req.query.date)||saoPauloDateKey();
  const offset=Math.max(0,Number(req.query.offset)||0),limit=Math.max(1,Math.min(500,Number(req.query.limit)||250));
  const viewRecovery=normalizeHistoryFilter(req.query.recovery,["NONE","G1","G2"],prefs.recovery);
  const viewTf=normalizeHistoryFilter(req.query.timeframe,["M1","M5"],prefs.timeframe);
  const engineSource=normalizeHistoryFilter(req.query.engineSource,["CURRENT","QUOTEX"],prefs.engineSource);
  const engineMode=engineSource==="QUOTEX" ? "OTC" : normalizeHistoryFilter(req.query.engineMode,["REGULAR","OTC"],prefs.marketMode);
  const viewMarket=normalizeHistoryFilter(req.query.market,["ALL","REGULAR","OTC"],engineMode);
  const scopedPrefs={...prefs,timeframe:viewTf,marketMode:engineMode,engineSource};
  const profileRows=historyForProfile(rowsForDate(date),scopedPrefs);
  const rows=filterHistoryRows(applyUserHistoryClear(profileRows,user.uid,date,viewTf,engineMode,scopedPrefs.engineSource),{
    timeframe:viewTf,recovery:viewRecovery,market:viewMarket
  });
  res.set("Cache-Control","no-store").json({rows:rows.slice(offset,offset+limit),offset,limit,total:rows.length,
    hasMore:offset+limit<rows.length,stats:buildStats(rows),date,todayKey:saoPauloDateKey(),availableDays:listHistoryDays(),engineMode,engineSource});
}

app.use("/mobile-api",apiAuth);
app.post("/mobile-api/device-proof/challenge",rateLimit("mobile_proof_challenge",12,600000),async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  try{
    const result=deviceProofAuthority.createChallenge(user.uid,req.body?.deviceId,req.body?.publicKey);
    res.set("Cache-Control","no-store").json(result);
  }catch(err){return sendMobileProofError(req,res,err);}
});
app.post("/mobile-api/device-proof/activate",rateLimit("mobile_proof_activate",12,600000),async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  try{
    const result=deviceProofAuthority.activate(user.uid,req.body?.deviceId,req.body?.publicKey,req.body?.challenge,req.body?.signature);
    const rec=persistAccountDeviceBinding(user.uid,req.body?.deviceId,req.body?.publicKey);
    if(rec.deviceFingerprint!==result.deviceFingerprint)throw deviceProofError("device_fingerprint_mismatch",500);
    res.set("Cache-Control","no-store").json(result);
  }catch(err){return sendMobileProofError(req,res,err);}
});

app.get("/mobile-api/user-snapshot",requireMobileDeviceProof,requireCommercialAccess,serveUserSnapshot);
app.get("/mobile-api/history",requireMobileDeviceProof,requireCommercialAccess,serveMobileHistory);
app.get("/mobile-api/user-config",requireMobileDeviceProof,requireCommercialAccess,async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  res.set("Cache-Control","no-store").json({ok:true,config:getUserPrefs(user.uid)});
});
app.post("/mobile-api/config",requireMobileDeviceProof,requireCommercialAccess,saveUserConfig);
app.post("/mobile-api/rescan",requireMobileDeviceProof,requireCommercialAccess,rescanForUser);
app.post("/mobile-api/history/clear",requireMobileDeviceProof,async(req,res)=>{
  const user=await requireAdminUser(req,res);if(!user)return;
  if(String(req.body?.confirm||"")!=="CLEAR_HISTORY")return res.status(400).json({ok:false,error:"confirmation_required"});
  const prefs=getUserPrefs(user.uid),date=validDateKey(req.body?.date)||saoPauloDateKey();
  const timeframe=normalizeHistoryFilter(req.body?.timeframe,["M1","M5"],prefs.timeframe);
  const engineSource=normalizeHistoryFilter(req.body?.engineSource,["CURRENT","QUOTEX"],prefs.engineSource);
  const marketMode=engineSource==="QUOTEX" ? "OTC" : normalizeHistoryFilter(req.body?.marketMode,["REGULAR","OTC"],prefs.marketMode);
  const scopedPrefs={...prefs,timeframe,marketMode,engineSource};
  const before=applyUserHistoryClear(historyForProfile(rowsForDate(date),scopedPrefs),user.uid,date,timeframe,marketMode,scopedPrefs.engineSource);
  const state=engineData(timeframe,scopedPrefs);
  const preservedIds=[state?.operation?.id,state?.queuedDirect?.id].filter(Boolean).map(String);
  setUserHistoryClear(user.uid,date,timeframe,preservedIds,marketMode,scopedPrefs.engineSource);
  const after=applyUserHistoryClear(historyForProfile(rowsForDate(date),scopedPrefs),user.uid,date,timeframe,marketMode,scopedPrefs.engineSource);
  const afterIds=new Set(after.map(x=>String(x?.id||"")));
  const removed=before.filter(x=>!afterIds.has(String(x?.id||""))).length;
  res.set("Cache-Control","no-store").json({ok:true,removed,date,timeframe,marketMode,engineSource,operationPreserved:preservedIds.length>0,preservedIds});
});

process.on("unhandledRejection",err=>{
  console.error(JSON.stringify({level:"fatal",event:"unhandled_rejection",at:Date.now(),message:String(err?.message||err).slice(0,500)}));
});
process.on("uncaughtException",err=>{
  console.error(JSON.stringify({level:"fatal",event:"uncaught_exception",at:Date.now(),message:String(err?.message||err).slice(0,500)}));
  setTimeout(()=>process.exit(1),50);
});

const { QuotexFeed } = require("./quotex-feed");
const quotexFeed = new QuotexFeed();
let quotexFeedState = "DISABLED";
let quotexLastCandleAt = 0;

quotexFeed.on("status", info => {
  quotexFeedState = String(info?.state || "UNKNOWN");
  console.log(`NEXUS QUOTEX • ${quotexFeedState}`);
});
quotexFeed.on("error", err => console.error("NEXUS QUOTEX:", String(err?.message || err)));
quotexFeed.on("candle", c => {
  if (!c?.asset) return;
  quotexLastCandleAt = now();
  upsertQuotexCandle(c.asset, c, c.timeframe);
});
quotexFeed.on("history", packet => {
  const tf = Number(packet?.timeframe) === 300 ? "M5" : "M1";
  for (const c of packet?.candles || []) if (c?.asset) upsertQuotexCandle(c.asset, c, tf);
});

app.listen(PORT, () => {
  console.log(`NEXUS Cloud v3.27.1 — regular live-feed authority fallback ouvindo na porta ${PORT}`);

  startIq().catch(err => {
    console.error("Inicialização IQ Option:", err.message);
    scheduleReconnect();
  });
  quotexFeed.start();
});

