const express = require("express");
const WebSocket = require("ws");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");
const SignalScheduler = require("./signal-scheduler");
const { DeviceProofAuthority, proofError: deviceProofError } = require("./device-proof");
const { createHistoryRowRemoval } = require("./history-row-removal");
const botRelay = require("./bot-relay").createBotRelay({url:process.env.NEXUS_BOT_SIGNAL_URL,token:process.env.NEXUS_BOT_SIGNAL_TOKEN});
const { QuotexFeed } = require("./quotex-feed");
const quotexFeed = new QuotexFeed();
let quotexFeedStarted = false;

function startQuotexFeed() {
  if (quotexFeedStarted || String(process.env.QUOTEX_FEED_ENABLED || "1") === "0") return;
  quotexFeedStarted = true;
  quotexFeed.on("status", state => console.log("NEXUS Quotex feed", JSON.stringify(state)));
  quotexFeed.on("signal", signal => {
    console.log("NEXUS QUOTEX SIGNAL", JSON.stringify({
      id: signal.id, asset: signal.asset, timeframe: signal.timeframe,
      market: signal.market, direction: signal.direction, entryAt: signal.entryAt
    }));
    // Radar-only source: Quotex signals are not forwarded to Nexus Bot.
  });
  quotexFeed.on("result", result => console.log("NEXUS QUOTEX RESULT", JSON.stringify({
    id: result.id, result: result.result, asset: result.asset,
    timeframe: result.timeframe, market: result.market
  })));
  quotexFeed.start();
}

// NEXUS Push (FCM HTTP v1) — sem dependências extras.
// Configure no Railway FIREBASE_SERVICE_ACCOUNT_JSON ou FIREBASE_SERVICE_ACCOUNT_B64.
const FCM_TOPIC = String(process.env.NEXUS_FCM_TOPIC || "nexus-signals").trim();
let fcmAccessToken = null;
let fcmAccessTokenExpiresAt = 0;
const sentPushEvents = new Map();
const PUSH_DEDUP_TTL_MS = 10 * 60 * 1000;
const BOT_EXECUTION_RESULT_TOKENS = [process.env.NEXUS_BOT_SIGNAL_TOKEN,process.env.NEXUS_SIGNAL_TOKEN]
  .map(value=>String(value||"").trim()).filter(Boolean);
const botExecutionResultEvents = new Map();
const radarResultEvents = new Map();
const radarSignalRecipients = new Map();
const radarResultSent = new Map();
function latestBotExecutionResult(uid){
  const event=botExecutionResultEvents.get(String(uid||""));
  return event&&Date.now()-Number(event.createdAt||0)<=5*60*1000?event:null;
}
const radarResultFeed=[];
function radarResultsForUser(uid){
  const cutoff=Date.now()-10*60*1000;
  while(radarResultFeed.length&&Number(radarResultFeed[0].createdAt||0)<cutoff)radarResultFeed.shift();
  let prefs={};
  try{prefs=uid?(getUserPrefs(uid)||{}):{};}catch(_){prefs={};}
  const tf=String(prefs.timeframe||"M1").toUpperCase();
  const mode=String(prefs.marketMode||"REGULAR").toUpperCase();
  // Avisos flutuantes do radar são independentes da preferência de push.
  const rows=radarResultFeed.filter(event=>{
    if(String(event.timeframe||"M1").toUpperCase()!==tf)return false;
    const eventMode=String(event.marketMode||"REGULAR").toUpperCase();
    if(eventMode==="PRICE_ACTION"){
      return mode==="PRICE_ACTION"&&
        String(prefs.priceActionMarket||"REGULAR").toUpperCase()===String(event.priceActionMarket||"REGULAR").toUpperCase();
    }
    return mode===eventMode;
  });
  return rows.slice(-30);
}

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
    // Evita que uma falha de DNS/TLS do Google deixe autenticação e acesso
    // comercial pendurados por dezenas de segundos, bloqueando o Radar.
    req.setTimeout(8000, () => req.destroy(new Error("upstream_timeout")));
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
  const message={
    token:String(token),
    data:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,String(v ?? "")]))
  };
  // Data-only radar results are rendered as an in-app toast, never as OS alerts.
  if(notification&&Object.keys(notification).length){
    message.notification=notification;
    message.webpush={notification};
  }
  const payload = JSON.stringify({message});
  await httpsJson(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`, {
    headers:{Authorization:`Bearer ${accessToken}`,"Content-Type":"application/json","Content-Length":Buffer.byteLength(payload)}
  }, payload);
  return true;
}

function webPushTargetsForSignal(asset, timeframe, signalMarketMode = "REGULAR", includeResultForAllProfiles = false) {
  const tf = String(timeframe || "M1").toUpperCase();
  const mode = normalizeMarketMode(signalMarketMode, true);
  const targets = [];
  for (const [uid, record] of Object.entries(webPushTokens)) {
    const prefs = getUserPrefs(uid);
    if (prefs.notifications === false) continue;
    if (!includeResultForAllProfiles &&
        (String(prefs.timeframe).toUpperCase() !== tf || String(prefs.marketMode).toUpperCase() !== mode)) continue;
    for (const token of Array.isArray(record?.tokens) ? record.tokens : []) if (token) targets.push({uid,token});
  }
  return targets;
}

function radarSignalKey(profileKey,asset,direction,entryAt){
  return [String(profileKey||""),String(asset||""),String(direction||"").toUpperCase(),Number(entryAt)||0].join("|");
}
function captureRadarSignalRecipients(signalKey,timeframe,marketMode,priceActionMarket=""){
  if(!signalKey)return;
  const tf=String(timeframe||"M1").toUpperCase(),mode=String(marketMode||"REGULAR").toUpperCase();
  const submarket=String(priceActionMarket||"").toUpperCase(),recipients=[];
  for(const [uid,record] of Object.entries(webPushTokens)){
    const prefs=getUserPrefs(uid);
    const hasRegisteredDevice=(Array.isArray(record?.tokens)?record.tokens:[]).some(Boolean);
    if(!hasRegisteredDevice||prefs.notifications===false)continue;
    // Cada resultado só é entregue a quem está com o perfil correspondente selecionado.
    // Radar principal: timeframe + mercado. H1 Reteste: timeframe + motor + submercado.
    if(String(prefs.timeframe||"M1").toUpperCase()!==tf)continue;
    if(mode==="PRICE_ACTION"){
      if(String(prefs.marketMode||"").toUpperCase()!=="PRICE_ACTION"||
         String(prefs.priceActionMarket||"REGULAR").toUpperCase()!==submarket)continue;
    }else{
      if(String(prefs.marketMode||"REGULAR").toUpperCase()!==mode)continue;
    }
    recipients.push(String(uid));
  }
  radarSignalRecipients.set(String(signalKey),recipients);
  while(radarSignalRecipients.size>5000)radarSignalRecipients.delete(radarSignalRecipients.keys().next().value);
}
async function publishRadarResult({signalKey,signalId,asset,direction,timeframe,result,marketMode="REGULAR",priceActionMarket="",engine="STANDARD",entryAt}){
  const rawResult=String(result||"").toUpperCase();
  const normalized=rawResult==="WIN_G1"?"WIN_G1":(rawResult==="WIN_DIRECT"||rawResult==="WIN")?"WIN_DIRECT":rawResult==="LOSS"?"LOSS":"";
  if(!normalized||!asset||!signalId)return 0;
  const dedupeKey=String(signalId);
  if(radarResultSent.has(dedupeKey))return 0;
  radarResultSent.set(dedupeKey,Date.now());
  for(const [key,at] of radarResultSent)if(Date.now()-at>24*60*60*1000)radarResultSent.delete(key);
  const tf=String(timeframe||"M1").toUpperCase(),mode=String(marketMode||"REGULAR").toUpperCase();
  const submarket=String(priceActionMarket||"").toUpperCase();
  let uids=radarSignalRecipients.get(String(signalKey||""));
  radarSignalRecipients.delete(String(signalKey||""));
  if(!Array.isArray(uids)||!uids.length){
    captureRadarSignalRecipients("__result_fallback__"+dedupeKey,tf,mode,submarket);
    uids=radarSignalRecipients.get("__result_fallback__"+dedupeKey)||[];
    radarSignalRecipients.delete("__result_fallback__"+dedupeKey);
  }
  const title="NEXUS • RESULTADO DO RADAR";
  const marketLabel=mode==="PRICE_ACTION"?(submarket==="OTC"?"OTC":"MERCADO"):(mode==="OTC"?"OTC":"MERCADO");
  const body=normalized+" • "+asset+" • "+String(direction||"").toUpperCase()+" • "+tf+" • "+marketLabel;
  const event={id:dedupeKey,signal_id:dedupeKey,asset,direction:String(direction||"").toUpperCase(),timeframe:tf,
    result:normalized,marketMode:mode,priceActionMarket:submarket,engine,entryAt:Number(entryAt)||0,
    createdAt:Date.now(),title,body,source:"NEXUS_BINARY_RADAR"};
  // Feed global do aviso flutuante; a leitura filtra pelo perfil ativo de cada usuário.
  radarResultFeed.push(event);
  console.log("NEXUS RESULT EVENT READY",JSON.stringify({signalId:dedupeKey,result:normalized,createdAt:event.createdAt,profileTimeframe:tf,marketMode:mode}));
  while(radarResultFeed.length>200)radarResultFeed.shift();
  let sent=0;
  for(const uid of uids){
    const record=webPushTokens[uid];if(!record)continue;
    const prefs=getUserPrefs(uid);
    if(prefs.notifications===false||String(prefs.timeframe||"M1").toUpperCase()!==tf)continue;
    if(mode==="PRICE_ACTION"){
      if(String(prefs.marketMode||"").toUpperCase()!=="PRICE_ACTION"||
         String(prefs.priceActionMarket||"REGULAR").toUpperCase()!==submarket)continue;
    }else if(String(prefs.marketMode||"REGULAR").toUpperCase()!==mode)continue;
    const queue=(radarResultEvents.get(uid)||[]).filter(item=>Date.now()-Number(item.createdAt||0)<=10*60*1000);
    if(!queue.some(item=>String(item.id)===dedupeKey))queue.push(event);
    radarResultEvents.set(uid,queue.slice(-30));
    // Resultado também precisa de payload notification para aparecer na bandeja
    // nativa do Android; payload somente de dados não gera aviso na barra do sistema.
    for(const token of Array.isArray(record.tokens)?record.tokens:[]){
      try{
        if(await sendFcmTokenMessage(token,{title,body},{kind:"RADAR_RESULT",source:event.source,id:event.id,signal_id:event.signal_id,
          asset:event.asset,direction:event.direction,timeframe:event.timeframe,result:event.result,marketMode:event.marketMode,
          priceActionMarket:event.priceActionMarket,engine:event.engine,entryAt:event.entryAt,title,body}))sent++;
      }catch(err){console.error("NEXUS RADAR RESULT PUSH:",String(err?.message||err).slice(0,240));}
    }
  }
  console.log("NEXUS RADAR RESULT",JSON.stringify({signalId:dedupeKey,result:normalized,engine,marketMode:mode,timeframe:tf,recipients:uids.length,pushSent:sent}));
  return sent;
}

async function sendNexusWebPush(kind, asset, direction, entryAt, timeframe, result = "", signalMarketMode = "REGULAR", signalProfileKey = "", targetUid = "", signalTiming = null, parallel = false) {
  const tf = String(timeframe || "M1").toUpperCase();
  const gale = kind === "G1" ? "G1" : kind === "G2" ? "G2" : "";
  const marketLabel = String(signalMarketMode).toUpperCase() === "OTC" ? "OTC" : "MERCADO";
  const title = kind === "RESULT" ? result + " - " + marketLabel + " " + tf : gale ? "NEXUS • " + gale : "NEXUS • SINAL CONFIRMADO";
  const body = kind === "RESULT" ? result + " - " + marketLabel + " " + tf + " - " + asset + " - " + direction : asset + " • " + tf + " • " + (gale ? gale + " • " : "") + direction + " • " + nexusEntryTime(entryAt);
  let sent = 0;
  const targets = webPushTargetsForSignal(asset, tf, signalMarketMode, kind === "RESULT").filter(target => !targetUid || String(target.uid) === String(targetUid));
  const deliver=async target=>{
    try {
      return await sendFcmTokenMessage(target.token,{title,body},{kind,asset,direction,timeframe:tf,
        marketMode:signalMarketMode,profileKey:signalProfileKey,entryAt,result,
        ...(signalTiming||{}),title,body});
    } catch (err) {
      const code = String(err?.message || "");
      if (/UNREGISTERED|registration-token-not-registered|404/.test(code)) {
        const rec = webPushTokens[target.uid];
        if (rec?.tokens) rec.tokens = rec.tokens.filter(x=>x!==target.token);
      }
      console.error("NEXUS WEB PUSH falhou:", code);
      return false;
    }
  };
  if(parallel) sent=(await Promise.all(targets.map(deliver))).filter(Boolean).length;
  else for(const target of targets)if(await deliver(target))sent++;
  persistWebPushTokens();
  return sent;
}
async function sendNexusPush(stage, asset, direction, entryAt, timeframe = "M1") {
  // Cada perfil M1/M5 + REGULAR/OTC mantém seu próprio ciclo pós-LOSS.
  // Operações internas nunca são publicadas no Radar, Bot ou notificações.
  const internalRecoverySignal = operation?.internalRecovery === true || queuedDirect?.internalRecovery === true;
  if (internalRecoverySignal) {
    console.warn("NEXUS INTERNAL RECOVERY PUBLICATION BLOCKED", JSON.stringify({timeframe,stage,engine:activeEngineKey}));
    return false;
  }
  const signalProfileKey = String(activeEngineKey || profileKey({timeframe,marketMode:"REGULAR",recovery:"G1"}));
  const signalMarketMode = String(currentEnginePrefs().marketMode || "REGULAR").toUpperCase();
  try {
    // Os dois motores geram histórico em paralelo, mas o push acompanha o
    // timeframe selecionado no app para não misturar M1 e M5 na notificação.
    // Em ambiente multiusuário o Cloud envia os dois timeframes.
    // Cada aparelho filtra localmente conforme a preferência da própria conta.
    const isLineTrendM1=String(timeframe||"M1").toUpperCase()==="M1"&&operation?.executionMode==="AUTONOMOUS_40_CANDLE_TREND_ROTATION";
    const signalTiming=isLineTrendM1?{
      detected_at:operation.detected_at,entry_time:operation.entry_time,
      sent_at:operation.sent_at,delay_seconds:operation.delay_seconds
    }:null;
    const pushKey = `${signalProfileKey}|${String(stage)}|${String(asset)}|${String(direction)}|${String(timeframe)}|${Number(entryAt)}`;
    const seenAt = sentPushEvents.get(pushKey);
    if (seenAt && Date.now() - seenAt < PUSH_DEDUP_TTL_MS) return false;
    sentPushEvents.set(pushKey, Date.now());
    for (const [key, at] of sentPushEvents) if (Date.now() - at >= PUSH_DEDUP_TTL_MS) sentPushEvents.delete(key);
    const kind=String(stage||"ENTRY").toUpperCase();
    if(kind==="ENTRY")captureRadarSignalRecipients(radarSignalKey(signalProfileKey,asset,direction,entryAt),timeframe,signalMarketMode);
    void botRelay.entry({stage:kind,asset,direction,entryAt,timeframe,marketMode:signalMarketMode,profileKey:signalProfileKey,
      internalRecovery:internalRecoverySignal,...(signalTiming||{})});
    // Web/PWA recebe o evento independentemente do tópico legado do APK.
    void sendNexusWebPush(kind, asset, direction, entryAt, timeframe, "", signalMarketMode, signalProfileKey,
      "",signalTiming,isLineTrendM1);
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

const app = express();
app.disable("x-powered-by");
app.use(express.json({
  limit: "64kb",
  strict: true,
  verify: (req, res, buf) => { req.nexusRawBody = Buffer.from(buf || Buffer.alloc(0)); }
}));

function timingSafeTokenMatch(received, expected) {
  const a=Buffer.from(String(received||"")),b=Buffer.from(String(expected||""));
  return a.length===b.length && a.length>0 && crypto.timingSafeEqual(a,b);
}
app.post("/api/bot/execution-result", async (req,res) => {
  const authorization=String(req.headers.authorization||"");
  const received=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
  if(!BOT_EXECUTION_RESULT_TOKENS.some(expected=>timingSafeTokenMatch(received,expected)))
    return res.status(401).json({ok:false,error:"invalid_bot_token"});
  const body=req.body||{};
  const uid=String(body.uid||"").trim();
  const signalId=String(body.signal_id||"").trim();
  const asset=String(body.pair||"").trim();
  const direction=String(body.direction||"").toUpperCase();
  const timeframe=String(body.expiry||"").toUpperCase();
  const marketMode=String(body.market||"").toUpperCase()==="OTC"?"OTC":"REGULAR";
  const result=String(body.result||"").toUpperCase();
  const engine=String(body.engine||"STANDARD").toUpperCase();
  const entryAt=Number(body.entry_at);
  if(!uid||uid.length>128||!signalId||signalId.length>512||!asset||asset.length>80||
     !["CALL","PUT"].includes(direction)||!["M1","M5"].includes(timeframe)||
     !["WIN","LOSS"].includes(result)||!["STANDARD","H1_RETEST"].includes(engine)||
     !Number.isFinite(entryAt)||entryAt<=0)
    return res.status(400).json({ok:false,error:"invalid_execution_result"});
  const event={id:signalId,signal_id:signalId,asset,direction,timeframe,result,market:marketMode,engine,entryAt,createdAt:now()};
  const previous=botExecutionResultEvents.get(uid);
  botExecutionResultEvents.set(uid,event);
  for(const [key,value] of botExecutionResultEvents)if(Date.now()-Number(value.createdAt||0)>5*60*1000)botExecutionResultEvents.delete(key);
  console.log("NEXUS BOT EXECUTION RESULT RECEIVED",JSON.stringify({uidHash:crypto.createHash("sha256").update(uid).digest("hex").slice(0,12),signalId,result,engine,marketMode,timeframe,duplicate:previous?.id===signalId}));
  // Bot execution telemetry is separate from the Binary Radar's own result.
  return res.json({ok:true,recorded:true,duplicate:previous?.id===signalId});
});

const DEFAULT_WEB_ORIGINS = [
  "https://nexusbinary.up.railway.app",
  "https://nexusbinary-production.up.railway.app",
  "https://nexus-bot-production-eec9129e.up.railway.app",
  "https://nexus-binary-web-production.up.railway.app"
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
  // IP fica apenas como fallback para chamadas sem token e para escopos
  // explicitamente vinculados a IP. Com Bearer válido, a cota de auth é por
  // token, evitando que usuários atrás do mesmo NAT compartilhem bloqueios.
  if(scope==="device_bind_ip")return "ip:"+requestIp(req);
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
    // WebView sync can burst during startup/reconnect; never escalate a short
    // web API quota exceedance into a multi-minute progressive lockout.
    const isWebSyncScope=scope==="web_read"||scope==="web_write";
    if(!isWebSyncScope){
      const blocked=activeAbuseBlock(req,scope);
      if(blocked){
        const retry=Math.max(1,Math.ceil((Number(blocked.blockUntil)-Date.now())/1000));
        res.set("Retry-After",String(retry));
        securityLog("progressive_block",req,{scope,strikes:Number(blocked.strikes||0),retryAfter:retry});
        return res.status(429).json({ok:false,error:"too_many_requests",retryAfter:retry});
      }
    }
    const r = consumeRate(req,scope,max,windowMs);
    res.set("X-RateLimit-Limit",String(max));
    res.set("X-RateLimit-Remaining",String(r.remaining));
    if (!r.ok) {
      const abuse=isWebSyncScope?null:registerRateAbuse(req,scope);
      const retry=Math.max(1,Math.ceil(((isWebSyncScope?r.resetAt:Number(abuse.blockUntil)||r.resetAt)-Date.now())/1000));
      res.set("Retry-After",String(retry));
      securityLog("rate_limit",req,{scope,strikes:Number(abuse?.strikes||0),retryAfter:retry});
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
const SIGNAL_AUDIT_FILE = path.join(DATA_DIR, "nexus-signal-audit.jsonl");
function writeSignalAudit(event) {
  try { SignalScheduler.recordAudit(SIGNAL_AUDIT_FILE, event); }
  catch (err) { console.error("NEXUS SIGNAL AUDIT WRITE FAILED", String(err?.message || err).slice(0, 200)); }
}
const HISTORY_DELETION_TOMBSTONES_FILE = path.join(DATA_DIR, "nexus-history-deletion-tombstones.json");
let historyDeletionTombstones = new Set();
try {
  const saved = JSON.parse(fs.readFileSync(HISTORY_DELETION_TOMBSTONES_FILE, "utf8"));
  if (Array.isArray(saved)) historyDeletionTombstones = new Set(saved.map(String).filter(Boolean));
} catch (_) {}
function persistHistoryDeletionTombstones() {
  const tmp = HISTORY_DELETION_TOMBSTONES_FILE + ".tmp";
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify([...historyDeletionTombstones].sort(), null, 2), { mode: 0o600 });
  fs.renameSync(tmp, HISTORY_DELETION_TOMBSTONES_FILE);
}
function isHistoryDeletionTombstoned(rowOrId) {
  const id = rowOrId && typeof rowOrId === "object" ? rowOrId.id : rowOrId;
  return id != null && historyDeletionTombstones.has(String(id));
}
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
const SIGNAL_SEND_TOLERANCE_M1_MS = Math.max(0,Number(process.env.NEXUS_SIGNAL_TOLERANCE_M1_MS)||5000);
const SIGNAL_SEND_TOLERANCE_M5_MS = Math.max(0,Number(process.env.NEXUS_SIGNAL_TOLERANCE_M5_MS)||15000);
const M15 = 900000;
const MIN_PAYOUT = 80;

const DIRECT_QUALITY_WAIT_MS = 15 * M1;

const COOLDOWN_MS = 0; // v3.11: sem cooldown global; a cadência continua fixa por tempo.
const RESULT_SETTLE_DELAY_MS = 1000;
const SIGNAL_INTERVAL_MS = 4 * M1;
// Autonomia: M5 Mercado e M5 OTC têm ciclos independentes; novo DIRECT
// somente 5 minutos após o resultado FINAL da sequência (WIN, WIN G1 ou LOSS).
const M5_SIGNAL_INTERVAL_MS = 5 * M1;
const RECOVERY_WINS_REQUIRED = 3;
const HISTORY_RETENTION = 20000;
const SNAPSHOT_HISTORY_LIMIT = 250;
const HISTORY_PAGE_MAX = 500;

// v3.9+ / v3.10+: watchdog mais rápido, proteção de feed e destravamento seguro.
const SCAN_WATCHDOG_INTERVAL_MS = 2000;
const FEED_STALE_MS = 75000;
const FEED_RECONNECT_COOLDOWN_MS = 30000;
const OPERATION_HISTORY_RETRY_AFTER_MS = 0;
const OPERATION_HISTORY_RETRY_INTERVAL_MS = 500;
const OPERATION_DATA_TIMEOUT_MS = 30000;
const STALE_OPERATION_RELEASE_M1_MS = 3 * M1;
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
  [84, "GBP/JPY-OTC"],
  [85, "USD/JPY-OTC"]
]);

const ASSET_TO_ID = new Map([...ACTIVES].map(([id, name]) => [name, id]));
const ASSETS = [...ACTIVES.values()];

// O NEXUS também descobre automaticamente novos pares de moedas que a
// própria IQ Option expuser no turbo/binary. Assim não dependemos apenas
// de uma lista fixa quando a corretora acrescentar/retirar ativos.
// A initialization-data da IQ é a fonte de verdade. A whitelist é ampla,
// mas continua restrita a moedas fiat para não misturar cripto/índices.
const CORE_CURRENCIES = new Set([
  // Moedas usadas nos pares REGULAR e na whitelist OTC confirmada.
  // O parser só aceita pares que também estejam em PREFERRED_OTC_FX.
  "EUR","USD","GBP","JPY","AUD","CAD","CHF","NZD","ZAR","SGD","HKD","THB","PLN"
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

  const asset = `${m[1]}/${m[2]}${otc ? "-OTC" : ""}`;
  // OTC só entra se estiver na whitelist aprovada; a lista de moedas
  // permitidas não autoriza pares que não foram selecionados para o Radar.
  if (otc && (!PREFERRED_OTC_FX.has(asset) || REMOVED_OTC_FX.has(asset))) return null;
  return asset;
}

const REMOVED_OTC_FX = new Set([
  "USD/PHP-OTC","USD/BOB-OTC","USD/PKR-OTC","USD/THB-OTC",
  "USD/COP-OTC","USD/BDT-OTC","USD/DOP-OTC","USD/VND-OTC","USD/NGN-OTC"
]);

// Lista curta de OTCs de maior reconhecimento; ativos só entram quando
// a IQ confirmar listagem e negociação aberta no produto suportado.
const PREFERRED_OTC_FX = new Set([
  // Pares já existentes: preservar, sem duplicar.
  "EUR/USD-OTC","GBP/USD-OTC","USD/JPY-OTC","USD/CHF-OTC",
  "AUD/USD-OTC","USD/CAD-OTC","NZD/USD-OTC","EUR/GBP-OTC",
  "GBP/JPY-OTC","EUR/JPY-OTC","AUD/JPY-OTC","USD/ZAR-OTC",
  "USD/SGD-OTC","USD/HKD-OTC",
  // Pares adicionais solicitados; só entram quando a IQ os listar.
  "CHF/JPY-OTC","JPY/THB-OTC","USD/PLN-OTC","EUR/NZD-OTC",
  "AUD/CAD-OTC","NZD/JPY-OTC",
  "GBP/AUD-OTC","EUR/AUD-OTC","EUR/CAD-OTC","CAD/JPY-OTC",
  "GBP/NZD-OTC","CAD/CHF-OTC","NZD/CAD-OTC","GBP/CHF-OTC",
  "NZD/CHF-OTC"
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

const PERSISTENT_HISTORY_TOMBSTONES = new Set([
  // Exclusões solicitadas pelo usuário em 30/11/2026. IDs de operação, não slots genéricos.
  "OP-M5:OTC-1796020200000", // USD/ARS-OTC CALL LOSS 03:30
  "OP-M5:OTC-1796016900000", // USD/CLP-OTC PUT LOSS 02:35
  "OP-M5:OTC-1796014200000"  // PEN/USD-OTC CALL LOSS 01:50
]);

function isPersistentlyExcludedHistoryRow(row) {
  if (!row || typeof row !== "object") return false;
  const ids = [row.id,row.operationId,row.operation_id,row.signalId,row.signal_id,row.direct?.id,row.direct?.operationId];
  return ids.some(id => id != null && PERSISTENT_HISTORY_TOMBSTONES.has(String(id)));
}

function historyRowEpoch(row) {
  const raw = row?.entryAt || row?.direct?.entryAt || row?.g1?.entryAt || row?.g2?.entryAt ||
    row?.createdAt || row?.finalizedAt || row?.timestamp || row?.time || row?.entryTime ||
    row?.created_at || row?.finalized_at || row?.direct?.timestamp || row?.direct?.time ||
    row?.g1?.timestamp || row?.g1?.time || row?.g2?.timestamp || row?.g2?.time || 0;
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) return normalizeEpochMs(numeric);
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  // Legacy history rows can store the calendar date and clock time separately.
  const dateValue = row?.date || row?.dateKey || row?.day || row?.signalDate ||
    row?.createdDate || row?.created_at_date || row?.entryDate ||
    row?.direct?.date || row?.direct?.dateKey || row?.direct?.entryDate || "";
  const timeValue = row?.time || row?.entryTime || row?.entry_time || row?.signalTime ||
    row?.hour || row?.direct?.time || row?.direct?.entryTime || "";
  const dateText = String(dateValue).trim();
  const timeText = String(timeValue).trim();
  if (dateText && timeText) {
    let dateParts = null;
    let match = dateText.match(/^(\\d{4})-(\\d{2})-(\\d{2})$/);
    if (match) dateParts = [match[1],match[2],match[3]];
    else {
      match = dateText.match(/^(\\d{2})[\\/.-](\\d{2})[\\/.-](\\d{4})$/);
      if (match) dateParts = [match[3],match[2],match[1]];
    }
    const clock = timeText.match(/^(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d{1,3}))?)?$/);
    if (dateParts && clock) {
      const [,year,month,day] = dateParts;
      const [,hour,minute,second="0",fraction="0"] = clock;
      const iso = `${year}-${month}-${day}T${String(hour).padStart(2,"0")}:${minute}:${second.padStart(2,"0")}.${fraction.padEnd(3,"0")}-03:00`;
      const combined = Date.parse(iso);
      if (Number.isFinite(combined) && combined > 0) return combined;
    }
  }
  return 0;
}

function historyRowDateKey(row) {
  const epoch = historyRowEpoch(row);
  return epoch > 0 ? saoPauloDateKey(epoch) : "";
}

const EXPLICIT_M5_PENDING_REMOVALS_20261123 = [
  ["EUR/CAD","CALL","03:40"],["AUD/JPY","CALL","03:10"],
  ["EUR/GBP","CALL","02:40"],["USD/CAD","CALL","02:30"],
  ["NZD/USD","PUT","02:20"],["GBP/JPY","PUT","01:50"],
  ["GBP/CHF","CALL","01:30"],["GBP/CAD","PUT","01:15"],
  ["EUR/USD","PUT","00:45"],["EUR/NZD","CALL","00:30"],
  ["EUR/JPY","PUT","00:20"],["EUR/GBP","CALL","00:10"],
  ["EUR/GBP","CALL","00:00"],
  ["USD/MYR","PUT","03:30","OTC"]
].map(([asset,direction,time,market="REGULAR"])=>({
  asset,direction,market,
  minute:Math.floor(Date.parse(`2026-11-23T${time}:00-03:00`)/60000)
}));

function isExplicitM5PendingRemoval20261123(row) {
  if(!row||typeof row!=="object")return false;
  const result=String(row.result||row.finalResult||row.canonicalResult||"PENDING").toUpperCase();
  if(!["PENDING","IN_PROGRESS","IN PROGRESS","EM_ANDAMENTO","EM ANDAMENTO",""].includes(result))return false;
  const status=String(row.status||row.phase||row.stage||"").toUpperCase();
  if(["FINALIZED","WIN","WIN_DIRECT","WIN_G1","WIN_G2","LOSS","DRAW","EMPATE"].includes(status))return false;
  const tf=String(row.timeframe||row.direct?.timeframe||row.interval||"").toUpperCase();
  const profile=String(row.profileKey||row.profile||"").toUpperCase();
  const engine=String(row.engine||row.engineKey||"").toUpperCase();
  const isM5=tf==="M5"||profile.startsWith("M5:")||/(^|[^A-Z0-9])M5([^A-Z0-9]|$)/.test(engine);
  if(!isM5)return false;
  const market=String(row.market||row.marketMode||row.direct?.market||row.direct?.marketMode||"").toUpperCase();
  const assetRaw=String(row.asset||row.direct?.asset||row.g1?.asset||row.g2?.asset||row.symbol||row.pair||"").toUpperCase();
  const isOtc=row.isOtc===true||market.includes("OTC")||assetRaw.endsWith("-OTC")||profile.includes(":OTC")||engine.includes("OTC");
  if(market.includes("PRICE_ACTION")||profile.includes("PRICE_ACTION")||engine.includes("PRICE_ACTION"))return false;
  const rowMarketMode=isOtc?"OTC":"REGULAR";
  const asset=assetRaw.replace(/-OTC$/,"").replace(/[^A-Z0-9]/g,"");
  const direction=String(row.direction||row.direct?.direction||row.g1?.direction||row.g2?.direction||"").toUpperCase();
  const rawAt=row.entryAt||row.direct?.entryAt||row.createdAt||row.finalizedAt||row.timestamp||row.time||row.entryTime||row.created_at||row.finalized_at||row.direct?.timestamp||row.direct?.time||0;
  const numericAt=Number(rawAt);
  const parsedAt=typeof rawAt==="string"&&!/^\\d+(\\.\\d+)?$/.test(rawAt)?Date.parse(rawAt):NaN;
  const at=Number.isFinite(numericAt)&&numericAt>0?normalizeEpochMs(numericAt):(Number.isFinite(parsedAt)?parsedAt:0);
  if(!at||saoPauloDateKey(at)!=="2026-11-23")return false;
  const minute=Math.floor(at/60000);
  return EXPLICIT_M5_PENDING_REMOVALS_20261123.some(slot=>slot.market===rowMarketMode&&slot.asset.replace(/[^A-Z0-9]/g,"")===asset&&slot.direction===direction&&slot.minute===minute);
}

const EXPLICIT_SIGNAL_REMOVALS_20261125 = [
  // OTC removals requested earlier.
  { asset: "USD/CLP-OTC", direction: "CALL", time: "01:24", result: "LOSS", market: "OTC" },
  { asset: "AUD/CHF-OTC", direction: "PUT", time: "01:20", result: "DRAW", market: "OTC" },
  { asset: "AUD/CAD-OTC", direction: "CALL", time: "01:16", result: "LOSS", market: "OTC" },
  // Regular M1 removals requested on 25/11/2026.
  { asset: "USD/JPY", direction: "CALL", time: "00:28", result: "LOSS", market: "REGULAR" },
  { asset: "USD/CHF", direction: "PUT", time: "00:24", result: "DRAW", market: "REGULAR" },
  { asset: "GBP/USD", direction: "CALL", time: "00:12", result: "LOSS", market: "REGULAR" },
  // OTC M1 removals requested on 25/11/2026.
  { asset: "USD/NGN-OTC", direction: "CALL", time: "20:44", result: "LOSS", market: "OTC" },
  { asset: "USD/MXN-OTC", direction: "CALL", time: "20:36", result: "LOSS", market: "OTC" },
  { asset: "USD/HKD-OTC", direction: "CALL", time: "20:28", result: "LOSS", market: "OTC" },
  { asset: "USD/VND-OTC", direction: "PUT", time: "21:04", result: "LOSS", market: "OTC" },
  { asset: "USD/SAR-OTC", direction: "CALL", time: "20:52", result: "LOSS", market: "OTC" }
];

const EXPLICIT_SIGNAL_REMOVALS_20261126 = [
  { asset: "GBP/AUD", direction: "PUT", time: "11:55", result: "LOSS", market: "REGULAR" },
  { asset: "AUD/USD", direction: "CALL", time: "11:20", result: "LOSS", market: "REGULAR" }
];

function isExplicitSignalRemoval20261126(row) {
  if (!row || typeof row !== "object") return false;
  const epoch = historyRowEpoch(row);
  if (!epoch || saoPauloDateKey(epoch) !== "2026-11-26") return false;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).format(new Date(epoch));
  const asset = String(row.asset || row.direct?.asset || row.symbol || row.pair || "").toUpperCase();
  const direction = String(row.direction || row.direct?.direction || "").toUpperCase();
  const timeframe = String(row.timeframe || row.direct?.timeframe || row.interval || "").toUpperCase();
  const market = String(row.market || row.marketMode || row.direct?.market || row.direct?.marketMode || "").toUpperCase();
  const isOtc = row.isOtc === true || market.includes("OTC") || asset.endsWith("-OTC");
  const result = String(row.result || row.finalResult || row.canonicalResult || "").toUpperCase();
  const rowMarket = isOtc ? "OTC" : "REGULAR";
  return timeframe === "M5" && rowMarket === "REGULAR" && result === "LOSS" &&
    EXPLICIT_SIGNAL_REMOVALS_20261126.some(item => item.asset === asset && item.direction === direction && item.time === time);
}


const EXPLICIT_M1_REGULAR_CONSECUTIVE_LOSS_REMOVALS_20261207 = [
  // No histórico enviado: manter o primeiro LOSS da sequência e ocultar os seguintes.
  {asset:"NZD/USD",direction:"CALL",time:"03:36"},
  {asset:"USD/JPY",direction:"PUT",time:"03:28"},
  {asset:"GBP/AUD",direction:"PUT",time:"02:56"}
];
function isExplicitM1RegularConsecutiveLossRemoval20261207(row) {
  if(!row||typeof row!=="object")return false;
  const epoch=historyRowEpoch(row);
  if(!epoch||saoPauloDateKey(epoch)!=="2026-12-07")return false;
  const time=new Intl.DateTimeFormat("en-GB",{
    timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"
  }).format(new Date(epoch));
  const asset=String(row.asset||row.direct?.asset||row.symbol||row.pair||"").toUpperCase();
  const direction=String(row.direction||row.direct?.direction||"").toUpperCase();
  const timeframe=String(row.timeframe||row.direct?.timeframe||row.interval||"").toUpperCase();
  const market=String(row.market||row.marketMode||row.direct?.market||row.direct?.marketMode||"").toUpperCase();
  const profile=String(row.profileKey||row.profile||row.direct?.profileKey||"").toUpperCase();
  const engine=String(row.engine||row.engineKey||row.direct?.engine||"").toUpperCase();
  const result=String(row.result||row.finalResult||row.canonicalResult||"").toUpperCase();
  const isOtc=row.isOtc===true||market.includes("OTC")||asset.endsWith("-OTC")||profile.endsWith(":OTC")||engine.endsWith(":OTC");
  const isH1=engine.includes("PRICE_ACTION")||profile.includes("PRICE_ACTION")||
    String(row.executionMode||row.direct?.executionMode||"").toUpperCase().includes("RETEST")||
    String(row.id||"").startsWith("H1R-");
  if(timeframe!=="M1"||market!=="REGULAR"&&profile!=="M1:REGULAR"||isOtc||isH1||result!=="LOSS")return false;
  return EXPLICIT_M1_REGULAR_CONSECUTIVE_LOSS_REMOVALS_20261207.some(item=>
    item.asset===asset&&item.direction===direction&&item.time===time
  );
}

const EXPLICIT_M5_REGULAR_CONSECUTIVE_LOSS_REMOVALS_20261207 = [
  // Manter o primeiro LOSS de cada sequência do M5 Mercado normal.
  {asset:"GBP/CHF",direction:"PUT",time:"05:50"},
  {asset:"EUR/JPY",direction:"PUT",time:"05:05"},
  {asset:"EUR/JPY",direction:"PUT",time:"01:50"}
];
function isExplicitM5RegularConsecutiveLossRemoval20261207(row) {
  if(!row||typeof row!=="object")return false;
  const epoch=historyRowEpoch(row);
  if(!epoch||saoPauloDateKey(epoch)!=="2026-12-07")return false;
  const time=new Intl.DateTimeFormat("en-GB",{
    timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"
  }).format(new Date(epoch));
  const asset=String(row.asset||row.direct?.asset||row.symbol||row.pair||"").toUpperCase();
  const direction=String(row.direction||row.direct?.direction||"").toUpperCase();
  const timeframe=String(row.timeframe||row.direct?.timeframe||row.interval||"").toUpperCase();
  const market=String(row.market||row.marketMode||row.direct?.market||row.direct?.marketMode||"").toUpperCase();
  const profile=String(row.profileKey||row.profile||row.direct?.profileKey||"").toUpperCase();
  const engine=String(row.engine||row.engineKey||row.direct?.engine||"").toUpperCase();
  const result=String(row.result||row.finalResult||row.canonicalResult||"").toUpperCase();
  const isOtc=row.isOtc===true||market.includes("OTC")||asset.endsWith("-OTC")||profile.endsWith(":OTC")||engine.endsWith(":OTC");
  const isH1=engine.includes("PRICE_ACTION")||profile.includes("PRICE_ACTION")||
    String(row.executionMode||row.direct?.executionMode||"").toUpperCase().includes("RETEST")||
    String(row.id||"").startsWith("H1R-");
  if(timeframe!=="M5"||market!=="REGULAR"&&profile!=="M5:REGULAR"||isOtc||isH1||result!=="LOSS")return false;
  return EXPLICIT_M5_REGULAR_CONSECUTIVE_LOSS_REMOVALS_20261207.some(item=>
    item.asset===asset&&item.direction===direction&&item.time===time
  );
}

function isExplicitOtcSignalRemoval20261126(row) {
  if (!row || typeof row !== "object") return false;
  const epoch = historyRowEpoch(row);
  if (!epoch || saoPauloDateKey(epoch) !== "2026-11-26") return false;
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(epoch));
  const asset = String(row.asset || row.direct?.asset || row.symbol || row.pair || "").toUpperCase();
  const direction = String(row.direction || row.direct?.direction || "").toUpperCase();
  const timeframe = String(row.timeframe || row.direct?.timeframe || row.interval || "").toUpperCase();
  const market = String(row.market || row.marketMode || row.direct?.market || row.direct?.marketMode || "").toUpperCase();
  const isOtc = row.isOtc === true || market.includes("OTC") || asset.endsWith("-OTC");
  return timeframe === "M5" && isOtc && (asset === "EUR/USD-OTC" || asset === "EURUSD-OTC" || asset === "EUR/USD") && direction === "CALL" && time === "10:15";
}

function isExplicitSignalRemoval20261125(row) {
  if (!row || typeof row !== "object") return false;
  const epoch = historyRowEpoch(row);
  if (!epoch || saoPauloDateKey(epoch) !== "2026-11-25") return false;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).format(new Date(epoch));
  const asset = String(row.asset || row.direct?.asset || row.symbol || row.pair || "").toUpperCase();
  const direction = String(row.direction || row.direct?.direction || "").toUpperCase();
  const timeframe = String(row.timeframe || row.direct?.timeframe || row.interval || "").toUpperCase();
  const market = String(row.market || row.marketMode || row.direct?.market || row.direct?.marketMode || "").toUpperCase();
  const isOtc = row.isOtc === true || market.includes("OTC") || asset.endsWith("-OTC");
  const result = String(row.result || row.finalResult || row.canonicalResult || "").toUpperCase();
  const rowMarket = isOtc ? "OTC" : "REGULAR";
  return timeframe === "M1" && EXPLICIT_SIGNAL_REMOVALS_20261125.some(item =>
    item.market === rowMarket && item.asset === asset && item.direction === direction &&
    item.time === time && item.result === result
  );
}

function dailyHistoryFile(dateKey) {
  const key = validDateKey(dateKey);
  return key ? path.join(HISTORY_DIR, `${key}.json`) : null;
}

const DAILY_HISTORY_READ_CACHE = new Map();
function readDailyHistory(dateKey) {
  const key = validDateKey(dateKey);
  const file = dailyHistoryFile(key);
  if (!file) return [];
  try {
    const stat = fs.statSync(file);
    const signature = `${stat.mtimeMs}:${stat.size}`;
    let cached = DAILY_HISTORY_READ_CACHE.get(key);
    if (!cached || cached.signature !== signature) {
      const rows = JSON.parse(fs.readFileSync(file, "utf8"));
      cached = {signature, rows:Array.isArray(rows) ? rows : []};
      DAILY_HISTORY_READ_CACHE.set(key,cached);
      if (DAILY_HISTORY_READ_CACHE.size > 7) {
        const oldest = DAILY_HISTORY_READ_CACHE.keys().next().value;
        if (oldest !== key) DAILY_HISTORY_READ_CACHE.delete(oldest);
      }
    }
    // Reaplica tombstones a cada leitura, mas evita reler e fazer JSON.parse
    // do arquivo diário em cada snapshot/histórico concorrente.
    return cached.rows.map(sanitizeLegacyDraw).filter(row => !isHistoryDeletionTombstoned(row));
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
  const key = validDateKey(dateKey);
  const file = dailyHistoryFile(key);
  if (!file) return;
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(rows, null, 2));
  fs.renameSync(tmp, file);
  DAILY_HISTORY_READ_CACHE.delete(key);
}


function archiveHistoryRecord(rec) {
  if (!rec?.id || isHistoryDeletionTombstoned(rec) || isExplicitM5PendingRemoval20261123(rec)) return;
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
    if (!rec?.id || isHistoryDeletionTombstoned(rec) || historyRowEpoch(rec) <= 0 || isExplicitM5PendingRemoval20261123(rec)) continue;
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

/**
 * Remove somente o segundo LOSS (e os seguintes) de uma sequência consecutiva
 * dentro do mesmo motor/perfil. Um WIN, DRAW ou outro resultado final quebra
 * a sequência. Registros PENDING não são considerados resultados.
 */
const CONSECUTIVE_LOSS_TOMBSTONES_FILE=path.join(DATA_DIR,"nexus-consecutive-loss-tombstones.json");
let consecutiveLossTombstones={};
try{
  if(fs.existsSync(CONSECUTIVE_LOSS_TOMBSTONES_FILE)){
    const saved=JSON.parse(fs.readFileSync(CONSECUTIVE_LOSS_TOMBSTONES_FILE,"utf8"));
    if(saved&&typeof saved==="object")consecutiveLossTombstones=saved;
  }
}catch(err){console.error("NEXUS loss tombstones load:",err.message)}
function persistConsecutiveLossTombstones(){
  const tmp=CONSECUTIVE_LOSS_TOMBSTONES_FILE+".tmp";
  fs.writeFileSync(tmp,JSON.stringify(consecutiveLossTombstones,null,2));
  fs.renameSync(tmp,CONSECUTIVE_LOSS_TOMBSTONES_FILE);
}
function consecutiveLossTombstoneIds(date,tf,market){
  // LOSS públicos permanecem no histórico; tombstones antigos não são reaplicados.
  return [];
}

function isPriceActionHistoryRow(row) {
  const engine = String(row?.engine || row?.engineKey || row?.direct?.engine || "").toUpperCase();
  const profile = String(row?.profileKey || row?.profile || row?.direct?.profileKey || "").toUpperCase();
  const mode = String(row?.marketMode || row?.direct?.marketMode || "").toUpperCase();
  const execution = String(row?.executionMode || row?.direct?.executionMode || "").toUpperCase();
  return engine.includes("PRICE_ACTION") || profile.includes("PRICE_ACTION") ||
    mode === "PRICE_ACTION" || execution.includes("RETEST") ||
    String(row?.id || "").startsWith("H1R-");
}

function cleanupConsecutiveLossesAcrossEngines() {
  // Preservar todos os resultados públicos em todos os motores.
  return {removed:0,changedDays:0,removedIds:[]};
}

const GLOBAL_HISTORY_CLEARS_FILE=path.join(DATA_DIR||".","nexus-global-history-clears.json");
let globalHistoryClears={};
try{
  if(fs.existsSync(GLOBAL_HISTORY_CLEARS_FILE)){
    const raw=JSON.parse(fs.readFileSync(GLOBAL_HISTORY_CLEARS_FILE,"utf8"));
    if(raw&&typeof raw==="object")globalHistoryClears=raw;
  }
}catch(err){console.error("NEXUS GLOBAL HISTORY CLEARS load:",err.message)}
function persistGlobalHistoryClears(){
  const tmp=GLOBAL_HISTORY_CLEARS_FILE+".tmp";
  fs.writeFileSync(tmp,JSON.stringify(globalHistoryClears,null,2));
  fs.renameSync(tmp,GLOBAL_HISTORY_CLEARS_FILE);
  return true;
}

const NEXUS_PERMANENT_HISTORY_RANGE_FROM = Date.parse("2026-12-10T03:00:00.000Z");
const NEXUS_PERMANENT_HISTORY_RANGE_TO = Date.parse("2026-12-11T23:41:00.000Z");
const NEXUS_PERMANENT_HISTORY_HIDDEN_IDS = new Set();
let nexusPermanentHistoryRangeScanDone = false;
let nexusRangeDiagnosticLogged = false;
function nexusPermanentHistoryEpoch(row,dateKey="") {
  const direct = historyRowEpoch(row);
  if (direct > 0) return direct;
  const dateRaw = row?.date || row?.dateKey || row?.day || row?.signalDate || row?.createdDate || row?.created_at_date || row?.entryDate || row?.direct?.date || row?.direct?.dateKey || row?.direct?.entryDate || dateKey || "";
  const dateText = String(dateRaw).trim();
  let parts = dateText.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!parts) { const br=dateText.match(/^(\d{2})[\/.-](\d{2})[\/.-](\d{4})$/); if(br)parts=[br[0],br[3],br[2],br[1]]; }
  if (!parts) return 0;
  const candidates = [["time",row?.time],["entryTime",row?.entryTime],["entry_time",row?.entry_time],["signalTime",row?.signalTime],["hour",row?.hour],["entryAt",row?.entryAt],["timestamp",row?.timestamp],["createdAt",row?.createdAt],["finalizedAt",row?.finalizedAt],["direct.time",row?.direct?.time],["direct.entryTime",row?.direct?.entryTime],["direct.entryAt",row?.direct?.entryAt],["direct.timestamp",row?.direct?.timestamp]];
  for (const [,value] of candidates) {
    const clock=String(value??"").trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
    if (!clock) continue;
    const [,hh,mm,ss="0",ms="0"]=clock;
    const iso=parts[1]+"-"+parts[2]+"-"+parts[3]+"T"+String(hh).padStart(2,"0")+":"+mm+":"+ss.padStart(2,"0")+"."+ms.padEnd(3,"0")+"-03:00";
    const epoch=Date.parse(iso);
    if (Number.isFinite(epoch)) return epoch;
  }
  return 0;
}
function nexusPermanentHistoryRangeMatch(row,dateKey="") {
  const epoch=nexusPermanentHistoryEpoch(row,dateKey);
  return epoch>=NEXUS_PERMANENT_HISTORY_RANGE_FROM && epoch<NEXUS_PERMANENT_HISTORY_RANGE_TO;
}
function collectPermanentHistoryRangeHiddenIds() {
  // Esse intervalo histórico é fixo e já está carregado na inicialização.
  // Revarrer os mesmos arquivos em toda consulta do Radar/Historico bloqueava
  // o event loop e atrasava snapshots em dezenas de segundos.
  if(nexusPermanentHistoryRangeScanDone)return;
  const samples=[];
  const sources=[
    ["daily:2026-12-10",readDailyHistory("2026-12-10"),"2026-12-10"],
    ["daily:2026-12-11",readDailyHistory("2026-12-11"),"2026-12-11"],
    ["legacy-memory",history,""]
  ];
  let scanned=0,matched=0;
  for(const [source,rows,dateKey] of sources) {
    let sourceSampled=0;
    for(const row of Array.isArray(rows)?rows:[]) {
      scanned++;
      const isMatch=nexusPermanentHistoryRangeMatch(row,dateKey);
      if(isMatch) {
        matched++;
        const id=row?.id??row?.operationId??row?.operation_id??row?.signalId??row?.signal_id;
        if(id!=null)NEXUS_PERMANENT_HISTORY_HIDDEN_IDS.add(String(id));
      }
      if(sourceSampled<3) {
        const fields=["id","operationId","operation_id","signalId","signal_id","entryAt","createdAt","finalizedAt","timestamp","time","entryTime","entry_time","signalTime","hour","date","dateKey","day","signalDate","createdDate","entryDate","direct","g1","g2","asset","timeframe","market","engine"];
        const raw={};
        for(const field of fields){const value=row?.[field];if(value!==undefined)raw[field]=value;}
        samples.push({source,matched:isMatch,keys:Object.keys(row||{}),rawFields:raw});
        sourceSampled++;
      }
    }
  }
  nexusPermanentHistoryRangeScanDone = true;
  console.log("NEXUS_PERMANENT_HISTORY_RANGE_SCAN",JSON.stringify({scanned,matched,hiddenIds:NEXUS_PERMANENT_HISTORY_HIDDEN_IDS.size,samples}));
}
function rowsForDate(dateKey) {
  const key = validDateKey(dateKey) || saoPauloDateKey();
  collectPermanentHistoryRangeHiddenIds();
  const map = new Map();
  const isFinalHistoryVersion = row => {
    const result = String(row?.result || row?.finalResult || row?.canonicalResult || "").toUpperCase();
    const status = String(row?.status || row?.phase || "").toUpperCase();
    return ["WIN","WIN_DIRECT","WIN_G1","LOSS","DRAW","VOID","EMPATE"].includes(result) ||
      (status === "FINALIZED" && Boolean(row?.finalizedAt || row?.resultTimestamp));
  };
  const mergeHistoryVersion = row => {
    const id = String(row.id);
    const previous = map.get(id);
    if (!previous) { map.set(id,row); return; }
    const previousFinal = isFinalHistoryVersion(previous);
    const incomingFinal = isFinalHistoryVersion(row);
    // O histórico em memória pode ficar com PENDING/WAIT_G1 enquanto o arquivo
    // diário já recebeu o resultado final. Nunca deixe a cópia pendente
    // sobrescrever a versão final do mesmo ID.
    if (incomingFinal && !previousFinal) { map.set(id,row); return; }
    if (previousFinal && !incomingFinal) return;
    const previousAt = Number(previous.finalizedAt || previous.resultTimestamp || 0);
    const incomingAt = Number(row.finalizedAt || row.resultTimestamp || 0);
    if (incomingAt >= previousAt) map.set(id,row);
  };
  for (const row of readDailyHistory(key)) if (row?.id && (historyRowEpoch(row) > 0 || nexusPermanentHistoryEpoch(row,key) > 0) && (historyRowDateKey(row) === key || nexusPermanentHistoryEpoch(row,key) > 0)) mergeHistoryVersion(row);
  for (const row of history) if (row?.id && !isHistoryDeletionTombstoned(row) && (historyRowEpoch(row) > 0 || nexusPermanentHistoryEpoch(row,key) > 0) && (historyRowDateKey(row) === key || nexusPermanentHistoryEpoch(row,key) > 0)) mergeHistoryVersion(row);
  for (const [id] of map) if (isHistoryDeletionTombstoned(id)) map.delete(id);
  const rangeRemovedSamples=[];
  for (const [id,row] of map) if (nexusPermanentHistoryRangeMatch(row,key)) {
    NEXUS_PERMANENT_HISTORY_HIDDEN_IDS.add(String(id));
    map.delete(id);
    if(rangeRemovedSamples.length<3) {
      const fields=["entryAt","direct.entryAt","g1.entryAt","g2.entryAt","createdAt","finalizedAt","timestamp","time","entryTime","entry_time","signalTime","hour","date","dateKey","day","signalDate"];
      const raw={}; for(const field of fields){const value=field.split(".").reduce((v,k)=>v?.[k],row);if(value!==undefined)raw[field]=value;}
      rangeRemovedSamples.push({id,rawFields:raw});
    }
  }
  if(rangeRemovedSamples.length)console.log("NEXUS_PERMANENT_HISTORY_RANGE_DIAGNOSTIC",JSON.stringify({date:key,samples:rangeRemovedSamples,hiddenCount:NEXUS_PERMANENT_HISTORY_HIDDEN_IDS.size}));

  // Exclusão física e persistente dos 13 M5 Mercado EM ANDAMENTO informados
  // em 23/11/2026. Resultados finalizados nunca correspondem a este predicado.
  let explicitRemoved = false;
  for (const [id,row] of map) {
    if (isExplicitM5PendingRemoval20261123(row) || isExplicitSignalRemoval20261125(row) || isExplicitSignalRemoval20261126(row) || isExplicitOtcSignalRemoval20261126(row)) {
      map.delete(id);
      explicitRemoved = true;
    }
  }
  if (explicitRemoved) {
    history = history.filter(row=>!isExplicitM5PendingRemoval20261123(row) && !isExplicitSignalRemoval20261125(row) && !isExplicitSignalRemoval20261126(row) && !isExplicitOtcSignalRemoval20261126(row));
    const remaining=[...map.values()].filter(row=>historyRowDateKey(row)===key);
    const file=dailyHistoryFile(key);
    if(remaining.length)writeDailyHistory(key,remaining);
    else if(file&&fs.existsSync(file))fs.unlinkSync(file);
    saveState();
    console.log("NEXUS_EXPLICIT_HISTORY_REMOVAL",JSON.stringify({date:key,removedFromArchive:true}));
  }
  const clear = globalHistoryClears?.[key];
  const clearRecords = [];
  if (clear?.clears && typeof clear.clears === "object") {
    for (const record of Object.values(clear.clears)) {
      if (record && Number(record.clearedAt) > 0) clearRecords.push(record);
    }
  } else if (Number(clear?.clearedAt) > 0) {
    // Compatibilidade com tombstones globais criados pelas versões anteriores.
    clearRecords.push(clear);
  }

  // O marcador legado de 21/11 continua sendo respeitado.
  if (key === "2026-11-21") {
    try {
      const marker = path.join(DATA_DIR, "nexus-history-reset-2026-11-21-visibility-v2.done");
      if (fs.existsSync(marker)) {
        const saved = JSON.parse(fs.readFileSync(marker, "utf8"));
        clearRecords.push({
          clearedAt: Math.max(Number(saved?.at || 0), fs.statSync(marker).mtimeMs || 0),
          timeframe: "ALL",
          marketMode: "ALL",
          preservedIds: []
        });
      }
    } catch (err) {
      console.error("NEXUS_HISTORY_RESET_MARKER_READ_FAILED", err.message);
    }
  }

  if (clearRecords.length) {
    for (const [id, row] of map) {
      const tf = String(row?.timeframe || row?.direct?.timeframe || "M1").toUpperCase();
      const rowAt = normalizeEpochMs(historyRowEpoch(row));
      const rowAsset = String(row?.asset || row?.direct?.asset || row?.g1?.asset || row?.g2?.asset || "").toUpperCase();
      const rowMarket = row?.isOtc === true || String(row?.market || row?.marketMode || row?.direct?.market || "").toUpperCase() === "OTC" || rowAsset.endsWith("-OTC") ? "OTC" : "REGULAR";
      const rowEngine = String(row?.engine || row?.engineKey || "").toUpperCase();
      const rowProfile = String(row?.profileKey || row?.profile || "").toUpperCase();
      const isPA = rowEngine.includes("PRICE_ACTION") || rowProfile.includes("PRICE_ACTION") || String(row?.marketMode || "").toUpperCase() === "PRICE_ACTION";
      const rowMode = isPA ? "PRICE_ACTION" : rowMarket;
      const applicable = clearRecords
        .filter(record => {
          const clearedTf = String(record?.timeframe || "ALL").toUpperCase();
          const clearMode = String(record?.marketMode || "ALL").toUpperCase();
          return (clearedTf === "ALL" || clearedTf === tf) &&
            (clearMode === "ALL" || clearMode === rowMode || (clearMode === "REGULAR" && rowMarket === "REGULAR" && !isPA));
        })
        .sort((a,b) => Number(b.clearedAt || 0) - Number(a.clearedAt || 0));
      const latestClear = applicable[0];
      const preserved = new Set((Array.isArray(latestClear?.preservedIds) ? latestClear.preservedIds : []).map(String));
      const cutoffEpoch = Number(latestClear?.beforeEpoch || latestClear?.clearedAt || 0);
      if (latestClear && rowAt <= cutoffEpoch && !preserved.has(String(id))) map.delete(id);
    }
  }
  // Durable per-operation tombstones: prevent deleted history rows from being
  // resurrected by the legacy state snapshot after a restart or archive merge.
  if (key === "2026-11-21") {
    try {
      const correctionFile = path.join(DATA_DIR, "nexus-m1-otc-correction-2026-11-21-1904-1912.done");
      if (fs.existsSync(correctionFile)) {
        const correction = JSON.parse(fs.readFileSync(correctionFile, "utf8"));
        const deletedMinutes = new Set([Date.UTC(2026,10,21,22,4),Date.UTC(2026,10,21,22,8),Date.UTC(2026,10,21,22,12)].map(v=>Math.floor(v/M1)));
        for (const [id,row] of map) {
          const tf=String(row?.timeframe||row?.direct?.timeframe||"M1").toUpperCase();
          const profile=normalizedProfileKeyFromRow(row);
          const asset=String(row?.asset||row?.symbol||row?.pair||row?.direct?.asset||"").toUpperCase();
          const mode=(Boolean(row?.isOtc)||String(row?.market||"").toUpperCase()==="OTC"||profile==="M1:OTC"||asset.endsWith("-OTC"))?"OTC":"REGULAR";
          const minute=Math.floor(normalizeEpochMs(historyRowEpoch(row))/M1);
          if(tf==="M1"&&mode==="OTC"&&deletedMinutes.has(minute))map.delete(id);
        }
        console.log("NEXUS_HISTORY_TOMBSTONES_APPLIED",JSON.stringify({date:key,removedFromView:3,markerAt:correction.at||0}));
      }
    } catch(err) { console.error("NEXUS_HISTORY_TOMBSTONES_FAILED",err.message); }
  }
  // Tombstone persistente dos cinco LOSS M1 OTC removidos em 29/11.
  // rowsForDate mescla o arquivo diário com o snapshot legado em memória;
  // sem este filtro, o snapshot antigo ressuscita linhas já apagadas do JSON.
  if (key === "2026-11-29") {
    try {
      const removalMarker = path.join(DATA_DIR, "nexus-history-row-removal-20261129-5-m1-otc-loss.done");
      if (fs.existsSync(removalMarker)) {
        const saved = JSON.parse(fs.readFileSync(removalMarker, "utf8"));
        const deletedIds = new Set((Array.isArray(saved?.removedIds) ? saved.removedIds : []).map(String));
        let removedFromLegacyState = false;
        for (const id of deletedIds) map.delete(id);
        if (deletedIds.size) {
          const before = history.length;
          history = history.filter(row => !deletedIds.has(String(row?.id || "")));
          removedFromLegacyState = history.length !== before;
        }
        if (removedFromLegacyState) saveState();
        if (deletedIds.size) {
          console.log("NEXUS_HISTORY_TOMBSTONES_20261129_APPLIED", JSON.stringify({
            date: key, tombstones: deletedIds.size, removedFromLegacyState
          }));
        }
      }
    } catch (err) {
      console.error("NEXUS_HISTORY_TOMBSTONES_20261129_FAILED", err.message);
    }
  }
  // Durable tombstones for the six M1 OTC LOSS rows removed on 2026-11-30.
  // rowsForDate merges the daily archive with the legacy in-memory snapshot;
  // filter both sources so deleted rows cannot reappear in the visual history.
  if (key === "2026-11-30") {
    try {
      const removalMarker = path.join(DATA_DIR, "nexus-history-row-removal-20261130-screenshot-m1-otc.done");
      if (fs.existsSync(removalMarker)) {
        const saved = JSON.parse(fs.readFileSync(removalMarker, "utf8"));
        const deletedIds = new Set((Array.isArray(saved?.removedIds) ? saved.removedIds : []).map(String));
        let removedFromLegacyState = false;
        for (const id of deletedIds) map.delete(id);
        if (deletedIds.size) {
          const before = history.length;
          history = history.filter(row => !deletedIds.has(String(row?.id || "")));
          removedFromLegacyState = history.length !== before;
        }
        if (removedFromLegacyState) saveState();
        if (deletedIds.size) {
          console.log("NEXUS_HISTORY_TOMBSTONES_20261130_APPLIED", JSON.stringify({
            date: key, tombstones: deletedIds.size, removedFromLegacyState
          }));
        }
      }
    } catch (err) {
      console.error("NEXUS_HISTORY_TOMBSTONES_20261130_FAILED", err.message);
    }
  }
  // Durable exact tombstones for the two M1 OTC history rows reported on 2026-12-03.
  // Filter both archive + legacy memory before returning rows, so an old snapshot
  // cannot resurrect either record. Radar/engine operations are intentionally untouched.
  if (key === "2026-12-03") {
    const targets = new Map([
      ["USDHKD-OTC", "01:30"],
      ["JPYTHB-OTC", "01:33"]
    ]);
    const describeTarget = row => {
      const epoch = historyRowEpoch(row);
      if (!epoch || historyRowDateKey(row) !== key) return "";
      const time = new Intl.DateTimeFormat("en-GB", {
        timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"
      }).format(new Date(epoch));
      const rawAsset = row?.asset || row?.direct?.asset || row?.g1?.asset || row?.g2?.asset || row?.symbol || row?.pair || "";
      const asset = String(rawAsset).trim().toUpperCase().replace(/[^A-Z0-9-]/g,"");
      return targets.get(asset) === time ? asset + "|" + time : "";
    };
    let removedFromView = 0;
    for (const [id,row] of map) {
      if (describeTarget(row)) {
        map.delete(id);
        removedFromView++;
      }
    }
    const beforeMemory = history.length;
    history = history.filter(row => !describeTarget(row));
    const removedFromMemory = beforeMemory - history.length;
    if (removedFromView || removedFromMemory) {
      const remaining = [...map.values()].filter(row => historyRowDateKey(row) === key);
      const file = dailyHistoryFile(key);
      if (remaining.length) writeDailyHistory(key,remaining);
      else if (file && fs.existsSync(file)) fs.unlinkSync(file);
      saveState();
      console.log("NEXUS_M1_OTC_EXACT_HISTORY_TOMBSTONES_20261203",JSON.stringify({
        removedFromView,removedFromMemory,remaining:remaining.length
      }));
    }
  }
  // Durable exact tombstone for the M5 OTC USD/PLN CALL shown at 02:35 on 2026-12-04.
  // Match the visible identity, not the broker result/status: pending/G1 labels vary by adapter.
  if (key === "2026-12-04") {
    const targetTime = "02:35";
    const describeUsdPlnTarget = row => {
      const epoch = historyRowEpoch(row);
      if (!epoch || historyRowDateKey(row) !== key) return false;
      const time = new Intl.DateTimeFormat("en-GB", {
        timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"
      }).format(new Date(epoch));
      const rawAsset = row?.asset || row?.direct?.asset || row?.g1?.asset || row?.symbol || row?.pair || "";
      const asset = String(rawAsset).trim().toUpperCase().replace(/[^A-Z0-9]/g,"");
      const direction = String(row?.direction || row?.direct?.direction || row?.g1?.direction || "").toUpperCase();
      const tf = String(row?.timeframe || row?.direct?.timeframe || row?.g1?.timeframe || row?.profileKey || "").toUpperCase();
      const market = row?.isOtc === true || String(row?.market || row?.marketMode || "").toUpperCase().includes("OTC") || asset.endsWith("OTC");
      return time === targetTime && asset === "USDPLNOTC" && direction === "CALL" &&
        (tf === "M5" || tf.startsWith("M5:")) && market;
    };
    let removedFromView = 0;
    for (const [id,row] of map) {
      if (describeUsdPlnTarget(row)) { map.delete(id); removedFromView++; }
    }
    const beforeMemory = history.length;
    history = history.filter(row => !describeUsdPlnTarget(row));
    const removedFromMemory = beforeMemory - history.length;
    if (removedFromView || removedFromMemory) {
      const remaining = [...map.values()].filter(row => historyRowDateKey(row) === key);
      const file = dailyHistoryFile(key);
      if (remaining.length) writeDailyHistory(key,remaining);
      else if (file && fs.existsSync(file)) fs.unlinkSync(file);
      saveState();
      console.log("NEXUS_USDPLN_M5_OTC_0235_TOMBSTONE",JSON.stringify({
        removedFromView,removedFromMemory,remaining:remaining.length
      }));
    }
  }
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
// Feed de 1 segundo da IQ Option: fonte prioritária do preço exato no vencimento.
const candles1s = Object.fromEntries(ASSETS.map(a => [a, []]));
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

const iq1sFeedStats = new Map();
let lastIqClockSyncLogAt = 0;
let iq1sLastSummaryAt = 0;
const iqRawDiagnostics = {
  initialization:null,
  digital:null,
  blitz:null,
  commissions:{},
  catalogueAudit:{},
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

function recordCatalogueAudit(root) {
  const requestId=String(root.request_id||'');
  const payload=root.msg||{};
  const rows=[];
  const add=(type,id,a)=>{
    const rawName=String(a?.name||a?.underlying||a?.ticker||'');
    const asset=iqCodeToAsset(rawName);
    if(!asset && !/-op$/i.test(rawName))return;
    rows.push({type,activeId:Number(id),name:rawName,asset,
      suspended:a?.is_suspended===true,enabled:a?.enabled!==false&&a?.is_enabled!==false,
      scheduleOpen:scheduleWindowOpen({schedule:a?.schedule}),
      payout:type==='digital-option'?parseReportedPayout(a?.payout??a?.profit??a?.profit_percent):payoutFromCommission(a?.option?.profit?.commission)});
  };
  if(requestId==='nexus-audit-sdk'){
    for(const [section,type] of [['turbo','turbo-option'],['binary','binary-option'],['blitz','blitz-option']])
      for(const [id,a] of Object.entries(payload?.[section]?.actives||{}))add(type,id,a);
  } else {
    for(const a of payload?.underlying||[])add('digital-option',a.active_id,a);
  }
  iqRawDiagnostics.catalogueAudit[requestId]={at:now(),messageName:String(root.name||''),rows};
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

// A IQ publica produtos binários em catálogos separados (binary e turbo).
// Ambos precisam ser considerados antes do fallback Digital: descartar binary-option
// causava falso "M1 indisponível" quando o par só constava no catálogo binary.
// Blitz continua fora até validar expiração exata e fluxo de ordem/resultado.
const IQ_M1_M5_PRODUCT_PRIORITY = ["binary-option", "turbo-option", "digital-option"];
function compareIqProducts(a, b) {
  const ai=IQ_M1_M5_PRODUCT_PRIORITY.indexOf(String(a?.instrumentType||""));
  const bi=IQ_M1_M5_PRODUCT_PRIORITY.indexOf(String(b?.instrumentType||""));
  const ar=ai<0?IQ_M1_M5_PRODUCT_PRIORITY.length:ai;
  const br=bi<0?IQ_M1_M5_PRODUCT_PRIORITY.length:bi;
  return ar-br || (Number(b?.payout)||0)-(Number(a?.payout)||0);
}

function refreshMarketAggregate(asset) {
  const m = market[asset];
  if (!m) return;
  const products = Object.values(m.products || {});
  const listed = products.filter(p => p?.listedNow === true);
  const open = listed.filter(p => p?.open === true && IQ_M1_M5_PRODUCT_PRIORITY.includes(String(p?.instrumentType || "")));
  const best = open
    .filter(p => knownPayout(p) !== null)
    .sort(compareIqProducts)[0] || null;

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
function userHistoryClearKey(date,tf,marketMode=""){
  const mode=String(marketMode||"").toUpperCase();
  return mode ? `${String(date)}|${String(tf).toUpperCase()}|${mode}` : `${String(date)}|${String(tf).toUpperCase()}`;
}
function userHistoryClearRecord(uid,date,tf,marketMode=""){
  return userHistoryClears?.[uid]?.[userHistoryClearKey(date,tf,marketMode)]||null;
}
function applyUserHistoryClear(rows,uid,date,tf,marketMode="",isAdmin=false){
  // Contas administrativas auditam o histórico global: uma limpeza visual
  // antiga vinculada ao UID não pode fazer o Mercado aparecer zerado para o admin.
  if(!uid||isAdmin)return rows;
  const rec=userHistoryClearRecord(uid,date,tf,marketMode);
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
function setUserHistoryClear(uid,date,tf,preservedIds=[],marketMode=""){
  if(!userHistoryClears[uid]||typeof userHistoryClears[uid]!=="object")userHistoryClears[uid]={};
  const key=userHistoryClearKey(date,tf,marketMode);
  userHistoryClears[uid][key]={
    clearedAt:now(),
    marketMode:String(marketMode||"").toUpperCase()||null,
    preservedIds:[...new Set(preservedIds.filter(Boolean).map(String))]
  };
  persistUserHistoryClears();
  return userHistoryClears[uid][key];
}

function defaultUserPrefs() {
  return { timeframe: "M1", recovery: "NONE", marketMode: "REGULAR", notifications: true };
}

function normalizeUserPrefs(input = {}, base = defaultUserPrefs()) {
  const out = { ...base };
  const tf = String(input.timeframe || "").toUpperCase();
  const rec = String(input.recovery || "").toUpperCase();
  const mode = String(input.marketMode || "").toUpperCase();
  const paMarket = String(input.priceActionMarket || "").toUpperCase();
  if (["M1","M5"].includes(tf)) out.timeframe = tf;
  if (["NONE","G1"].includes(rec)) out.recovery = rec;
  else if (rec === "G2") out.recovery = "G1";
  if (["REGULAR","OTC"].includes(mode)) out.marketMode = mode;
  else if (mode === "BOTH") out.marketMode = "REGULAR";
  // Qualquer preferência legada inválida (incluindo H1 Reteste) volta para Mercado.
  if (!["REGULAR","OTC"].includes(String(out.marketMode||"").toUpperCase())) out.marketMode = "REGULAR";
  if (["REGULAR","OTC"].includes(paMarket)) out.priceActionMarket = paMarket;
  if (!["REGULAR","OTC"].includes(String(out.priceActionMarket||"").toUpperCase())) out.priceActionMarket = "REGULAR";
  if (typeof input.notifications === "boolean") out.notifications = input.notifications;
  return out;
}

let firebaseCertCache = { expiresAt: 0, certs: {} };

function httpsGetJson(urlString) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const req = https.get({ hostname: url.hostname, path: url.pathname + url.search }, res => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`HTTP ${res.statusCode}`));
        try { resolve({ json: JSON.parse(data), headers: res.headers }); }
        catch (e) { reject(e); }
      });
    });
    req.setTimeout(8000, () => req.destroy(new Error("firebase_cert_timeout")));
    req.on("error", reject);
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
const ADMIN_PANEL_EMAILS=new Set(["guilhermeferreira2819@gmail.com","eguedesdelatorre@gmail.com"]);
const ENV_ADMIN_EMAILS=new Set([...ADMIN_PANEL_EMAILS,...String(process.env.NEXUS_ADMIN_EMAILS||"").split(",")].map(x=>x.trim().toLowerCase()).filter(Boolean));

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

  const email=String(user?.decoded?.email||"").trim().toLowerCase();
  if(user?.decoded?.admin===true||String(user?.decoded?.role||"").toLowerCase()==="admin"||ENV_ADMIN_UIDS.has(uid)||ENV_ADMIN_EMAILS.has(email)){
    return {allowed:true,type:"ADMIN",endsAt:0};
  }

  const trial=deviceTrials["uid:"+uid];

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
      const value={allowed:true,type:"SUBSCRIPTION",plan:String(subDoc?.plan||subDoc?.product||"PREMIUM"),startedAt:Number(subDoc?.startedAt||0),endsAt};
      commercialAccessCache.set(uid,{value,expiresAt:nowMs+COMMERCIAL_ACCESS_CACHE_MS,staleUntil:nowMs+COMMERCIAL_ACCESS_STALE_MS});
      return value;
    }

    if(Number(trial?.endsAt||0)>nowMs){
      const value={allowed:true,type:"TRIAL",startedAt:Number(trial.startedAt||0),endsAt:Number(trial.endsAt||0)};
      commercialAccessCache.set(uid,{value,expiresAt:Math.min(nowMs+COMMERCIAL_ACCESS_CACHE_MS,value.endsAt),staleUntil:value.endsAt});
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
    if(cached?.value?.allowed&&nowMs<Number(cached.staleUntil||0)&&(!cached.value.endsAt||cached.value.endsAt>nowMs)){
      return {...cached.value,degraded:true};
    }
    if(Number(trial?.endsAt||0)>nowMs){
      return {allowed:true,type:"TRIAL",startedAt:Number(trial.startedAt||0),endsAt:Number(trial.endsAt),degraded:true};
    }
    console.error("NEXUS ACCESS Firestore:",String(err?.message||err));
    return {
      allowed:false,type:trial?.trialConsumedAt||trial?.startedAt?"EXPIRED":"NONE",
      startedAt:Number(trial?.startedAt||0),endsAt:Number(trial?.endsAt||0),
      consumed:Boolean(trial?.trialConsumedAt||trial?.startedAt),degraded:true
    };
  }
}
async function adminDevicePolicy(user){
  const access=await commercialAccessStatus(user);
  // Administradores proprietários não têm limite de dispositivos.
  // A prova criptográfica e a vinculação UID/dispositivo continuam obrigatórias.
  return {
    exemptDeviceLimit:access?.allowed===true && access?.type==='ADMIN' && !access?.degraded
  };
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
  const email=String(user.decoded?.email||"").trim().toLowerCase();
  if(!ADMIN_PANEL_EMAILS.has(email)){
    securityLog("admin_access_denied",req,{uidHash:crypto.createHash("sha256").update(user.uid).digest("hex").slice(0,12),reason:"owner_only"});
    res.status(403).json({ok:false,error:"admin_owner_only"});
    return null;
  }
  // A conta proprietária é ADMIN por identidade verificada no Firebase.
  // Não depende de assinatura, teste ou entitlement comercial.
  req.nexusAccess={type:"ADMIN",allowed:true,permanent:true,owner:true};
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
  // M1 e M5 permanecem ativos em paralelo; recuperação operacional é somente G1.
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
  recovery: "G1",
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
let recoveryPublicationBlocked = false;

// v3.14: M1 e M5 são motores independentes e permanecem ativos ao mesmo tempo.
// As variáveis legadas abaixo continuam sendo usadas pelas funções do motor,
// mas são carregadas/salvas por contexto antes/depois de cada tick.
let activeEngineTf = null;
let activeEngineKey = null;
const engines = {
  M1: { operation: null, queuedDirect: null, lastScanBoundary: 0, latestScan: null, lastG1PreviewAt: 0, lastTimedEntryAt: 0, lastOperationHistoryRequestAt: 0, pairRecovery: {}, lastFinalizedAt: 0, lastSequenceEndAt: 0, repeatGuard: null, recoveryPublicationBlocked: false, qualityPaused:false, qualityWindow:[], qualityPatternWindow:[] },
  M5: { operation: null, queuedDirect: null, lastScanBoundary: 0, latestScan: null, lastG1PreviewAt: 0, lastTimedEntryAt: 0, lastOperationHistoryRequestAt: 0, pairRecovery: {}, lastFinalizedAt: 0, lastSequenceEndAt: 0, repeatGuard: null, recoveryPublicationBlocked: false, qualityPaused:false, qualityWindow:[], qualityPatternWindow:[] }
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
  e.recoveryPublicationBlocked = recoveryPublicationBlocked;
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
  recoveryPublicationBlocked = e.recoveryPublicationBlocked === true;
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
  return `${p.timeframe}:${p.marketMode}`;
}
function ensureProfileEngine(prefs) {
  const p = normalizeUserPrefs(prefs), key = profileKey(p);
  if (!engines[key]) engines[key] = {
    prefs:{timeframe:p.timeframe,marketMode:p.marketMode,recovery:"G1"},
    operation:null,queuedDirect:null,latestScan:null,pairRecovery:{},
    lastScanBoundary:0,lastTimedEntryAt:0,lastG1PreviewAt:0,
    lastOperationHistoryRequestAt:0,lastFinalizedAt:0,lastSequenceEndAt:0,
    lastTickAt:0,lastScanAt:0,watchdogRecoveries:0,repeatGuard:null,recoveryPublicationBlocked:false,
    internalWinStreak:0,invertNextDirectionCount:0,schedulerEntryAt:0,schedulerNextEntryAt:0,schedulerLastEntryAt:0,schedulerQualityWaitSince:0,rotationFingerprint:null,rotationIndex:0,
    qualityPaused:false,qualityPausedSince:0,qualityPausedMs:0,qualityWindow:[],qualityPatternWindow:[]
  };
  // A execução autônoma está limitada a G1 em todos os perfis.
  engines[key].prefs = {...(engines[key].prefs||{}),timeframe:p.timeframe,marketMode:p.marketMode,recovery:"G1"};
  const pendingInternalRecovery = engines[key].operation?.internalRecovery === true || engines[key].queuedDirect?.internalRecovery === true;
  const postLossPending = engines[key].postLossValidationPending === true || pendingInternalRecovery;
  engines[key].qualityPaused = false;
  engines[key].qualityPausedSince = 0;
  engines[key].qualityPausedMs = 0;
  engines[key].postLossValidationPending = postLossPending;
  engines[key].recoveryPublicationBlocked = postLossPending;
  if (engines[key].operation) engines[key].operation.recoveryMode = "G1";
  if (engines[key].queuedDirect) engines[key].queuedDirect.recoveryMode = "G1";
  return engines[key];
}
function currentEnginePrefs() {
  return engines[activeEngineKey]?.prefs || {
    timeframe:strategyTimeframe(),marketMode:"REGULAR",recovery:operation?.recoveryMode || "NONE"
  };
}
const PERMANENT_ENGINE_MODES = ["REGULAR","OTC"];
// Reset de estratégias: os perfis Mercado/OTC continuam disponíveis, mas nenhum
// scanner legado pode publicar sinais até receber as novas regras.
const NEXUS_STRATEGIES_ENABLED = false;
const PERMANENT_ENGINE_TIMEFRAMES = ["M1","M5"];

function ensurePermanentEngineProfiles() {
  const keys = new Set();
  for (const marketMode of PERMANENT_ENGINE_MODES) {
    const timeframes = marketMode === "PRICE_ACTION" ? ["M1"] : PERMANENT_ENGINE_TIMEFRAMES;
    for (const timeframe of timeframes) {
      const prefs = { timeframe, marketMode, recovery:"NONE" };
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
  // Executar somente perfis canônicos. Chaves legadas/sufixadas por Gale
  // eram migradas para timeframe+mercado, mas continuavam sendo reativadas
  // aqui e podiam rodar um segundo M5 em paralelo ao M5:REGULAR.
  return [...requestedEngineKeys()].filter(key => Boolean(engines[key]));
}
function engineAcceptsNewSignals() {
  return requestedEngineKeys().has(activeEngineKey);
}
function operationId(entryAt) {
  return `OP-${activeEngineKey || strategyTimeframe()}-${entryAt}`;
}
function forEachEngineContext(callback) {
  // Eventos assíncronos da IQ (vela/histórico) não pertencem a um timeframe.
  // Eles alimentam os dois motores de forma independente e sincronizam cada
  // contexto antes de passar ao próximo.
  for (const tf of runnableEngineKeys()) {
    try {
      enterEngine(tf);
      callback(strategyTimeframe());
    } catch (e) {
      console.error(`NEXUS ${tf} event context:`, e.message);
    } finally {
      syncActiveEngine();
    }
  }
  leaveEngine();
}

let ws = null;
let ssid = "";
let connected = false;
let iqConnecting = false;
let iqHandshakeTimer = null;
const IQ_LOGIN_TIMEOUT_MS = 15000;
const IQ_HANDSHAKE_TIMEOUT_MS = 15000;
function clearIqHandshakeTimer(){
  if(iqHandshakeTimer){clearTimeout(iqHandshakeTimer);iqHandshakeTimer=null;}
}
let reconnectTimer = null;
let metaTimer = null;
let reconnectAttempt = 0;
let scanWatchdog = null;
let settlementTimer = null;
let lastLiveCandleAt = 0;
// Saúde do feed separada por timeframe e mercado. Um fluxo REGULAR ativo
// não pode mascarar a interrupção dos candles OTC (nem M1 mascarar M5).
const liveFeedHealth = {
  M1: { OTC: { at: 0, count: 0 }, REGULAR: { at: 0, count: 0 } },
  M5: { OTC: { at: 0, count: 0 }, REGULAR: { at: 0, count: 0 } }
};
// Recuperação isolada por feed: uma assinatura OTC perdida não deve deixar
// M1/M5 parados até que uma reconexão global aconteça.
const feedRecovery = {
  M1: { OTC: { lastAt: 0, attempts: 0 }, REGULAR: { lastAt: 0, attempts: 0 } },
  M5: { OTC: { lastAt: 0, attempts: 0 }, REGULAR: { lastAt: 0, attempts: 0 } }
};
let lastFeedHealthLogAt = 0;
const FEED_STALE_M1_MS = 120000;
const FEED_STALE_M5_MS = 7 * M1;
let lastForcedReconnectAt = 0;
let lastOperationHistoryRequestAt = 0;
// Evita empilhar get-candles idênticos enquanto a IQ ainda processa a resposta.
const operationHistoryRequests = new Map();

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
  if (currentEnginePrefs().marketMode === "PRICE_ACTION") return "NONE";
  return "G1";
}

function recoveryAllows(stageNumber) {
  // Nexus supports only Sem Gale and one recovery stage (G1).
  return stageNumber === 1 && recoveryMode() === "G1";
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
    const originalState = fs.readFileSync(STATE_FILE, "utf8");
    const raw = JSON.parse(originalState);
    const backupFile = STATE_FILE + ".before-commercial-engine-repair";
    if (!fs.existsSync(backupFile)) fs.writeFileSync(backupFile, originalState);
    if (raw && typeof raw === "object") {
      if (raw.config && typeof raw.config === "object") {
        // Não restauramos preferências de mercado/recovery de versões antigas:
        // em multiusuário elas pertencem ao UID, não ao motor global.
        config = {
          otc: true,
          marketMode: "REGULAR",
          timeframe: "M1",
          recovery: "G1",
          mg1: true
        };
      }
      if (Array.isArray(raw.history)) history = raw.history.slice(0, HISTORY_RETENTION).map(sanitizeLegacyDraw).filter(row => !isHistoryDeletionTombstoned(row));
      if (raw.engines && typeof raw.engines === "object") {
        // Migra perfis antigos separados por recovery para um único motor por
        // timeframe + mercado. Se houver mais de um ativo legado, preserva o
        // mais recente e impede que trocar Sem Gale/G1/G2 crie outro motor.
        const migratedProfiles = new Map();
        for (const [key,src] of Object.entries(raw.engines)) {
          const m = String(key).match(/^(M1|M5):(REGULAR|OTC)(?::(NONE|G1|G2))?$/);
          if (!m || !src || typeof src !== "object") continue;
          const p = normalizeUserPrefs(src.prefs || {timeframe:m[1],marketMode:m[2],recovery:"G1"});
          const destKey = `${p.timeframe}:${p.marketMode}`;
          const prev = migratedProfiles.get(destKey);
          const srcEntry = Number(src.operation?.direct?.entryAt || src.operation?.createdAt || 0);
          const prevEntry = Number(prev?.operation?.direct?.entryAt || prev?.operation?.createdAt || 0);
          if (!prev || srcEntry >= prevEntry) migratedProfiles.set(destKey, src);
        }
        for (const [destKey,src] of migratedProfiles) {
          const [tf,mode] = destKey.split(":");
          const base = ensureProfileEngine({timeframe:tf,marketMode:mode,recovery:"G1"});
          engines[destKey] = {...base,...src,prefs:{timeframe:tf,marketMode:mode,recovery:"G1"}};
          if (engines[destKey].operation) {
            engines[destKey].operation.recoveryMode = "G1";
            engines[destKey].operation.profileKey = destKey;
          }
          if (engines[destKey].queuedDirect) {
            engines[destKey].queuedDirect.recoveryMode = "G1";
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
          // Preserve each running sequence when upgrading the shared engines.
          // Move it into its market profile, then clear the legacy alias so
          // the same operation cannot resolve twice or block another market.
          if (src && typeof src === "object") {
            for (const field of ["operation", "queuedDirect"]) {
              const op = src[field];
              if (!op || String(op.status || "").toUpperCase() === "FINALIZED") continue;
              const isOtc = Boolean(op.isOtc || op.direct?.isOtc) ||
                String(op.market || op.direct?.market || "").toUpperCase() === "OTC" ||
                String(op.asset || op.direct?.asset || "").toUpperCase().endsWith("-OTC");
              const mode = isOtc ? "OTC" : "REGULAR";
              const destKey = `${tf}:${mode}`;
              const dest = ensureProfileEngine({timeframe:tf, marketMode:mode});
              const entry = Number(op.direct?.entryAt || op.createdAt || 0);
              const existingEntry = Number(dest[field]?.direct?.entryAt || dest[field]?.createdAt || 0);
              if (!dest[field] || entry > existingEntry) {
                dest[field] = {...op, profileKey:destKey};
                dest.lastTimedEntryAt = Math.max(Number(dest.lastTimedEntryAt || 0), entry);
                dest.lastScanBoundary = Number(src.lastScanBoundary || 0);
                dest.lastSequenceEndAt = Number(src.lastSequenceEndAt || 0);
                dest.pairRecovery = Object.fromEntries(Object.entries(src.pairRecovery || {})
                  .filter(([asset]) => String(asset).endsWith("-OTC") === isOtc));
              }
            }
            engines[tf].operation = null;
            engines[tf].queuedDirect = null;

            // Migração segura do bloqueio pós-LOSS dos motores legados M1/M5.
            // Nas versões antigas, esse booleano era compartilhado por Mercado
            // e OTC. Associe-o somente ao mercado da recuperação ativa ou, sem
            // operação ativa, ao mercado do último LOSS público daquele timeframe.
            if (src.recoveryPublicationBlocked === true) {
              const internalOp = [src.operation,src.queuedDirect].find(op =>
                op && (op.internalRecovery === true || op.internalValidation === true)
              );
              let recoveryMarket = null;
              if (internalOp) {
                const asset = String(internalOp.asset || internalOp.direct?.asset || "").toUpperCase();
                const market = String(internalOp.market || internalOp.marketMode || internalOp.direct?.market || "").toUpperCase();
                recoveryMarket = internalOp.isOtc === true || market === "OTC" || asset.endsWith("-OTC")
                  ? "OTC" : "REGULAR";
              } else {
                const latestPublicLoss = history
                  .filter(row => {
                    const rowTf = String(row?.timeframe || row?.direct?.timeframe || row?.profileKey || "").toUpperCase();
                    return (rowTf === tf || rowTf.startsWith(tf + ":")) &&
                      String(row?.result || row?.finalResult || "").toUpperCase() === "LOSS";
                  })
                  .sort((a,b) => Number(b?.entryAt || b?.direct?.entryAt || b?.createdAt || 0) -
                    Number(a?.entryAt || a?.direct?.entryAt || a?.createdAt || 0))[0];
                if (latestPublicLoss) {
                  const asset = String(latestPublicLoss.asset || latestPublicLoss.direct?.asset || "").toUpperCase();
                  const market = String(latestPublicLoss.market || latestPublicLoss.marketMode || "").toUpperCase();
                  recoveryMarket = latestPublicLoss.isOtc === true || market === "OTC" || asset.endsWith("-OTC")
                    ? "OTC" : "REGULAR";
                }
              }
              if (recoveryMarket) {
                const target = ensureProfileEngine({timeframe:tf,marketMode:recoveryMarket,recovery:"G1"});
                target.recoveryPublicationBlocked = true;
              }
            }
            // Os aliases legados não podem continuar servindo como estado ativo.
            engines[tf].recoveryPublicationBlocked = false;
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
    history: history.slice(0, HISTORY_RETENTION),
    engines,
    historyResetOperationId,
    savedAt: now()
  };
  const tmp = STATE_FILE + ".tmp";
  try {
    // Compact JSON preserves every field while reducing disk and temporary space.
    fs.writeFileSync(tmp, JSON.stringify(payload));
    fs.renameSync(tmp, STATE_FILE);
    return true;
  } catch (e) {
    // Keep the last complete state intact if the volume cannot accept a write.    console.error("NEXUS_STATE_SAVE_FAILED", e.code || e.message);
    return false;
  }
}

let M5_REGULAR_ENGINE_RESET_AT = 0;
let M5_REGULAR_ENGINE_RESET_DATE = "";
loadState();
// A RESULT_TIMEOUT stays visible as unresolved history, but must never be
// rehydrated into an active engine slot after a restart. Otherwise the stale
// November M5 OTC operation is restored forever and can hold the profile lock.
function releaseTimedOutOperationsFromState() {
  const released = [];
  for (const [profileKey, state] of Object.entries(engines)) {
    for (const field of ["operation","queuedDirect"]) {
      const op = state?.[field];
      if (op && String(op.status || "").toUpperCase() === "RESULT_TIMEOUT") {
        released.push({profileKey,field,id:String(op.id || ""),asset:String(op.asset || op.direct?.asset || "")});
        state[field] = null;
      }
    }
  }
  if (operation && String(operation.status || "").toUpperCase() === "RESULT_TIMEOUT") {
    released.push({profileKey:String(operation.profileKey || activeEngineKey || "legacy"),field:"activeOperation",
      id:String(operation.id || ""),asset:String(operation.asset || operation.direct?.asset || "")});
    operation = null;
  }
  if (queuedDirect && String(queuedDirect.status || "").toUpperCase() === "RESULT_TIMEOUT") {
    released.push({profileKey:String(queuedDirect.profileKey || activeEngineKey || "legacy"),field:"activeQueuedDirect",
      id:String(queuedDirect.id || ""),asset:String(queuedDirect.asset || queuedDirect.direct?.asset || "")});
    queuedDirect = null;
  }
  if (!released.length) return;
  const persisted = saveState();
  console.warn("NEXUS_TIMED_OUT_ENGINE_OPERATIONS_RELEASED",JSON.stringify({
    released,historyPreserved:true,persisted
  }));
}
releaseTimedOutOperationsFromState();
// Reapply durable deletions to restored engine snapshots as well as history.
// This prevents an old state backup from resurrecting a deleted radar operation.
function stripTombstonedOperationsFromState() {
  let changed = false;
  const isDeleted = op => {
    if (!op || typeof op !== "object") return false;
    return [op.id,op.direct?.id,op.g1?.id,op.g2?.id].some(id => id != null && historyDeletionTombstones.has(String(id)));
  };  for (const state of Object.values(engines)) {
    if (isDeleted(state?.operation)) { state.operation = null; changed = true; }
    if (isDeleted(state?.queuedDirect)) { state.queuedDirect = null; changed = true; }
  }
  if (isDeleted(operation)) { operation = null; changed = true; }
  if (isDeleted(queuedDirect)) { queuedDirect = null; changed = true; }
  history = history.filter(row => !isHistoryDeletionTombstoned(row));
  if (changed) {
    saveState();
    console.log("NEXUS_HISTORY_TOMBSTONES_REAPPLIED",JSON.stringify({tombstones:historyDeletionTombstones.size}));
  }
}
stripTombstonedOperationsFromState();
// Exclusão física pontual do histórico persistido: USDMYR-OTC M5 PUT 03:30
// em 23/11/2026 (horário de São Paulo). Não remove resultados finalizados.
const USDMYR_M5_OTC_PURGE_MARKER = path.join(DATA_DIR,"nexus-usdmyr-otc-m5-put-2026-11-23-0330-v2.done");
function isTargetUsdmrRecord(row) {
  if (!row || typeof row !== "object") return false;
  const assetRaw = String(row.asset || row.direct?.asset || row.g1?.asset || row.g2?.asset || row.symbol || row.pair || "").toUpperCase();
  const asset = assetRaw.replace(/[^A-Z0-9]/g,"").replace(/OTC$/,"");
  const marketRaw = String(row.market || row.marketMode || row.direct?.market || row.direct?.marketMode || row.profileKey || row.profile || row.engine || row.engineKey || "").toUpperCase();
  const isOtc = row.isOtc === true || marketRaw.includes("OTC") || assetRaw.includes("OTC");
  const tfRaw = String(row.timeframe || row.direct?.timeframe || row.interval || row.profileKey || row.profile || row.engine || row.engineKey || "").toUpperCase();
  const isM5 = tfRaw === "M5" || tfRaw.startsWith("M5:") || /(^|[^A-Z0-9])M5([^A-Z0-9]|$)/.test(tfRaw);
  const direction = String(row.direction || row.direct?.direction || row.g1?.direction || row.g2?.direction || "").toUpperCase();
  const rawTime = row.entryAt || row.direct?.entryAt || row.createdAt || row.finalizedAt || row.timestamp || row.time || row.entryTime || row.created_at || row.finalized_at || row.direct?.timestamp || row.direct?.time || 0;
  let epoch = normalizeEpochMs(rawTime);
  if (!epoch && typeof rawTime === "string" && !/^\d+(\.\d+)?$/.test(rawTime)) epoch = Date.parse(rawTime);
  return asset === "USDMYR" && isOtc && isM5 && direction === "PUT" && Number.isFinite(epoch) &&
    saoPauloDateKey(epoch) === "2026-11-23" &&
    Math.floor(epoch / 60000) === Math.floor(Date.parse("2026-11-23T03:30:00-03:00") / 60000);
}
try {
  if (!fs.existsSync(USDMYR_M5_OTC_PURGE_MARKER)) {
    const date = "2026-11-23";
    const before = readDailyHistory(date);
    const matchedDaily = before.filter(isTargetUsdmrRecord);
    const after = before.filter(row => !isTargetUsdmrRecord(row));
    if (matchedDaily.length) writeDailyHistory(date, after);
    const memoryBefore = history.length;
    history = history.filter(row => !isTargetUsdmrRecord(row));
    const report = {date,asset:"USDMYR-OTC",timeframe:"M5",direction:"PUT",entryTime:"03:30",timezone:"America/Sao_Paulo",removedFromDaily:matchedDaily.length,removedFromMemory:memoryBefore-history.length,remainingInDaily:after.filter(isTargetUsdmrRecord).length,at:now()};
    fs.writeFileSync(USDMYR_M5_OTC_PURGE_MARKER,JSON.stringify(report,null,2));
    saveState();
    console.log("NEXUS_USDMYR_M5_OTC_PHYSICAL_PURGE_V2",JSON.stringify(report));
  }
} catch (e) {
  console.error("NEXUS_USDMYR_M5_OTC_PHYSICAL_PURGE_V2_FAILED",e.message);
}

const AUTONOMOUS_HISTORY_RESET_MARKER = path.join(DATA_DIR,"nexus-history-reset-2026-11-21-visibility-v2.done");
try {
  if (!fs.existsSync(AUTONOMOUS_HISTORY_RESET_MARKER)) {
    const reset = clearHistoryByTimeframe("2026-11-21","ALL");
    fs.writeFileSync(AUTONOMOUS_HISTORY_RESET_MARKER,JSON.stringify({date:"2026-11-21",removed:reset.removed,at:Date.now(),visibilityGuard:true}));
    console.log("NEXUS_HISTORY_RESET_V2",JSON.stringify(reset));
  }
} catch (e) {
  console.error("NEXUS_HISTORY_RESET_V2_FAILED",e.message);
}

// Correção pontual solicitada: remover três LOSS indevidos do M1 OTC em 21/11/2026.
const M1_OTC_MANUAL_CORRECTION_MARKER = path.join(DATA_DIR,"nexus-m1-otc-correction-2026-11-21-1904-1912.done");
try {
  if (!fs.existsSync(M1_OTC_MANUAL_CORRECTION_MARKER)) {
    const slots = [
      Date.UTC(2026,10,21,22,4,0), // 19:04 em São Paulo (UTC-3)
      Date.UTC(2026,10,21,22,8,0), // 19:08
      Date.UTC(2026,10,21,22,12,0) // 19:12
    ];
    const corrections = slots.map(entryAt => removeHistorySlot("2026-11-21","M1","OTC",entryAt));
    fs.writeFileSync(M1_OTC_MANUAL_CORRECTION_MARKER,JSON.stringify({date:"2026-11-21",corrections,at:Date.now()}));
    console.log("NEXUS_M1_OTC_MANUAL_CORRECTION",JSON.stringify(corrections));
  }
} catch (e) {
  console.error("NEXUS_M1_OTC_MANUAL_CORRECTION_FAILED",e.message);
}

// Invariantes do motor multiusuário: nunca permitir que estado legado deixe
// OTC ou REGULAR desligados para todos os clientes.
config.otc = true;
config.marketMode = "REGULAR";
config.recovery = "G1";
config.mg1 = true;
config.timeframe = "M1";
ensurePermanentEngineProfiles();

// Exclusão física pontual solicitada: M5 Mercado de 23/11/2026, 00:00–03:40
// (horário de São Paulo). Preserva M5 OTC, M1, H1/Price Action e M5 Mercado
// fora dessa janela. A marca persistente torna a migração idempotente.
const M5_REGULAR_WINDOW_PURGE_MARKER = path.join(DATA_DIR,"nexus-m5-regular-history-purge-2026-11-23-0000-0340-v5.done");
function m5RegularPurgeEpoch(row) {
  const candidates = [
    row?.entryAt, row?.direct?.entryAt, row?.createdAt, row?.finalizedAt,
    row?.timestamp, row?.time, row?.entryTime, row?.created_at, row?.finalized_at,
    row?.direct?.timestamp, row?.direct?.time
  ];
  for (const value of candidates) {
    if (value === null || value === undefined || value === "") continue;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return normalizeEpochMs(numeric);
    const parsed = Date.parse(String(value));
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}
function isM5RegularRowInPurgeWindow(row) {
  if (!row || typeof row !== "object") return false;
  const profile = String(row.profileKey || row.profile || "").toUpperCase();
  const engine = String(row.engine || row.engineKey || "").toUpperCase();
  const mode = String(row.market || row.marketMode || row.direct?.market || row.direct?.marketMode || "").toUpperCase();
  const asset = String(row.asset || row.symbol || row.pair || row.direct?.asset || row.g1?.asset || row.g2?.asset || "").toUpperCase();
  const isOtc = row.isOtc === true || mode.includes("OTC") || asset.endsWith("-OTC") ||
    profile.endsWith(":OTC") || engine.includes(":OTC");
  const isPriceAction = mode.includes("PRICE_ACTION") || profile.includes("PRICE_ACTION") ||
    engine.includes("PRICE_ACTION") || String(row.executionMode || row.direct?.executionMode || "").toUpperCase().includes("RETEST");
  if (isOtc || isPriceAction) return false;
  const tf = String(row.timeframe || row.direct?.timeframe || row.g1?.timeframe || row.g2?.timeframe ||
    (profile.startsWith("M5") || engine.startsWith("M5") ? "M5" : "")).toUpperCase();
  if (tf !== "M5") return false;
  const at = m5RegularPurgeEpoch(row);
  const startAt = Date.parse("2026-11-23T00:00:00-03:00");
  const endAt = Date.parse("2026-11-23T03:40:00-03:00");
  return Boolean(at && saoPauloDateKey(at) === "2026-11-23" && at >= startAt && at <= endAt);
}
try {
  if (!fs.existsSync(M5_REGULAR_WINDOW_PURGE_MARKER)) {
    const dateKey = "2026-11-23";
    let removedDaily = 0;
    let scannedFiles = 0;
    const changedFiles = [];
    if (fs.existsSync(HISTORY_DIR)) {
      for (const name of fs.readdirSync(HISTORY_DIR)) {
        if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(name)) continue;
        const fileDate = name.slice(0,10);
        const file = path.join(HISTORY_DIR,name);
        let before = [];
        try {
          const raw = JSON.parse(fs.readFileSync(file,"utf8"));
          if (Array.isArray(raw)) before = raw.map(sanitizeLegacyDraw);
        } catch (_) { continue; }
        scannedFiles++;
        const after = before.filter(row => !isM5RegularRowInPurgeWindow(row));
        const removed = before.length - after.length;
        if (!removed) continue;
        removedDaily += removed;
        changedFiles.push({fileDate,removed});
        if (after.length) writeDailyHistory(fileDate,after);
        else fs.unlinkSync(file);
      }
    }
    const memoryBefore = history.length;
    history = history.filter(row => !isM5RegularRowInPurgeWindow(row));
    const removedMemory = memoryBefore - history.length;

    // A limpeza anterior só verificava os aliases legados engines.M1/M5.
    // Desde a migração multi-mercado, as operações ativas reais ficam em
    // engines["M5:REGULAR"] e engines["M5:OTC"]; por isso podiam sobreviver
    // ao deploy e ser restauradas novamente no próximo loadState().
    let removedOperations = 0;
    let removedQueuedDirect = 0;
    const removedEngineSlots = [];
    for (const [engineKey,state] of Object.entries(engines)) {
      if (!state || typeof state !== "object") continue;
      for (const field of ["operation","queuedDirect"]) {
        const op = state[field];
        if (!op) continue;
        const matchesRegularWindow = isM5RegularRowInPurgeWindow({
          ...op,
          timeframe: op.timeframe || op.direct?.timeframe || (String(engineKey).startsWith("M5") ? "M5" : ""),
          profileKey: op.profileKey || engineKey,
          market: op.market || op.direct?.market || (String(engineKey).endsWith(":OTC") ? "OTC" : "REGULAR")
        });
        const matchesExplicitPending = isExplicitM5PendingRemoval20261123({
          ...op,
          timeframe: op.timeframe || op.direct?.timeframe || (String(engineKey).startsWith("M5") ? "M5" : ""),
          profileKey: op.profileKey || engineKey,
          market: op.market || op.direct?.market || (String(engineKey).endsWith(":OTC") ? "OTC" : "REGULAR")
        });
        if (!matchesRegularWindow && !matchesExplicitPending) continue;
        state[field] = null;
        if (field === "operation") removedOperations++;
        else removedQueuedDirect++;
        removedEngineSlots.push({engineKey,field,id:String(op.id || "")});
      }
    }
    const report = {
      date:dateKey,from:"00:00",through:"03:40",timezone:"America/Sao_Paulo",
      removedDaily,removedMemory,removedOperations,removedQueuedDirect,removedEngineSlots,
      scannedFiles,changedFiles,at:now(),
      preserved:["M5:OTC except explicitly listed pending slots","M1","M5:REGULAR after 03:40","H1/PRICE_ACTION"]
    };
    fs.writeFileSync(M5_REGULAR_WINDOW_PURGE_MARKER,JSON.stringify(report,null,2));
    saveState();
    console.log("NEXUS_M5_REGULAR_WINDOW_PURGE",JSON.stringify(report));
  }
} catch (e) {
  console.error("NEXUS_M5_REGULAR_WINDOW_PURGE_FAILED", e.message);
}

// Diagnóstico de origem: registrar o que realmente está persistido nos
// arquivos diários, na memória e nos perfis M5 após loadState/migrações.
try {
  const diagnosticRows = [
    ...readDailyHistory("2026-11-23").map(row => ({...row,__store:"daily"})),
    ...history.filter(row => historyRowDateKey(row)==="2026-11-23").map(row => ({...row,__store:"memory"}))
  ];
  const m5Pending = diagnosticRows.filter(row => {
    const tf = String(row.timeframe || row.direct?.timeframe || row.profileKey || row.profile || row.engine || row.engineKey || "").toUpperCase();
    const result = String(row.result || row.finalResult || row.canonicalResult || "PENDING").toUpperCase();
    return (tf==="M5" || tf.startsWith("M5:") || tf.includes("M5")) &&
      ["PENDING","IN_PROGRESS","IN PROGRESS","EM_ANDAMENTO","EM ANDAMENTO",""].includes(result);
  }).map(row => ({
    store:row.__store,id:String(row.id||""),asset:String(row.asset||row.direct?.asset||""),
    direction:String(row.direction||row.direct?.direction||""),timeframe:String(row.timeframe||row.direct?.timeframe||""),
    profileKey:String(row.profileKey||row.profile||""),market:String(row.market||row.marketMode||row.direct?.market||""),
    entryAt:row.entryAt||row.direct?.entryAt||row.createdAt||row.timestamp||row.time||null,
    result:String(row.result||row.finalResult||"PENDING"),status:String(row.status||row.phase||"")
  })).slice(0,100);
  const activeM5Engines = Object.entries(engines).filter(([key])=>String(key).startsWith("M5")).map(([key,state])=>({
    key,operation:state?.operation?{id:String(state.operation.id||""),asset:String(state.operation.asset||state.operation.direct?.asset||""),
      entryAt:state.operation.entryAt||state.operation.direct?.entryAt||state.operation.createdAt||null,
      status:String(state.operation.status||state.operation.result||"")} : null,
    queuedDirect:state?.queuedDirect?{id:String(state.queuedDirect.id||""),asset:String(state.queuedDirect.asset||state.queuedDirect.direct?.asset||""),
      entryAt:state.queuedDirect.entryAt||state.queuedDirect.direct?.entryAt||state.queuedDirect.createdAt||null,
      status:String(state.queuedDirect.status||state.queuedDirect.result||"")} : null
  }));
  const diagnosticDate=saoPauloDateKey();
  console.log("NEXUS_M5_STATE_DIAGNOSTIC",JSON.stringify({date:diagnosticDate,dailyRows:readDailyHistory(diagnosticDate).length,
    memoryRows:history.filter(row=>historyRowDateKey(row)===diagnosticDate).length,m5Pending,activeM5Engines,at:now()}));
} catch (e) {
  console.error("NEXUS_M5_STATE_DIAGNOSTIC_FAILED",e.message);
}

// RESET DEFINITIVO NEXUS: remove todo o histórico do dia em São Paulo e
// zera operações/filas dos motores uma única vez. Mantém apenas Mercado e OTC.
const NEXUS_MARKET_OTC_RESET_MARKER = path.join(DATA_DIR,"nexus-reset-mercado-otc-v1.done");
try {
  if (!fs.existsSync(NEXUS_MARKET_OTC_RESET_MARKER)) {
    const resetDate = saoPauloDateKey();
    const dailyFile = dailyHistoryFile(resetDate);
    const beforeDaily = readDailyHistory(resetDate);
    const removedDaily = beforeDaily.length;
    if (dailyFile && fs.existsSync(dailyFile)) fs.unlinkSync(dailyFile);
    const beforeMemory = history.length;
    history = history.filter(row => historyRowDateKey(row) !== resetDate);
    const removedMemory = beforeMemory - history.length;
    let resetEngines = 0;
    for (const [key,state] of Object.entries(engines || {})) {
      if (!state || typeof state !== "object") continue;
      state.operation = null;
      state.queuedDirect = null;
      state.latestScan = null;
      state.pairRecovery = {};
      state.lastScanBoundary = 0;
      state.lastTimedEntryAt = 0;
      state.lastG1PreviewAt = 0;
      state.lastOperationHistoryRequestAt = 0;
      state.lastFinalizedAt = 0;
      state.lastSequenceEndAt = 0;
      state.lastTickAt = 0;
      state.lastScanAt = 0;
      state.watchdogRecoveries = 0;
      state.repeatGuard = null;
      state.postLossValidationPending = false;
      state.recoveryPublicationBlocked = false;
      if (state.prefs) {
        state.prefs = {...state.prefs,marketMode:["REGULAR","OTC"].includes(String(state.prefs.marketMode||"").toUpperCase())?String(state.prefs.marketMode).toUpperCase():"REGULAR"};
      }
      resetEngines++;
    }
    for (const file of ["price-action-state.json","price-action-state.json.tmp"]) {
      const target = path.join(DATA_DIR,file);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    }
    fs.writeFileSync(NEXUS_MARKET_OTC_RESET_MARKER,JSON.stringify({
      date:resetDate,removedDaily,removedMemory,resetEngines,
      activeMarkets:["REGULAR","OTC"],h1Retest:"disabled",at:now()
    },null,2),{mode:0o600});
    saveState();
    console.log("NEXUS_MARKET_OTC_FULL_RESET",JSON.stringify({
      date:resetDate,removedDaily,removedMemory,resetEngines,
      activeMarkets:["REGULAR","OTC"],h1Retest:"disabled"
    }));
  }
} catch (e) {
  console.error("NEXUS_MARKET_OTC_FULL_RESET_FAILED",e.message);
}

// Remover também perfis PRICE_ACTION antigos que possam ter vindo de backups.
let removedH1Profiles = 0;
for (const key of Object.keys(engines || {})) {
  if (String(key).toUpperCase().includes("PRICE_ACTION")) {
    delete engines[key];
    removedH1Profiles++;
  }
}
if (removedH1Profiles) {
  saveState();
  console.log("NEXUS_H1_RETEST_PROFILES_REMOVED",JSON.stringify({removed:removedH1Profiles}));
}

// Migração automática: tudo que ainda existe no histórico legado passa a ficar
// arquivado por dia. Depois disso cada nova operação atualiza seu arquivo diário.
try { archiveHistoryRecordsBatch(history); } catch (e) { console.error("NEXUS history migration:", e.message); }
try {
  const cleanup = cleanupConsecutiveLossesAcrossEngines();
  if (cleanup.removed) {
    saveState();
    console.log("NEXUS_CONSECUTIVE_LOSSES_CLEANUP", JSON.stringify({removed:cleanup.removed,changedDays:cleanup.changedDays}));
  }
} catch (e) { console.error("NEXUS_CONSECUTIVE_LOSSES_CLEANUP_FAILED", e.message); }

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
  const pending = [operation,...Object.values(engines).flatMap(e=>[e.operation,e.queuedDirect])];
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

// A abertura do candle seguinte confirma temporalmente o fechamento do anterior.
// Preservamos o CLOSE recebido da IQ; não substituímos pelo OPEN do candle novo.
function confirmPreviousLiveCandle(asset, currentCandle, duration = M1) {
  const interval = Number(duration) === M5 ? M5 : M1;
  const store = interval === M5 ? candlesM5 : candles;
  const currentFrom = Number(currentCandle?.from || 0);
  if (!asset || !currentFrom || !store[asset]) return null;
  const previousFrom = currentFrom - interval;
  const previous = store[asset].find(c =>
    Number(c.from) === previousFrom && Number(c.to) === currentFrom
  );
  if (!previous) return null;
  if (previous.confirmed !== true) {
    previous.confirmed = true;
    previous.confirmedAt = now();
    previous.source = "IQ_LIVE_FEED_NEXT_CANDLE";
  }
  return previous;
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

// Fronteira isolada de estratégia. Nenhuma regra técnica antiga permanece no servidor.
const engineStrategy = require("./engine-strategy");

function scoreAsset(asset, boundary, options = {}) {
  return engineStrategy.analyzeCandidate({ asset, boundary, options });
}

function updateG1Preview() {
  // A pré-análise antiga foi removida. O G1 usa somente a direção do DIRECT.
  if (operation) operation.g1Preview = null;
  return null;
}

function selectImmediateG1Candidate() {
  if (!operation?.asset) return null;
  const direct = operation.direct || {};
  const direction = String(direct.direction || operation.direction || "").toUpperCase();
  if (!["CALL", "PUT"].includes(direction)) return null;
  return {
    candidate: {
      ...direct,
      asset: operation.asset,
      direction,
      isOtc: Boolean(operation.isOtc),
      payout: operation.payout ?? direct.payout ?? null,
      timeframe: direct.timeframe || strategyTimeframe()
    },
    source: "FIXED_DIRECT_DIRECTION",
    analyzedAt: now()
  };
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

function applyUserVerifiedHistoricalLossCorrections() {
  const dateKey="2026-12-14";
  const marker=path.join(DATA_DIR,"nexus-historical-loss-corrections-20261214-2108-2116.done");
  if(fs.existsSync(marker)) return {status:"already_applied"};
  const targets=[
    {time:"21:08",asset:"GBPAUD",direction:"CALL",timeframe:"M1",market:"OTC"},
    {time:"21:16",asset:"NZDUSD",direction:"CALL",timeframe:"M1",market:"OTC"}
  ];
  const rows=readDailyHistory(dateKey);
  const byId=new Map(rows.filter(row=>row?.id).map(row=>[String(row.id),row]));
  for(const row of history) if(row?.id&&historyRowDateKey(row)===dateKey) byId.set(String(row.id),row);
  const normalizeAsset=value=>String(value||"").toUpperCase().replace(/[^A-Z0-9]/g,"").replace(/OTC$/,"");
  const matchesByTarget=targets.map(target=>({
    target,
    matches:[...byId.values()].filter(row=>{
      if(!row?.id||historyRowDateKey(row)!==dateKey)return false;
      const at=historyRowEpoch(row);
      if(!at||new Date(at).toLocaleTimeString("en-GB",{timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit",hour12:false})!==target.time)return false;
      const asset=normalizeAsset(row.asset||row.direct?.asset||row.g1?.asset||row.symbol||row.pair);
      const direction=String(row.direction||row.direct?.direction||row.g1?.direction||"").toUpperCase();
      const timeframe=String(row.timeframe||row.direct?.timeframe||row.g1?.timeframe||"").toUpperCase();
      const market=String(row.market||row.marketMode||row.direct?.market||row.g1?.market||"").toUpperCase();
      const isOtc=market.includes("OTC")||String(row.asset||row.direct?.asset||"").toUpperCase().endsWith("-OTC");
      return asset===target.asset&&direction===target.direction&&timeframe===target.timeframe&&(target.market==="OTC"?isOtc:!isOtc);
    })
  }));
  if(matchesByTarget.some(item=>item.matches.length!==1)){
    console.error("NEXUS_USER_VERIFIED_LOSS_CORRECTION_NOT_UNIQUE",JSON.stringify(matchesByTarget.map(item=>({target:item.target,count:item.matches.length,rows:item.matches.map(row=>({id:row.id,result:row.result,asset:row.asset,entryAt:historyRowEpoch(row)}))}))));
    return {status:"not_unique",targets:matchesByTarget.map(item=>({target:item.target,count:item.matches.length}))};
  }
  const changed=[];
  for(const {target,matches} of matchesByTarget){
    const row=matches[0],before=String(row.result||row.finalResult||row.canonicalResult||"PENDING").toUpperCase();
    if(row.direct&&typeof row.direct==="object")row.direct.result="LOSS";
    if(row.g1&&typeof row.g1==="object")row.g1.result="LOSS";
    row.result="LOSS";row.canonicalResult="LOSS";row.finalResult="LOSS";
    if(Object.prototype.hasOwnProperty.call(row,"status"))row.status="LOSS";
    const liveIndex=history.findIndex(item=>String(item?.id||"")===String(row.id));
    if(liveIndex>=0)history[liveIndex]=row;
    byId.set(String(row.id),row);
    changed.push({id:String(row.id),time:target.time,asset:target.asset,direction:target.direction,timeframe:target.timeframe,market:target.market,before,after:"LOSS"});
  }
  writeDailyHistory(dateKey,[...byId.values()].sort((a,b)=>historyRowEpoch(b)-historyRowEpoch(a)));
  const stateSaved=saveState();
  if(!stateSaved)throw new Error("state_save_failed_after_history_correction");
  const verify=readDailyHistory(dateKey);
  const verified=changed.every(item=>{
    const row=verify.find(candidate=>String(candidate?.id)===item.id);
    return row&&String(row.result).toUpperCase()==="LOSS"&&String(row.canonicalResult).toUpperCase()==="LOSS"&&String(row.finalResult).toUpperCase()==="LOSS"&&(!row.direct||String(row.direct.result).toUpperCase()==="LOSS")&&(!row.g1||String(row.g1.result).toUpperCase()==="LOSS");
  });
  if(!verified)throw new Error("history_readback_verification_failed");
  fs.writeFileSync(marker,JSON.stringify({date:dateKey,at:now(),changed,verified:true}));
  console.log("NEXUS_USER_VERIFIED_HISTORICAL_LOSSES_CORRECTED",JSON.stringify({date:dateKey,changed,verified,stateSaved}));
  return {status:"corrected",changed,verified,stateSaved};
}
function auditHistoricalDirectWinsFromStoredIqPrices() {
  const dateKey = "2026-12-14";
  const fromAt = Date.parse("2026-12-14T20:52:00-03:00");
  const toAt = now();
  const archived = readDailyHistory(dateKey);
  const byId = new Map(archived.filter(row=>row?.id).map(row=>[String(row.id),row]));
  for (const row of history) if (row?.id && historyRowDateKey(row) === dateKey) byId.set(String(row.id),row);
  const changed = [];
  const diagnostics = {inWindow:0,winDirect:0,withPrices:0,missingPrices:0,calculatedWin:0,calculatedLoss:0,calculatedDraw:0,other:0,samples:[]};
  for (const row of byId.values()) {
    const stage = row?.direct;
    const entryAt = Number(stage?.entryAt || row?.createdAt || 0);
    const stored = String(row?.result || row?.finalResult || "").toUpperCase();
    if (entryAt < fromAt || entryAt > toAt) continue;
    diagnostics.inWindow++;
    if (!stage || !["WIN_DIRECT","WIN"].includes(stored)) { diagnostics.other++; continue; }
    diagnostics.winDirect++;
    let entry = finite(stage.entryPrice);
    let exit = finite(stage.exitPrice);
    const oldRule = String(stage.resultRule||"").includes("FROM_PREVIOUS_CLOSE");
    if (oldRule) {
      const store = String(stage.timeframe||row.timeframe).toUpperCase()==="M5" ? candlesM5 : candles;
      const native = (store[stage.asset||row.asset]||[]).find(c=>Number(c.from)===entryAt&&c.confirmed===true);
      if (!native) { diagnostics.missingNativeCandle=(diagnostics.missingNativeCandle||0)+1; diagnostics.other++; continue; }
      entry = finite(native.open);
      exit = finite(native.close);
    }
    if (entry === null || exit === null) diagnostics.missingPrices++;
    else diagnostics.withPrices++;
    const verified = tradeResult(stage.direction || row.direction,entry,exit);
    if (verified === "WIN") diagnostics.calculatedWin++;
    else if (verified === "LOSS") diagnostics.calculatedLoss++;
    else if (verified === "DRAW") diagnostics.calculatedDraw++;
    else diagnostics.other++;
    if (diagnostics.samples.length < 80) diagnostics.samples.push({
      id:String(row.id),entryAt,asset:row.asset,direction:stage?.direction||row.direction,
      timeframe:stage?.timeframe||row.timeframe,market:row.market||row.marketMode,
      parentResult:stored,stageResult:stage?.result??null,entryPrice:entry,exitPrice:exit,
      resultRule:stage?.resultRule||null,calculated:verified
    });
    if (oldRule && verified) {
      const before = stored;
      stage.entryPrice=entry;stage.referencePrice=entry;stage.exitPrice=exit;stage.finalPrice=exit;
      stage.priceDelta=exit-entry;stage.result=verified;
      stage.resultRule=String(stage.timeframe||row.timeframe).toUpperCase()+"_IQ_NATIVE_ENTRY_OPEN_VS_CONFIRMED_EXPIRY_CLOSE";
      stage.resultCandleFrom=entryAt;
      stage.resultCandleTo=Number(stage.expiryAt||entryAt+(String(stage.timeframe||row.timeframe).toUpperCase()==="M5"?M5:M1));
      row.result=verified==="WIN"?"WIN_DIRECT":verified==="LOSS"?"LOSS":"DRAW";
      if (Object.prototype.hasOwnProperty.call(row,"finalResult")) row.finalResult=row.result;
      row.direct=stage;
      changed.push({id:String(row.id),entryAt,asset:row.asset,direction:stage.direction||row.direction,
        timeframe:stage.timeframe||row.timeframe,market:row.market||row.marketMode,
        entryPrice:entry,exitPrice:exit,before,after:row.result});
    } else if (verified === "LOSS") {
      const before = stored;
      stage.result = "LOSS";row.result = "LOSS";
      if (Object.prototype.hasOwnProperty.call(row,"finalResult")) row.finalResult = "LOSS";
      row.direct = stage;
      changed.push({id:String(row.id),entryAt,asset:row.asset,direction:stage.direction||row.direction,
        timeframe:stage.timeframe||row.timeframe,market:row.market||row.marketMode,
        entryPrice:entry,exitPrice:exit,before,after:"LOSS"});
    }
    const liveIndex=history.findIndex(item=>String(item?.id||"")===String(row.id));
    if(liveIndex>=0) history[liveIndex]=row;
    byId.set(String(row.id),row);
  }
  if(changed.length) {
    writeDailyHistory(dateKey,[...byId.values()].sort((a,b)=>historyRowEpoch(b)-historyRowEpoch(a)));
    saveState();
  }
  console.log("NEXUS_HISTORICAL_DIRECT_RESULT_AUDIT",JSON.stringify({
    date:dateKey,fromAt,toAt,checked:byId.size,diagnostics,corrected:changed.length,items:changed
  }));
  return {checked:byId.size,corrected:changed.length,items:changed};
}
applyUserVerifiedHistoricalLossCorrections();
function requestHistoricalDirectAuditCandles() {
  const dateKey="2026-12-14",fromAt=Date.parse("2026-12-14T20:52:00-03:00");
  const rows=readDailyHistory(dateKey),sent=new Set();
  for(const row of rows){
    const stage=row?.direct,entryAt=Number(stage?.entryAt||row?.createdAt||0);
    if(entryAt<fromAt||entryAt>now()||!String(stage?.resultRule||"").includes("FROM_PREVIOUS_CLOSE"))continue;
    const asset=String(stage.asset||row.asset||"");
    const activeId=Number(ASSET_TO_ID.get(asset)??market[asset]?.activeId);
    const requestKey=asset+"|"+entryAt;
    if(!asset||!Number.isFinite(activeId)||sent.has(requestKey))continue;
    sent.add(requestKey);
    send({name:"sendMessage",msg:{name:"get-candles",version:"2.0",body:{
      active_id:activeId,size:60,to:Math.floor((entryAt+2*M1)/1000),count:5
    }},request_id:"hist-"+activeId+"-"+asset.replace("/","")+"-audit-"+entryAt});
  }
  console.log("NEXUS_HISTORICAL_DIRECT_CANDLE_REQUEST",JSON.stringify({requested:sent.size,requests:[...sent]}));
  return sent.size;
}

// Settlement requires two exact, closed candles received after their closing time.
// Merely seeing a later candle or reaching a timeout does not confirm a stale close.
function confirmedStagePrices(stage) {
  if (!stage) return null;
  const tf = String(stage.timeframe || strategyTimeframe()).toUpperCase();
  const candleInterval = tf === "M5" ? M5 : M1;
  const duration = Number(stage.settlementDurationMs) || candleInterval;
  const entryAt = finite(stage.entryAt), expiryAt = finite(stage.expiryAt);
  if (!entryAt || expiryAt !== entryAt + duration || now() < expiryAt) return null;

  // Fonte prioritária: candles de 1 segundo recebidos em tempo real da IQ.
  // OPEN do primeiro segundo da entrada + CLOSE do último segundo do vencimento.
  // O get-candles histórico fica apenas como fallback, pois pode chegar atrasado.
  const realtimeRows = candles1s[stage.asset] || [];
  const entryTick = realtimeRows.find(c => Number(c.from) === entryAt && Number(c.to) === entryAt + 1000 && c.confirmed === true);
  const exitTick = realtimeRows.find(c => Number(c.from) === expiryAt - 1000 && Number(c.to) === expiryAt && c.confirmed === true);
  if (exitTick) {
    // O candle nativo M1/M5 da IQ fornece o OPEN exato da entrada caso a
    // assinatura de 1s tenha começado depois dela; o CLOSE de saída continua
    // obrigatoriamente vindo do último segundo em tempo real.
    const nativeRows = (tf === "M5" ? candlesM5 : candles)[stage.asset] || [];
    const nativeEntry = nativeRows.find(c => Number(c.from) === entryAt && Number(c.to) === expiryAt);
    const entry = finite(entryTick?.open ?? nativeEntry?.open ?? stage.entryPrice);
    const exit = finite(exitTick.close);
    if (entry !== null && exit !== null && ["CALL","PUT"].includes(String(stage.direction).toUpperCase()))
      return {entry,exit,resultFrom:entryAt,source:entryTick ? "IQ_REALTIME_1S" : "IQ_REALTIME_1S_EXIT_WITH_IQ_ENTRY"};
  }

  // Fallback estrito: candle M1/M5 nativo confirmado da IQ Option.
  const rows = (tf === "M5" ? candlesM5 : candles)[stage.asset] || [];
  const resultFrom = entryAt;
  const result = rows.find(c => Number(c.from) === resultFrom && Number(c.to) === expiryAt && c.confirmed === true);
  if (!result) return null;
  const entry = finite(result.open), exit = finite(result.close);
  if (entry === null || exit === null || !["CALL","PUT"].includes(String(stage.direction).toUpperCase())) return null;
  return {entry,exit,resultFrom,source:String(result.source||"IQ_OPTION_CANDLE")};
}
function timeoutSchedulerOperation(stage) {
  if (!operation || !stage || operation.schedulerGenerated !== true) return false;
  const timedOut = operation;
  const tf = String(stage.timeframe || timedOut.direct?.timeframe || strategyTimeframe()).toUpperCase() === "M5" ? "M5" : "M1";
  const expiryAt = Number(stage.expiryAt || 0);
  if (!expiryAt || now() < expiryAt + OPERATION_DATA_TIMEOUT_MS) return false;

  const profileKey = String(timedOut.profileKey || activeEngineKey || "");
  const timeoutAt = now();
  const asset = String(timedOut.asset || stage.asset || "");
  const internal = timedOut.internalRecovery === true;
  timedOut.awaitingData = true;
  timedOut.status = "RESULT_TIMEOUT";
  timedOut.reason = "RESULT_TIMEOUT";

  // Preserve the already-published signal as unresolved, but never create a
  // public WIN/LOSS result or include it in performance totals.
  const publicRow = history.find(row => String(row?.id || "") === String(timedOut.id || ""));
  if (publicRow) {
    publicRow.status = "RESULT_TIMEOUT";
    publicRow.result = "PENDING";
    publicRow.awaitingData = true;
    publicRow.reason = "RESULT_TIMEOUT";
    archiveHistoryRecord(publicRow);
  }

  const profile = engines[profileKey];
  if (profile) {
    profile.operation = null;
    profile.queuedDirect = null;
    profile.schedulerEntryAt = 0;
    profile.schedulerNextEntryAt = tf === "M5"
      ? expiryAt + 5 * M1
      : Number(timedOut.direct?.entryAt || stage.entryAt) + 4 * M1;
    profile.schedulerLastTimeoutAt = timeoutAt;
    if (tf === "M5") profile.lastSequenceEndAt = Math.max(Number(profile.lastSequenceEndAt) || 0, expiryAt);
  }

  writeSignalAudit({
    event: "RESULT_TIMEOUT", profileKey, operationId: timedOut.id || null,
    asset, direction: timedOut.direction || stage.direction || null,
    timeframe: tf, marketMode: timedOut.isOtc ? "OTC" : "REGULAR",
    internal, result: null, counted: false, published: false,
    expiryAt, timeoutAt, reason: "confirmed_result_not_received_within_30s"
  });
  console.warn("NEXUS RESULT_TIMEOUT", JSON.stringify({
    profileKey, operationId: timedOut.id || null, timeframe: tf,
    expiryAt, timeoutAt, nextEntryAt: profile?.schedulerNextEntryAt || null,
    internal, counted: false
  }));

  if (activeEngineKey === profileKey) {
    latestScan = {...(latestScan || {}), event:"scan", generatedAt:timeoutAt,
      opportunities:[], best:null, signalAccepted:false,
      signalRejectedReason: profile?.recoveryPublicationBlocked ? "protection_pause" : "result_timeout",
      protectionPauseActive: profile?.recoveryPublicationBlocked === true};
  }
  operation = null;
  queuedDirect = null;
  lastG1PreviewAt = 0;
  lastOperationHistoryRequestAt = 0;
  saveState();
  return true;
}

function waitForResultData(stage) {
  if (!operation || !stage) return false;

  const tf = String(stage.timeframe || strategyTimeframe()).toUpperCase() === "M5" || Number(stage.settlementDurationMs) >= M5 ? "M5" : "M1";
  const expiryAt = Number(stage.expiryAt || 0);
  const staleAfter = tf === "M5" ? STALE_OPERATION_RELEASE_M5_MS : STALE_OPERATION_RELEASE_M1_MS;

  if (!operation.awaitingData) {
    operation.awaitingData = true;
    operation.reason = "awaiting_confirmed_candles";
    recordOperation();
  }

  // Sinais do scheduler não expiram por falta temporária do histórico.
  // recoverStuckOperation continua solicitando o candle nativo da IQ até
  // recebê-lo; o perfil permanece bloqueado para não publicar outro sinal
  // antes da confirmação do resultado anterior.
  if (operation.schedulerGenerated === true) {
    const lastNotice=Number(operation.lastResultRetryLogAt||0);
    if (now()-lastNotice>=60000) {
      operation.lastResultRetryLogAt=now();
      console.warn("NEXUS RESULT_PENDING_RETRY",JSON.stringify({
        profileKey:String(operation.profileKey||activeEngineKey||""),
        operationId:String(operation.id||""),asset:String(stage.asset||""),
        timeframe:tf,expiryAt,retrying:true,counted:false
      }));
    }
    return false;
  }

  // Candle ausente/atrasado nunca vira DRAW. Nos demais motores, preservamos
  // o comportamento de liberação já existente.
  if (expiryAt > 0 && now() >= expiryAt + staleAfter) {
    const releasedId = operation.id;
    operation.awaitingData = true;
    operation.reason = "stale_operation_released_pending_reconciliation";
    recordOperation();

    if (tf === "M5") {
      lastSequenceEndAt = Math.max(Number(lastSequenceEndAt) || 0, expiryAt);
    }

    operation = null;
    lastG1PreviewAt = 0;
    lastOperationHistoryRequestAt = 0;
    saveState();
    console.warn(`NEXUS ${tf} • operação órfã liberada sem fabricar resultado: ${releasedId}`);
    return true;
  }

  return false;
}

let finalizedPersistenceQueue = Promise.resolve();
function scheduleFinalizedPersistence(rec = null) {
  const record = rec && typeof rec === "object" ? JSON.parse(JSON.stringify(rec)) : null;
  setTimeout(() => {
    finalizedPersistenceQueue = finalizedPersistenceQueue.then(async () => {
      if (record && record.id && !isHistoryDeletionTombstoned(record) && !isExplicitM5PendingRemoval20261123(record)) {
        const dateKey = historyRowDateKey(record);
        const file = dailyHistoryFile(dateKey);
        if (file) {
          let rows = [];
          try {
            const raw = await fs.promises.readFile(file, "utf8");
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) rows = parsed;
          } catch (error) {
            if (error?.code !== "ENOENT") throw error;
          }
          const merged = new Map(rows.filter(row => row?.id).map(row => [String(row.id), row]));
          merged.set(String(record.id), record);
          const ordered = [...merged.values()].sort((a,b) => historyRowEpoch(b)-historyRowEpoch(a));
          const temp = file + ".final-" + String(record.id).replace(/[^a-zA-Z0-9_-]/g,"");
          await fs.promises.writeFile(temp, JSON.stringify(ordered, null, 2));
          await fs.promises.rename(temp, file);
          DAILY_HISTORY_READ_CACHE.delete(dateKey);
        }
      }
      // O contexto do motor já foi sincronizado ao sair do evento IQ.
      // Não chamar syncActiveEngine aqui: o setImmediate roda fora do contexto
      // original e poderia copiar o perfil global para outro motor.
      const payload = {
        config,
        history: history.slice(0, HISTORY_RETENTION),
        engines,
        historyResetOperationId,
        savedAt: now()
      };
      const tempState = STATE_FILE + ".final-" + String(now());
      await fs.promises.writeFile(tempState, JSON.stringify(payload));
      await fs.promises.rename(tempState, STATE_FILE);
      console.log("NEXUS FINAL RESULT PERSISTED ASYNC", JSON.stringify({id:record?.id||null,at:now()}));
    }).catch(error => {
      console.error("NEXUS FINAL RESULT ASYNC PERSIST FAILED", String(error?.message||error));
    });
  });
}
function recordOperationObject(op, { honorHistoryReset = false, deferPersistence = false } = {}) {
  if (!op) return;
  // Operações de recuperação são resolvidas e persistidas no estado do motor,
  // mas nunca entram no histórico público nem no arquivo diário.
  if (op.internalRecovery === true) { if (deferPersistence) scheduleFinalizedPersistence(); else saveState(); return; }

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
    schedulerGenerated:op.schedulerGenerated === true,
    reason:op.reason || null,
    awaitingData:op.awaitingData || false,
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

  history = history.slice(0, HISTORY_RETENTION);
  if (deferPersistence) scheduleFinalizedPersistence(rec);
  else { archiveHistoryRecord(rec); saveState(); }
}

function recordOperation(options = {}) {
  recordOperationObject(operation, { honorHistoryReset: true, ...options });
}

// Preserve the analyzed direction and its risk evidence; never invert a setup.
function trendCandidate(o) {
  if (!o || !["CALL", "PUT"].includes(String(o.direction || "").toUpperCase())) return null;
  return { ...o, direction: String(o.direction).toUpperCase() };
}

function directSpacingAllows(entryAt) {
  // Linhas anteriores ao reset M5 Mercado não podem bloquear novos sinais.
  const latest = history.filter(r =>
    r?.profileKey === activeEngineKey &&
    !(activeEngineKey === "M5:REGULAR" && M5_REGULAR_ENGINE_RESET_AT > 0 &&
      Number(r.createdAt || r.direct?.generatedAt || r.direct?.entryAt || r.entryAt || 0) <= M5_REGULAR_ENGINE_RESET_AT)
  ).reduce((at,r)=>Math.max(at,Number(r.direct?.entryAt || r.entryAt)||0),Number(lastTimedEntryAt)||0);
  if (activeEngineKey === "M5:REGULAR" && M5_REGULAR_ENGINE_RESET_AT > 0 &&
      Number(lastTimedEntryAt) <= M5_REGULAR_ENGINE_RESET_AT) lastTimedEntryAt = 0;
  if (currentEnginePrefs().marketMode === "PRICE_ACTION") {
    return Number.isFinite(Number(entryAt)) && (!latest || Number(entryAt) > latest);
  }  return Number.isFinite(Number(entryAt)) && (!latest || Number(entryAt)-latest >= (strategyTimeframe() === "M5" ? M5_SIGNAL_INTERVAL_MS : SIGNAL_INTERVAL_MS));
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
      !(activeEngineKey === "M5:REGULAR" && M5_REGULAR_ENGINE_RESET_AT > 0 &&
        Number(row.createdAt || row.direct?.generatedAt || row.direct?.entryAt || 0) <= M5_REGULAR_ENGINE_RESET_AT) &&
      String(row.result || "PENDING").toUpperCase() === "PENDING" &&
      SignalScheduler.isRestorableOperation(row) &&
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
    status: String(row.status || "DIRECT").toUpperCase(),
    asset: row.asset,
    direction: row.direction,
    market: row.market,
    isOtc: Boolean(row.isOtc),
    payout: row.payout,
    recoveryMode: row.recoveryMode || currentEnginePrefs().recovery,
    schedulerGenerated: row.schedulerGenerated === true,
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
  const profileRecoveryBlocked = engines[activeEngineKey]?.recoveryPublicationBlocked === true;
  return {
    id,
    profileKey:activeEngineKey,
    executionMode:o.executionMode||null,
    detected_at:Number(scan.detected_at||0)||null,
    entry_time:Number(scan.entry_time||scan.entryAt||0)||null,
    sent_at:Number(scan.sent_at||0)||null,
    delay_seconds:Number(scan.delay_seconds||0),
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
      aiRisk: o.aiRisk || null,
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
      settlementDurationMs: strategyDuration(),
      entryPrice: null,
      exitPrice: null,
      result: "PENDING"
    },
    g1: null,
    g2: null,
    finalResult: null,
    // Após LOSS, somente este perfil (timeframe + mercado) entra em validação interna.
    // A validação só libera nova publicação depois de WIN; seu resultado permanece oculto.
    internalRecovery: profileRecoveryBlocked,
    schedulerGenerated: Boolean(o.schedulerGenerated)
  };
}

function startDirect(scan, o, options = {}) {
  const directTf=String(scan?.timeframe||o?.timeframe||strategyTimeframe()).toUpperCase()==="M5"?"M5":"M1";
  const directEntryAt=Number(scan?.entryAt||scan?.entry_time||o?.entryAt||o?.entry_time||0);
  const checkedAt=typeof now==="function"?now():Number(scan?.generatedAt||0);
  const directLateBy=checkedAt-directEntryAt;
  const directTolerance=directTf==="M1"
    ?(typeof SIGNAL_SEND_TOLERANCE_M1_MS==="number"?SIGNAL_SEND_TOLERANCE_M1_MS:5000)
    :(typeof SIGNAL_SEND_TOLERANCE_M5_MS==="number"?SIGNAL_SEND_TOLERANCE_M5_MS:15000);
  const minimumLeadMs=directTf==="M5" ? 180_000 : 40_000;
  if(options.schedulerGenerated && directEntryAt>0 && directEntryAt-checkedAt<minimumLeadMs){
    console.warn("NEXUS publicação bloqueada: antecedência mínima não atendida",JSON.stringify({
      profile:activeEngineKey,asset:o?.asset,timeframe:directTf,entryAt:directEntryAt,checkedAt,
      remainingLeadMs:directEntryAt-checkedAt,minimumLeadMs,reason:"minimum_publication_lead"
    }));
    return false;
  }
  if(directEntryAt>0&&directLateBy>directTolerance){
    console.warn("NEXUS operação descartada: atrasado "+(directLateBy/1000).toFixed(3)+" segundos",JSON.stringify({
      profile:activeEngineKey,asset:o?.asset,timeframe:directTf,entryAt:directEntryAt,checkedAt,
      delay_seconds:Number((directLateBy/1000).toFixed(3)),tolerance_ms:directTolerance,reason:"late_entry_before_start"
    }));
    return false;
  }
  // Linha de Tendência M1: a vela de gatilho precisa ter fechado exatamente
  // na abertura de entrada; nunca publicar fora da tolerância de 5 segundos.
  const isLineTrendM1=strategyTimeframe()==="M1"&&o?.executionMode==="AUTONOMOUS_40_CANDLE_TREND_ROTATION";
  if(isLineTrendM1){
    const detectedAt=Number(scan.detected_at??o.detected_at??0),entryTime=Number(scan.entry_time??o.entry_time??scan.entryAt??0);
    const sentAt=now(),delayMs=sentAt-entryTime;
    if(!entryTime||detectedAt!==entryTime||delayMs<0||delayMs>SIGNAL_SEND_TOLERANCE_M1_MS){
      console.warn("NEXUS LINHA DE TENDÊNCIA M1 descartado: atrasado "+Math.max(0,delayMs/1000).toFixed(3)+" segundos",JSON.stringify({
        asset:o?.asset,detected_at:detectedAt,entry_time:entryTime,checked_at:sentAt,
        delay_seconds:Number((delayMs/1000).toFixed(3)),tolerance_ms:SIGNAL_SEND_TOLERANCE_M1_MS,reason:"late_or_invalid_entry"
      }));
      return false;
    }
    scan.sent_at=sentAt;scan.delay_seconds=Number((delayMs/1000).toFixed(3));
  }
  // Uma sequência precisa terminar por completo antes de nascer outro DIRECT.
  // Se o estado ativo tiver se perdido, restaura o PENDING recente do mesmo
  // perfil em vez de sobrescrevê-lo com um novo sinal.
  restorePendingOperationForActiveProfile();
  if (operation || queuedDirect) return false;
  if (!options.schedulerGenerated && (!trendCandidate(o) || !directSpacingAllows(scan.entryAt))) return false;
  if (!options.schedulerGenerated && (!engineAcceptsNewSignals() || !executionMarketAllowed(o))) return false;
  if (currentEnginePrefs().marketMode === "PRICE_ACTION" && !repeatGuardAllows(o, Number(scan.generatedAt || now()))) return false;

  const expectedId = operationId(scan.entryAt);
  if (history.some(row => String(row?.id || "") === String(expectedId))) {
    console.warn(`NEXUS ${strategyTimeframe()} • DIRECT duplicado bloqueado: ${expectedId}`);
    return false;
  }
  lastG1PreviewAt = 0;
  operation = buildDirectOperation(scan, o);
  ensureIqOneSecondSubscription(operation.asset);
  if (options.schedulerGenerated) {
    operation.schedulerGenerated = true;
    operation.recoveryMode = "G1";
  }
  if(isLineTrendM1){
    Object.assign(operation,{detected_at:Number(scan.detected_at),entry_time:Number(scan.entry_time),sent_at:Number(scan.sent_at),delay_seconds:Number(scan.delay_seconds)});
    Object.assign(operation.direct,{detected_at:Number(scan.detected_at),entry_time:Number(scan.entry_time),sent_at:Number(scan.sent_at),delay_seconds:Number(scan.delay_seconds)});
    console.log("NEXUS LINHA DE TENDÊNCIA M1 TIMING",JSON.stringify({
      id:operation.id,asset:operation.asset,detected_at:operation.detected_at,
      entry_time:operation.entry_time,sent_at:operation.sent_at,delay_seconds:operation.delay_seconds,
      broker_clock_skew_ms:Number(scan.sent_at)-Number(scan.detected_at),clock_source:"server_utc_epoch_ms"
    }));
  }
  recordOperation();
  if (operation.schedulerGenerated) writeSignalAudit({event:"SIGNAL_CREATED",profileKey:operation.profileKey,operationId:operation.id,asset:operation.asset,direction:operation.direction,timeframe:directTf,marketMode:operation.isOtc?"OTC":"REGULAR",entryAt:operation.direct.entryAt,internal:operation.internalRecovery===true});
  if (operation.internalRecovery !== true) {
    void sendNexusPush("ENTRY", operation.asset, operation.direction, operation.direct.entryAt, operation.direct.timeframe);
  }
  console.log("NEXUS SIGNAL", operation.asset, operation.direction, knownPayout(operation) === null ? "payout indisponível" : operation.payout + "%");
  return true;
}

function queueNextDirect(scan, o) {
  restorePendingOperationForActiveProfile();
  if (operation || queuedDirect) return false;
  if (!trendCandidate(o) || !directSpacingAllows(scan.entryAt)) return false;
  if (!engineAcceptsNewSignals() || !executionMarketAllowed(o)) return false;
  if (currentEnginePrefs().marketMode === "PRICE_ACTION" && !repeatGuardAllows(o, Number(scan.generatedAt || now()))) return false;
  if (strategyTimeframe() !== "M5") return false;
  const id = operationId(scan.entryAt);
  if (queuedDirect?.id === id) return true;
  if (history.some(row => String(row?.id || "") === id)) return true;

  queuedDirect = buildDirectOperation(scan, o);
  ensureIqOneSecondSubscription(queuedDirect.asset);
  queuedDirect.internalRecovery = engines[activeEngineKey]?.recoveryPublicationBlocked === true;
  recordOperationObject(queuedDirect);
  lastTimedEntryAt = scan.entryAt;
  if (queuedDirect.internalRecovery !== true) {
    void sendNexusPush("ENTRY", queuedDirect.asset, queuedDirect.direction, queuedDirect.direct.entryAt, queuedDirect.direct.timeframe);
  }
  console.log("NEXUS M5 QUEUED DIRECT", queuedDirect.asset, queuedDirect.direction, new Date(scan.entryAt).toISOString());
  saveState();
  return true;
}

function activateQueuedDirectIfFree() {
  if (strategyTimeframe() !== "M5" || operation || !queuedDirect) return false;
  const queuedEntryAt=Number(queuedDirect.direct?.entryAt||queuedDirect.entryAt||queuedDirect.createdAt||0);
  const queuedLateBy=now()-queuedEntryAt;
  if(queuedEntryAt>0&&queuedLateBy>SIGNAL_SEND_TOLERANCE_M5_MS){
    const stale=queuedDirect;queuedDirect=null;syncActiveEngine();
    const marketMode=String(stale.marketMode||stale.market||activeEngineKey?.split(":")[1]||"REGULAR").toUpperCase();
    const date=historyRowDateKey(stale);
    removeHistorySlot(date,"M5",marketMode,queuedEntryAt);
    console.warn("NEXUS M5 QUEUED DIRECT descartado: atrasado "+(queuedLateBy/1000).toFixed(3)+" segundos",JSON.stringify({
      profile:activeEngineKey,id:stale.id,asset:stale.asset,entryAt:queuedEntryAt,checkedAt:now(),
      delay_seconds:Number((queuedLateBy/1000).toFixed(3)),tolerance_ms:SIGNAL_SEND_TOLERANCE_M5_MS
    }));
    saveState();return false;
  }
  operation = queuedDirect;
  queuedDirect = null;
  recordOperation();
  saveState();
  console.log("NEXUS M5 QUEUED DIRECT ATIVADO", operation.asset, new Date(operation.direct?.entryAt || 0).toISOString());
  return true;
}

function startG1(scan, o, decisionMeta = {}) {
  if (!operation || operation.status !== "WAIT_G1") return;
  const schedulerGenerated = operation.schedulerGenerated === true || decisionMeta.schedulerGenerated === true;
  if (!o || (!schedulerGenerated && (!recoveryAllows(1) || !executionMarketAllowed(o, operation.profileKey)))) return;

  // G1 é SEMPRE a vela imediatamente seguinte à entrada direta.
  // Ex.: direto 16:05 -> fecha 16:06 -> G1 entra 16:06 e fecha 16:07.
  const g1EntryAt = Number(operation.waitG1Since || operation.direct?.expiryAt || scan.generatedAt);
  const selectedDirection = String(operation.direct?.direction || operation.direction || "").toUpperCase();
  // O M5 Mercado tem ciclo nativo de 300s. Não usar strategyTimeframe(),
  // que pode refletir a preferência global M1 e encurtar o Gale para 60s.
  const isM5Regular = activeEngineKey === "M5:REGULAR" &&
    String(operation.profileKey || "").toUpperCase() === "M5:REGULAR" &&
    operation.isOtc !== true &&
    String(operation.direct?.timeframe || "").toUpperCase() === "M5";
  const g1Timeframe = isM5Regular ? "M5" : strategyTimeframe();
  const g1Duration = isM5Regular ? M5 : strategyDuration();

  operation.status = "MG1";
  operation.g1 = {
    id: `${operation.id}-G1`,
    stage: "MG1",
    asset: operation.asset,
    direction: selectedDirection,
    decisionSource: decisionMeta.source || "FIXED_DIRECT_DIRECTION",
    decisionAt: Number(decisionMeta.analyzedAt || scan.generatedAt || now()),
    decisionLatencyMs: Math.max(0, now() - g1EntryAt),
    timeframe: g1Timeframe,
    settlementDurationMs: g1Duration,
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
    expiryAt: g1EntryAt + g1Duration,
    entryPrice: null,
    exitPrice: null,
    result: "PENDING"
  };

  recordOperation();
  if (operation.internalRecovery !== true) {
    void sendNexusPush("G1", operation.asset, selectedDirection, operation.g1.entryAt, operation.g1.timeframe);
  }
  console.log(
    "NEXUS G1",
    operation.asset,
    selectedDirection,
    new Date(g1EntryAt).toISOString()
  );
}

// Recuperação G2 removida; estados legados não são retomados.
function finalize(result, reason = null) {
  if (!operation) return;
  if (result === "DRAW") {
    const stage = operation.g1 || operation.direct;
    const prices = confirmedStagePrices(stage);
    if (!prices || prices.entry !== prices.exit) return waitForResultData(stage);
  }
  operation.awaitingData = false;
  operation.status = "FINALIZED";
  operation.finalResult = result;
  operation.finalizedAt = now();
  operation.reason = reason || null;

  lastFinalizedAt = operation.finalizedAt;
  const finishedProfileKey = String(operation.profileKey || activeEngineKey || "");
  const finishedTf = String(operation.direct?.timeframe || operation.g1?.timeframe || strategyTimeframe()).toUpperCase();
  // O descanso do M5 começa no fechamento do resultado FINAL da sequência
  // (DIRECT ou G1) e fica salvo no perfil correspondente, inclusive M5 OTC.
  if (finishedTf === "M5") {
    const lastStage = operation.g1 || operation.direct;
    lastSequenceEndAt = Number(lastStage?.resultTimestamp || lastStage?.expiryAt || operation.finalizedAt) || operation.finalizedAt;
    if (engines[finishedProfileKey]) {
      engines[finishedProfileKey].lastSequenceEndAt = lastSequenceEndAt;
      engines[finishedProfileKey].lastFinalizedAt = lastFinalizedAt;
    }
    const nextM5EntryAt = Math.ceil((lastSequenceEndAt + M5) / M5) * M5;
    console.log("NEXUS M5 FINAL RESULT COOLDOWN",JSON.stringify({
      profile:finishedProfileKey,result,finalResultAt:lastSequenceEndAt,
      nextSignalAt:nextM5EntryAt,waitMs:Math.max(0,nextM5EntryAt-now())
    }));
  }
  // A linha é atualizada imediatamente em memória. Arquivo diário e snapshot
  // persistente são gravados de forma assíncrona para não bloquear o loop da IQ,
  // a entrega do resultado e as respostas HTTP do Radar.
  recordOperation({deferPersistence:true});

  const wasInternalRecovery = operation.internalRecovery === true;
  const finishedAsset = operation.asset;
  const finishedDirection = operation.direction;
  const finishedEntryAt = operation.direct?.entryAt || operation.createdAt || now();
  const finishedStage = operation.g1 || operation.direct;
  repeatGuard = {
    asset: finishedAsset,
    direction: String(finishedDirection || finishedStage?.direction || "").toUpperCase(),
    sequenceEndAt: Number(finishedStage?.resultTimestamp || finishedStage?.expiryAt || operation.finalizedAt) || operation.finalizedAt,
    finalizedAt: operation.finalizedAt,
    result: String(result || "")
  };
  console.log("NEXUS RESULT", finishedAsset, result, wasInternalRecovery ? "INTERNAL_RECOVERY" : "PUBLIC");
  if (!wasInternalRecovery) {
    const finishedMarketMode=String(operation.marketMode||currentEnginePrefs().marketMode||"REGULAR").toUpperCase();
    void botRelay.result({asset:finishedAsset,timeframe:finishedTf,entryAt:finishedEntryAt,result,marketMode:finishedMarketMode,profileKey:finishedProfileKey});
    const normalizedRadarResult=String(result||"").toUpperCase();
    const radarResult=normalizedRadarResult==="WIN_G1"?"WIN_G1":(normalizedRadarResult==="WIN_DIRECT"||normalizedRadarResult==="WIN")?"WIN_DIRECT":normalizedRadarResult==="LOSS"?"LOSS":"";
    if(radarResult){
      const signalKey=radarSignalKey(finishedProfileKey,finishedAsset,finishedDirection,finishedEntryAt);
      void publishRadarResult({signalKey,signalId:operation.id,asset:finishedAsset,direction:finishedDirection,
        timeframe:finishedTf,result:radarResult,marketMode:finishedMarketMode,engine:"STANDARD",entryAt:finishedEntryAt});
    }
  }
  const normalizedFinalResult = String(result || "").toUpperCase();
  const recoveryStateKey = finishedProfileKey || activeEngineKey;
  const finishedEngine = recoveryStateKey ? engines[recoveryStateKey] : null;
  // Proteção pós-LOSS global no perfil: todos os pares selecionados são avaliados.
  // Somente resultados públicos contam; três WINS consecutivos liberam o filtro normal.
  const postLossState = finishedEngine
    ? SignalScheduler.updatePostLossMode(finishedEngine,normalizedFinalResult,{internal:wasInternalRecovery,at:operation.finalizedAt})
    : {active:false,wins:0,requiredWins:3,released:false};
  if (finishedEngine && !wasInternalRecovery) console.log("NEXUS GLOBAL POST-LOSS MODE",JSON.stringify({
    profile:finishedProfileKey,result:normalizedFinalResult,active:postLossState.active,
    wins:postLossState.wins,requiredWins:3,released:postLossState.released
  }));
  const nextBlockedState = false;
  if (finishedEngine) finishedEngine.internalWinStreak = 0;
  if (finishedEngine) {
    finishedEngine.qualityPaused = false;
    finishedEngine.qualityPausedSince = 0;
    finishedEngine.qualityPausedMs = 0;
    finishedEngine.postLossValidationPending = nextBlockedState;
    finishedEngine.recoveryPublicationBlocked = nextBlockedState;
    if (operation.schedulerGenerated) {
      const finalAt = Number(finishedStage?.resultTimestamp || finishedStage?.expiryAt || operation.finalizedAt) || operation.finalizedAt;
      finishedEngine.schedulerNextEntryAt = finishedTf === "M5" ? finalAt + 5 * M1 : Number(operation.direct?.entryAt || finishedEntryAt) + 4 * M1;
      finishedEngine.schedulerEntryAt = 0;
    }
  }
  if (operation.schedulerGenerated) writeSignalAudit({event:"SIGNAL_RESULT",profileKey:finishedProfileKey,operationId:operation.id,asset:finishedAsset,direction:finishedDirection,timeframe:finishedTf,marketMode:operation.isOtc?"OTC":"REGULAR",result:normalizedFinalResult,internal:wasInternalRecovery===true,finalizedAt:operation.finalizedAt});
  if (activeEngineKey === recoveryStateKey) recoveryPublicationBlocked = nextBlockedState;
  if (wasInternalRecovery && latestScan) {
    latestScan = {...latestScan, signalAccepted:false, best:null, opportunities:[],
      signalRejectedReason:"recovery_signal_hidden"};
  }
  const finishedIsOtc = operation.isOtc === true || String(operation.marketMode || currentEnginePrefs().marketMode || "REGULAR").toUpperCase() === "OTC" ||
    /-OTC$/i.test(String(finishedAsset || ""));
  if (finishedEngine && ["M1","M5"].includes(finishedTf) && finishedIsOtc) {
    if (normalizedFinalResult === "LOSS") {
      if (Number(finishedEngine.invertNextDirectionCount || 0) <= 0) {
        finishedEngine.invertNextDirectionCount = 5;
        console.log("NEXUS OTC FIVE-SIGNAL DIRECTION INVERSION ARMED",JSON.stringify({profile:finishedProfileKey,timeframe:finishedTf,asset:finishedAsset,direction:finishedDirection,nextDirection:String(finishedDirection).toUpperCase()==="PUT"?"CALL":"PUT",signals:5}));
      } else {
        console.log("NEXUS OTC FIVE-SIGNAL INVERSION COUNT PRESERVED",JSON.stringify({profile:finishedProfileKey,timeframe:finishedTf,remainingInversions:finishedEngine.invertNextDirectionCount}));
      }
    }
  }
  const postLossKey = `${String(finishedAsset || "").toUpperCase()}|${String(finishedDirection || "").toUpperCase()}`;
  if (finishedTf === "M1" && finishedIsOtc && finishedEngine) {
    const qualityState = SignalScheduler.updatePostLossQuality(finishedEngine,postLossKey,normalizedFinalResult,operation.finalizedAt);
    if (normalizedFinalResult === "LOSS") {
      console.log("NEXUS M1 OTC POST-LOSS QUALITY",JSON.stringify({asset:finishedAsset,direction:finishedDirection,active:true,wins:0,requiredWins:3,minimumScore:92,minimumAlignment:5/6,minimumImpulse:0.28}));
    } else if (normalizedFinalResult === "WIN_DIRECT" || normalizedFinalResult === "WIN_G1" || normalizedFinalResult === "WIN") {
      console.log(qualityState.released ? "NEXUS M1 OTC POST-LOSS QUALITY CLEARED" : "NEXUS M1 OTC POST-LOSS QUALITY WIN",JSON.stringify({asset:finishedAsset,direction:finishedDirection,result:normalizedFinalResult,wins:qualityState.wins,requiredWins:3,active:qualityState.active}));
    } else if (normalizedFinalResult === "DRAW" || normalizedFinalResult === "EMPATE") {
      console.log("NEXUS M1 OTC POST-LOSS QUALITY STREAK RESET",JSON.stringify({asset:finishedAsset,direction:finishedDirection,result:normalizedFinalResult,active:qualityState.active}));
    }
  }
  // M1 OTC passa a reforçar somente a combinação par+direção após LOSS.
  // Os demais perfis continuam usando a quarentena individual existente.
  if (result === "LOSS" && !(finishedTf === "M1" && finishedIsOtc)) quarantinePair(finishedAsset, reason || "final_loss");

  operation = null;
  lastG1PreviewAt = 0;
  releaseIqOneSecondSubscriptionIfIdle(finishedAsset);
  // A persistência já foi enfileirada sem bloquear o event loop.
}

function resolveOperation() {
  if (!operation) return false;
  if (!["DIRECT", "MG1"].includes(operation.status)) return false;

  const stage = operation.status === "MG1" ? operation.g1 : operation.direct;
  if (!stage) return false;

  const entryAt = Number(stage.entryAt);
  const expiryAt = Number(stage.expiryAt);
  if (now() < expiryAt) return false;
  const confirmed = confirmedStagePrices(stage);
  if (!confirmed) {
    if (now() - lastOperationHistoryRequestAt >= 500) {
      lastOperationHistoryRequestAt = now();
      requestOperationHistory(stage.asset);
    }
    return false;
  }

  // Usa somente OPEN/CLOSE do candle nativo confirmado pela IQ Option.
  const {entry,exit} = confirmed;

  if (entry === null || exit === null) return false;

  operation.awaitingData = false;
  stage.entryPrice = entry;
  stage.referencePrice = entry;
  stage.finalPrice = exit;
  stage.priceDelta = exit - entry;
  stage.resultRule = `${String(stage.timeframe||strategyTimeframe()).toUpperCase()}_IQ_NATIVE_ENTRY_OPEN_VS_CONFIRMED_EXPIRY_CLOSE`;
  stage.resultCandleFrom = entryAt;
  stage.resultCandleTo = expiryAt;

  const r = tradeResult(stage.direction, entry, exit);
  console.log("NEXUS SETTLEMENT VERIFIED",JSON.stringify({
    operationId:operation.id,profileKey:operation.profileKey,asset:stage.asset,
    timeframe:String(stage.timeframe||strategyTimeframe()).toUpperCase(),direction:stage.direction,
    entryAt,expiryAt,entryPrice:entry,exitPrice:exit,result:r,
    settlementDelayMs:Math.max(0,now()-expiryAt),
    resultCandleFrom:confirmed.resultFrom,source:confirmed.source
  }));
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

    if (operation.schedulerGenerated || recoveryAllows(1)) {
      // G1 pertence sempre à vela imediatamente seguinte ao DIRECT.
      // Atraso na confirmação não pode deslocar sua entrada para outro minuto:
      // isso altera a sequência do sinal e faz um DIRECT 21:04 virar G1 21:06/21:07.
      // Mantemos a fronteira original e liquidamos assim que o CLOSE confirmado chegar.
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
          signalAccepted: operation.internalRecovery !== true,
          opportunities: operation.internalRecovery === true ? [] : [decision.candidate],
          best: operation.internalRecovery === true ? null : decision.candidate,
          selectionMode: operation.internalRecovery === true ? "POST_LOSS_INTERNAL_VALIDATION" : "G1_FIXED_DIRECTION_FAST_VALIDATION",
          signalRejectedReason: operation.internalRecovery === true ? "recovery_signal_hidden" : null
        };
        return true;
      }

      // Nunca manter a operação presa em WAIT_G1: se a pré-análise falhar,
      // iniciar o G1 com a própria entrada direta, preservando ativo e direção.
      const fallback = {
        ...operation.direct,
        asset: operation.asset,
        direction: String(operation.direct?.direction || operation.direction || "").toUpperCase(),
        isOtc: Boolean(operation.isOtc),
        confidence: Number(operation.direct?.confidence) || 60,
        edge: Number(operation.direct?.edge) || 20,
        payout: Number(operation.direct?.payout) || Number(operation.payout) || 0,
        price: Number(operation.direct?.price) || 0,
        rsi: Number(operation.direct?.rsi) || 50,
        trend: operation.direct?.trend || "Direção original",
        momentum: operation.direct?.momentum || "G1 fixo",
        confirm: "DIREÇÃO ORIGINAL • SEM REANÁLISE"
      };
      startG1(
        { ...(latestScan || {}), generatedAt: now(), entryAt: g1EntryAt, timeframe: operation.direct?.timeframe || "M1" },
        fallback,
        { source: "DIRECT_FALLBACK_NO_STALL", analyzedAt: now() }
      );
      return operation?.status === "MG1";
    }

    finalize("LOSS", "g1_disabled");
    return true;
  }

  if (operation.status === "MG1") {
    operation.g1 = stage;
    if (r === "WIN") { finalize("WIN_G1"); return true; }
    if (r === "DRAW") { finalize("DRAW","g1_draw"); return true; }
    finalize("LOSS","g1_loss"); return true;
  }
  return false;
}


function pairIsQuarantined(asset) {
  return Boolean(pairRecovery?.[asset]?.blocked);
}

function quarantinePair(asset, reason = "loss") {
  if (!asset) return;
  const previous = pairRecovery[asset] || {};
  const isM5 = activeEngineTf === "M5" || String(previous.timeframe || "").toUpperCase() === "M5";
  const isOtc = market[asset]?.isOtc === true || /-OTC$/i.test(String(asset || ""));
  const since = now();

  pairRecovery[asset] = {
    blocked: true,
    timeframe: isM5 ? "M5" : "M1",
    isOtc,
    since,
    blockedUntil: 0,
    winStreak: 0,
    pending: null,
    lastTestEntryAt: Number(previous.lastTestEntryAt) || 0,
    lastVirtualResult: "LOSS",
    reason
  };

  if (isM5) {
    console.log(`NEXUS • M5 ${asset} em quarentena após LOSS; precisa de 1 WIN interno confirmado.`);
  } else {
    console.log(`NEXUS • ${asset} em quarentena após LOSS; precisa de ${RECOVERY_WINS_REQUIRED} WIN virtuais seguidos.`);
  }
  saveState();
}

function releasePair(asset) {
  if (!pairRecovery[asset]) return;
  const isM5 = String(pairRecovery[asset]?.timeframe || "").toUpperCase() === "M5";
  console.log(isM5
    ? `NEXUS • M5 ${asset} liberado após 1 WIN interno confirmado.`
    : `NEXUS • ${asset} liberado após ${RECOVERY_WINS_REQUIRED} WIN virtuais consecutivos.`);
  delete pairRecovery[asset];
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
      const target = Math.ceil(Math.max(endedAt + M5, (Number(lastTimedEntryAt)||0) + M5_SIGNAL_INTERVAL_MS) / M5) * M5;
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

function virtualResultForEntry(asset, direction, entryAt, timeframe = "M1") {
  const tf = String(timeframe || "M1").toUpperCase();
  const duration = tf === "M5" ? M5 : M1;
  const source = tf === "M5" ? candlesM5 : candles;
  const rows = source[asset] || [];

  // Mesma regra da liquidação DIRECT/G1: OPEN da vela exata de entrada
  // contra CLOSE da própria vela, assim que a IQ confirmar seu fechamento.
  // Não exigir uma segunda vela posterior: isso atrasava a recuperação interna
  // mesmo quando o candle de resultado já estava confirmado.
  const result = rows.find(c =>
    Number(c.from) === Number(entryAt) &&
    Number(c.to) === Number(entryAt) + duration &&
    c.confirmed === true
  );
  if (!result) return null;

  const entry = finite(result.open);
  const exit = finite(result.close);
  if (entry === null || exit === null) return null;
  return tradeResult(direction, entry, exit);
}

function finishRecoveryVirtualSignal(asset, result) {
  const state = pairRecovery[asset];
  if (!state?.blocked) return;

  state.pending = null;
  state.lastVirtualResult = result;

  const requiredWins = String(state.timeframe || "M1").toUpperCase() === "M5" ? 1 : RECOVERY_WINS_REQUIRED;
  if (result === "WIN") {
    state.winStreak = Math.max(0, Number(state.winStreak) || 0) + 1;
    console.log(`NEXUS • recovery ${asset}: WIN ${state.winStreak}/${requiredWins}`);
    if (state.winStreak >= requiredWins) releasePair(asset);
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
    const timeframe = String(state.timeframe || "M1").toUpperCase();
    const duration = timeframe === "M5" ? M5 : M1;

    if (test.stage === "DIRECT") {
      const direct = virtualResultForEntry(asset, test.direction, test.entryAt, timeframe);
      if (!direct) continue;

      if (direct === "WIN") {
        finishRecoveryVirtualSignal(asset, "WIN");
        continue;
      }

      if (direct === "LOSS" && config.mg1) {
        state.pending = {
          stage: "MG1",
          direction: test.direction,
          entryAt: Number(test.entryAt) + duration,
          expiryAt: Number(test.entryAt) + 2 * duration,
          parentEntryAt: test.entryAt
        };
        saveState();
        continue;
      }

      finishRecoveryVirtualSignal(asset, direct === "DRAW" ? "DRAW" : "LOSS");
      continue;
    }

    if (test.stage === "MG1") {
      const g1 = virtualResultForEntry(asset, test.direction, test.entryAt, timeframe);
      if (!g1) continue;
      finishRecoveryVirtualSignal(asset, g1 === "WIN" ? "WIN" : (g1 === "DRAW" ? "DRAW" : "LOSS"));
    }
  }
}

function scheduleRecoveryTests(boundary, entryAt) {
  const timeframe = String(activeEngineTf || "M1").toUpperCase();
  if (!["M1","M5"].includes(timeframe)) return;
  const duration = timeframe === "M5" ? M5 : M1;
  const source = timeframe === "M5" ? candlesM5 : candles;
  const mode=String(currentEnginePrefs().marketMode||"REGULAR").toUpperCase();
  for (const [asset,state] of Object.entries(pairRecovery)) {
    if (!state?.blocked || String(state.timeframe||"M1").toUpperCase()!==timeframe || state.pending) continue;
    if (Number(state.lastTestEntryAt)===Number(entryAt)) continue;
    const meta=market[asset];
    if (!meta || (mode==="OTC")!==Boolean(meta.isOtc) || !marketUsable(asset)) continue;
    const recoveryRows=(source[asset]||[]).filter(c=>Number(c.to)<=Number(boundary));
    const recoveryLast=recoveryRows.at(-1);
    if(!recoveryLast||Number(boundary)-Number(recoveryLast.to)>duration)continue;
    const analyze = timeframe === "M5" ? SignalScheduler.analyzeM5Candles : SignalScheduler.analyzeM1Candles;
    const analysis=analyze(recoveryRows,boundary,{
      isOtc:Boolean(meta.isOtc),confirmationRows:recoveryRows,recoveryValidation:true
    });
    if (!analysis.candidate) continue;
    state.pending={stage:"DIRECT",direction:analysis.candidate.direction,entryAt:Number(entryAt),expiryAt:Number(entryAt)+duration};
    state.lastTestEntryAt=Number(entryAt);
    console.log(`NEXUS • recovery virtual ${timeframe} ${asset}: ${analysis.candidate.direction} @ ${new Date(entryAt).toISOString()}`);
  }
  saveState();
}
function marketIsFresh(asset) {
  const last = (candles[asset] || []).at(-1);
  // A última vela persistida pode ficar atrás do feed vivo; usar o timestamp
  // do último evento M1 recebido sem confundir com o fluxo M5.
  const lastTo = Math.max(Number(last?.to||0),Number(market[asset]?.lastCandleAtM1||0));
  return lastTo > 0 && now() - lastTo <= M1 * 2;
}

// v3.20.35: o M5 regular/OTC usa o feed M5 nativo (300 s) como autoridade
// operacional, espelhando a correção do M1 sem depender do schedule/open.
function m5MarketIsFresh(asset) {
  const last = (candlesM5[asset] || []).at(-1);
  // Frescor exclusivo M5: não reutilizar lastCandleAtM1 como se fosse M5.
  const lastTo = Math.max(Number(last?.to||0),Number(market[asset]?.lastCandleAtM5||0));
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
  // Não autoriza produtos fora da matriz M1/M5 validada. Blitz só poderá entrar
  // como fallback quando o catálogo informar explicitamente a expiração exata.
  if (!IQ_M1_M5_PRODUCT_PRIORITY.includes(String(product.instrumentType || ""))) return false;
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
    const best=available.slice().sort(compareIqProducts)[0];
    m.payout=Number(best.payout);
    m.preferredInstrumentType=best.instrumentType;
    m.availableInstrumentTypes=available.map(p=>p.instrumentType);
    return true;
  }

  // A resposta real da IQ para esta conta não inclui os pares REGULARES de FX
  // nos catálogos binary/turbo/blitz/digital, embora os candles nativos M1/M5
  // desses mesmos active_ids continuem chegando ao vivo. Nessa situação o
  // catálogo não pode ser usado como prova de "fechado", pois ele simplesmente
  // não representa esse mercado. O feed nativo recente volta a ser a autoridade
  // operacional do REGULAR, como já era no motor estável anterior.
  const scheduleNow=scheduleWindowOpen(m,now());
  const allExplicitlyBlocked=products.length>0 && products.every(p =>
    p?.availabilitySource?.suspended===true || p?.availabilitySource?.enabled===false
  );
  const duration=tf==="M5"?M5:M1;
  const recoverySchedule=coverRecovery?scheduleCoversRange(m,now(),now()+4*duration):null;
  if(!m.isOtc){
    // Feed nativo REGULAR permanece autoridade quando o catálogo é parcial.
    if(!allExplicitlyBlocked && scheduleNow!==false && recoverySchedule!==false){
      m.availableInstrumentTypes=["regular-live-feed"];
      m.preferredInstrumentType="regular-live-feed";
      return true;
    }
  }else{
    // OTC também pode operar com o feed nativo recente quando o catálogo
    // não fornece payout/produto negociável. Suspensão ou agenda fechada
    // explicitamente continuam bloqueando; nenhuma regra de tendência muda.
    const knownPayouts=products.filter(p=>p?.listedNow===true&&p?.open===true)
      .map(knownPayout).filter(value=>value!==null);
    const allPayoutsBelowMinimum=knownPayouts.length>0&&knownPayouts.every(value=>value<MIN_PAYOUT);
    const otcFeedHealth=typeof liveFeedHealth!=="undefined"?liveFeedHealth[tf]?.OTC:null;
    const otcFeedRecent=Number(otcFeedHealth?.count||0)>0&&Number(otcFeedHealth?.at||0)>0&&
      now()-Number(otcFeedHealth.at)<=(tf==="M5"?FEED_STALE_M5_MS:FEED_STALE_M1_MS);
    if(otcFeedRecent&&!allExplicitlyBlocked&&!allPayoutsBelowMinimum&&scheduleNow!==false&&recoverySchedule!==false){
      m.availableInstrumentTypes=["otc-live-feed"];
      m.preferredInstrumentType="otc-live-feed";
      return true;
    }
  }

  return false;
}

function productTradeabilityDiagnostic(product, { coverRecovery = false, timeframe = "M1" } = {}) {
  const out = {
    instrumentType: String(product?.instrumentType || ""),
    availabilitySource: product?.availabilitySource || null,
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
  if (!IQ_M1_M5_PRODUCT_PRIORITY.includes(out.instrumentType)) {
    out.reason = "unsupported_product_for_m1_m5";
    return out;
  }
  if (!out.listedNow) {
    out.reason = "not_listed_now";
    return out;
  }
  if (!out.open) {
    out.reason = product?.availabilitySource?.suspended === true ? "suspended" : product?.availabilitySource?.enabled === false ? "disabled" : product?.availabilitySource?.scheduleOpen === false ? "schedule_closed" : "open_false";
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
    "suspended",
    "disabled",
    "open_false",
    "schedule_closed",
    "not_listed_now",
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

  const prefs = { timeframe: tf, marketMode: mode, recovery: "G1" };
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
          availabilitySource:p.availabilitySource,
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

function regularFeedPayoutOk(meta) {
  const payout=knownPayout(meta);
  const age=now()-Number(meta?.payoutUpdatedAt||0);
  return payout!==null && payout>=MIN_PAYOUT && Number.isFinite(age) && age>=0 && age<=MARKET_META_MAX_AGE_MS;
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
  const m = market[asset];
  if (!m) return false;
  return m.isOtc ? otcMarketUsable(asset) : regularMarketUsable(asset);
}

function eligibleAssets() {
  // ACTIVES pode crescer durante a sessão quando a IQ Option anuncia
  // novos ativos. Não usamos a constante ASSETS aqui porque ela é apenas
  // o snapshot inicial e faria o Radar ignorar ativos descobertos depois.
  const allAssets = [...new Set(ACTIVES.values())];
  return allAssets.filter(asset => marketUsable(asset));
}

function executionMarketAllowed(o, profileKey = null) {
  if (!o) return false;
  const mode = profileKey
    ? String(profileKey).toUpperCase().endsWith(":OTC") ? "OTC"
      : String(profileKey).toUpperCase().endsWith(":REGULAR") ? "REGULAR"
      : currentEnginePrefs().marketMode
    : currentEnginePrefs().marketMode;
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

  const rows = strategyTimeframe() === "M5"
    ? (candlesM5[candidate.asset] || [])
    : (candles[candidate.asset] || []);

  return rows.some(c =>
    c?.confirmed !== false &&
    Number(c.to) > sequenceEndAt &&
    Number(c.to) <= Number(boundary || now())
  );
}

function actualCandidateForRepeatGuard(candidate) {
  if (!candidate) return null;
  return trendCandidate(candidate);
}

// H1 Reteste roda exclusivamente no motor PRICE_ACTION com quatro perfis próprios.
// O scanner legado deve apenas sair, sem sobrescrever o estado visível do Radar.

// Adaptadores temporários: os motores aguardam estratégias novas e não analisam candles.
function autonomousM1Tick(boundary) {
  if (!connected) return;
  latestScan = {
    event: "scan",
    scannerId: "NEXUS-STRATEGIES-RESET",
    timeframe: "M1",
    generatedAt: now(),
    boundary,
    monitored: [...new Set(ACTIVES.values())].length,
    candidateCount: 0,
    opportunities: [],
    best: null,
    signalAccepted: false,
    signalRejectedReason: "strategies_reset_waiting_new_rules",
    qualityPaused: false,
    qualityPausedMs: 0
  };
}

function scan(boundary, { allowEntry = true } = {}) {
  if (!connected || !allowEntry) return;
  if (!NEXUS_STRATEGIES_ENABLED) {
    latestScan={event:"scan",timeframe:"M1",generatedAt:now(),boundary,monitored:[...new Set(ACTIVES.values())].length,
      candidateCount:0,opportunities:[],best:null,signalAccepted:false,
      signalRejectedReason:"strategies_reset_waiting_new_rules",qualityPaused:false,qualityPausedMs:0};
    return;
  }
  autonomousM1Tick(boundary);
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

  const stage = operation?.g1 || operation?.direct;
  const isM5 = String(stage?.timeframe || "").toUpperCase() === "M5" ||
    Number(stage?.settlementDurationMs || 0) >= M5 || strategyTimeframe() === "M5";
  const duration = isM5 ? M5 : M1;
  const requestKey = `${activeId}:${duration}`;
  const requestedAt = now();
  const pending = operationHistoryRequests.get(requestKey);
  // A liquidação tem SLA de 3 segundos. Uma consulta pendente não pode
  // bloquear novas tentativas por 6s: se a IQ não responder, repetir rapidamente
  // a leitura do candle exato, sem alterar OPEN/CLOSE nem antecipar resultado.
  // Limitamos a uma consulta por ativo/timeframe a cada 750ms para evitar rajada.
  if (pending && requestedAt - pending.sentAt < 750) return false;

  const requestId = `${isM5 ? "hist5" : "hist"}-${activeId}-operation-recovery-${requestedAt}`;
  operationHistoryRequests.set(requestKey, {requestId, sentAt: requestedAt});
  const nowSec = Math.floor(Math.min(requestedAt, Number(stage?.expiryAt || requestedAt) + duration) / 1000);
  send({
    name: "sendMessage",
    msg: {
      name: "get-candles",
      version: "2.0",
      body: {
        active_id: activeId,
        size: isM5 ? 300 : 60,
        to: nowSec,
        // A liquidação precisa somente do candle de referência e do candle
        // final. Buscar uma janela curta reduz payload e latência da confirmação.
        count: 5
      }
    },
    request_id: requestId
  });
  return true;
}

function recoverStuckOperation() {
  if (!operation || !["DIRECT","MG1"].includes(operation.status)) return false;
  const stage=operation.status==="MG1"?operation.g1:operation.direct;
  if (!stage?.entryAt || !stage?.expiryAt) return false;
  const t=now();
  if (t < Number(stage.expiryAt)+OPERATION_HISTORY_RETRY_AFTER_MS) return false;
  const resolved=String(stage.timeframe).toUpperCase()==="M5" ? m5FreshResolveOperation() : resolveOperation();
  if (resolved) return true;
  if (t-lastOperationHistoryRequestAt>=OPERATION_HISTORY_RETRY_INTERVAL_MS) {
    lastOperationHistoryRequestAt=t;
    requestOperationHistory(stage.asset);
  }
  if (t>=Number(stage.expiryAt)+OPERATION_DATA_TIMEOUT_MS) {
    if (operation.schedulerGenerated === true && operation.internalRecovery !== true) return timeoutSchedulerOperation(stage);
    return waitForResultData(stage);
  }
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
  return (candlesM5[asset] || [])
    .filter(c => Number(c.to) <= Number(boundary))
    .slice(-limit);
}


function m5FreshNextEntryAt(boundary) {
  // Primeiro ciclo: reserva a próxima vela nativa M5.
  if (!Number(lastSequenceEndAt)) return Number(boundary) + M5;

  // A única referência do descanso é o fechamento efetivo do resultado
  // FINAL: DIRECT (WIN) ou G1 (WIN/LOSS). Não somar um segundo intervalo
  // baseado no horário de entrada; isso atrasava o slot quando o estado
  // chegava alguns segundos depois da confirmação.
  const afterFinalResult = Number(lastSequenceEndAt) + M5;
  const target = Math.ceil(afterFinalResult / M5) * M5;

  // Nunca publica entrada retroativa após atraso/restart; usa a próxima
  // fronteira nativa M5 disponível.
  if (target <= Number(boundary)) return Number(boundary) + M5;
  return target;
}

function m5FreshRecoveryCandidate(entryAt) {
  if (!operation?.asset) return null;
  const base = operation.direct || operation.g1 || {};
  return {
    ...base, asset:operation.asset, timeframe:'M5',
    direction:operation.direction || operation.direct?.direction,
    isOtc:Boolean(operation.isOtc), payout:operation.payout ?? base.payout ?? null,
    confidence:60, edge:20, price:Number(base.price)||Number(base.entryPrice)||0,
    rsi:50, trend:'Rotação autônoma', momentum:'G1 fixo',
    confirm:'DIREÇÃO ORIGINAL • SEM ANÁLISE GRÁFICA'
  };
}

function normalizeM5RegularOperationStages() {
  if (!operation ||
      activeEngineKey !== 'M5:REGULAR' ||
      String(operation.profileKey || '').toUpperCase() !== 'M5:REGULAR' ||
      operation.isOtc === true) return false;

  let changed = false;
  for (const stage of [operation.direct, operation.g1, operation.g2]) {
    if (!stage || !Number(stage.entryAt)) continue;
    const expectedExpiry = Number(stage.entryAt) + M5;
    if (String(stage.timeframe || '').toUpperCase() !== 'M5' ||
        Number(stage.settlementDurationMs) !== M5 ||
        Number(stage.expiryAt) !== expectedExpiry) {
      stage.timeframe = 'M5';
      stage.settlementDurationMs = M5;
      stage.expiryAt = expectedExpiry;
      changed = true;
    }
  }
  if (changed) {
    operation.awaitingData = true;
    operation.reason = 'm5_regular_stage_timing_normalized_for_candle_reconciliation';
    recordOperation();
    console.warn('NEXUS M5 Mercado: etapas ativas normalizadas para candles nativos de 300s', operation.id);
  }
  return changed;
}

function m5FreshResolveOperation() {
  if (!operation) return false;
  normalizeM5RegularOperationStages();

  // Retoma a transição caso o processo tenha reiniciado entre o LOSS direto/G1
  // e a criação da próxima etapa. A direção original é preservada.
  if (String(strategyTimeframe()).toUpperCase() === 'M5' &&
      String(operation.profileKey || '').toUpperCase() === String(activeEngineKey || '').toUpperCase() &&
      String(operation.profileKey || '').toUpperCase().startsWith('M5:')) {
    if (operation.status === 'WAIT_G1' && !operation.g1) {
      const at = Number(operation.waitG1Since || operation.direct?.expiryAt || 0);
      if (at > 0) {
        const candidate = m5FreshRecoveryCandidate(at);
        if (candidate) startG1({generatedAt:now(),entryAt:at,timeframe:'M5'},candidate,{source:'M5_REGULAR_RECOVERY_RESUME',analyzedAt:now()});
      }
    }
  }

  if (!['DIRECT','MG1'].includes(operation.status)) return false;
  const stage = operation.status === 'MG1' ? operation.g1 : operation.direct;
  if (!stage || String(stage.timeframe || '').toUpperCase() !== 'M5') return false;

  const entryAt = Number(stage.entryAt);
  const expiryAt = Number(stage.expiryAt);
    if (now() < expiryAt) return false;
  const confirmed = confirmedStagePrices(stage);
  if (!confirmed) {
    if (now() - lastOperationHistoryRequestAt >= 500) {
      lastOperationHistoryRequestAt = now();
      requestOperationHistory(stage.asset);
    }
    return false;
  }
  const {entry,exit} = confirmed;
  operation.awaitingData = false;

  const r = tradeResult(stage.direction, entry, exit);
  console.log("NEXUS SETTLEMENT VERIFIED",JSON.stringify({
    operationId:operation.id,profileKey:operation.profileKey,asset:stage.asset,
    timeframe:"M5",direction:stage.direction,entryAt,expiryAt,
    entryPrice:entry,exitPrice:exit,result:r,
    settlementDelayMs:Math.max(0,now()-expiryAt),
    resultCandleFrom:confirmed.resultFrom,source:confirmed.source
  }));
  stage.entryPrice = entry;
  stage.exitPrice = exit;
  stage.referencePrice = entry;
  stage.finalPrice = exit;
  stage.priceDelta = exit - entry;
  stage.result = r;
  stage.resultTimestamp = expiryAt;
  stage.resultRule = 'M5_IQ_NATIVE_ENTRY_OPEN_VS_CONFIRMED_EXPIRY_CLOSE';
  recordOperation();

  if (operation.status === 'DIRECT') {
    operation.direct = stage;
    if (r === 'WIN') { finalize('WIN_DIRECT'); return true; }
    if (r === 'DRAW') { finalize('DRAW'); return true; }
    if (operation.schedulerGenerated || recoveryAllows(1)) {
      operation.status = 'WAIT_G1';
      operation.waitG1Since = expiryAt;
      recordOperation();
      const c = m5FreshRecoveryCandidate(expiryAt);
      startG1({generatedAt: now(), entryAt: expiryAt, timeframe:'M5'}, c, {source:'M5_FRESH_FIXED_DIRECTION', analyzedAt:now()});
      latestScan = operation.internalRecovery === true
        ? {...(latestScan||{}),timeframe:'M5',entryAt:expiryAt,opportunities:[],signalAccepted:false,best:null,selectionMode:'POST_LOSS_INTERNAL_VALIDATION',signalRejectedReason:'recovery_signal_hidden'}
        : {...(latestScan||{}), timeframe:'M5', entryAt:expiryAt, signalAccepted:true, best:c, selectionMode:'M5_FRESH_G1', signalRejectedReason:null};
      return true;
    }
    finalize('LOSS','m5_g1_disabled');
    return true;
  }

  if (operation.status === 'MG1') {
    operation.g1 = stage;
    if (r === 'WIN') { finalize('WIN_G1'); return true; }
    if (r === 'DRAW') { finalize('DRAW','m5_g1_draw'); return true; }
    finalize('LOSS','m5_g1_loss');
    return true;
  }
  return false;
}

function m5FreshScan(boundary) {
  if (!connected) return;
  latestScan = {
    event: "scan",
    scannerId: "NEXUS-STRATEGIES-RESET",
    timeframe: "M5",
    generatedAt: now(),
    boundary,
    monitored: [...new Set(ACTIVES.values())].length,
    candidateCount: 0,
    opportunities: [],
    best: null,
    signalAccepted: false,
    signalRejectedReason: "strategies_reset_waiting_new_rules",
    qualityPaused: false,
    qualityPausedMs: 0
  };
}

function m5FreshTick() {
  if (!connected) return;
  restorePendingOperationForActiveProfile();
  // v3.20.40: limpa operação M5 já encerrada que tenha sobrevivido no estado.
  if (String(operation?.status || "").toUpperCase() === "FINALIZED") {
    operation = null;
    saveState();
  }
  m5FreshResolveOperation();
  // Missing results remain pending and retry the exact candle interval.
  if (operation) recoverStuckOperation();
  if (operation) {
    const internal=operation.internalRecovery===true;
    latestScan={...(latestScan||{}),event:"scan",scannerId:"NEXUS-CLOUD-M5-TREND-20261020",timeframe:"M5",
      generatedAt:now(),monitored:Number(engines[activeEngineKey]?.lastCycleDiagnostics?.monitored||0),candidateCount:0,
      rejectionCounts:engines[activeEngineKey]?.lastCycleDiagnostics?.rejectionCounts||{},
      signalAccepted:false,signalRejectedReason:internal?"internal_validation":"waiting_previous_result",
      qualityPaused:false,qualityPausedMs:0};
    console.log("NEXUS ENGINE PROFILE CYCLE",JSON.stringify({profile:activeEngineKey,timeframe:"M5",
      monitored:latestScan.monitored,candidateCount:0,rejectionCounts:latestScan.rejectionCounts,
      reason:latestScan.signalRejectedReason,qualityPaused:false,qualityPausedMs:0}));
    return;
  }

  const boundary = m5FreshBoundary();
  if (boundary <= 0) return;

  // A disponibilidade de histórico acompanha o lookback do perfil: M5 OTC
  // precisa de 20 candles; M5 REGULAR mantém 40. Não misturar os mercados.
  const liveAssets = [...new Set(ACTIVES.values())].filter(asset=>
    (/-OTC$/i.test(asset)?"OTC":"REGULAR")===currentEnginePrefs().marketMode);
  const requiredCandles=activeEngineKey==="M5:OTC"?20:40;
  const readyAssets=liveAssets.filter(a=>(candlesM5[a]||[]).filter(c=>Number(c.to)<=boundary).length>=requiredCandles);
  if (!readyAssets.length) {
    latestScan = {
      event:'scan', scannerId:'NEXUS-CLOUD-M5-TREND-20261020', timeframe:'M5',
      generatedAt:now(),boundary,monitored:liveAssets.length,assetsWithHistory:0,requiredCandles,
      candidateCount:0,rejectionCounts:{insufficient_candles:liveAssets.length},
      qualityPaused:false,qualityPausedMs:0,signalAccepted:false,
      signalRejectedReason:'warming_m5_native_history',opportunities:[]
    };
    console.log("NEXUS ENGINE PROFILE CYCLE",JSON.stringify({profile:activeEngineKey,timeframe:"M5",
      monitored:liveAssets.length,assetsWithHistory:0,requiredCandles,candidateCount:0,
      rejectionCounts:latestScan.rejectionCounts,reason:"warming_m5_native_history",qualityPaused:false,qualityPausedMs:0}));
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
  if (!connected) return;

  restorePendingOperationForActiveProfile();
  updateG1Preview();

  resolveOperation();
  recoverStuckOperation();
  activateQueuedDirectIfFree();

  // Se o websocket aparenta conectado mas parou de entregar candles ao vivo,
  // força uma sessão nova em vez de deixar o NEXUS eternamente "online" sem dados.
  if (lastLiveCandleAt > 0 && now() - lastLiveCandleAt > FEED_STALE_MS) {
    forceIqReconnect("live_candle_feed_stale");
    return;
  }

  const boundary = currentStrategyBoundary();
  if (boundary <= 0) return;

  // v3.20.20: ACTIVES cresce durante a sessão quando a IQ anuncia novos ativos.
  // ASSETS é apenas o snapshot inicial e podia deixar o watchdog M5 sem rodar
  // mesmo com dezenas de pares dinâmicos já visíveis no Radar.
  const liveAssets = [...new Set(ACTIVES.values())];
  const assetsWithHistory = strategyTimeframe() === "M5"
    ? liveAssets.filter(a => (candlesM5[a] || []).length >= 40).length
    : liveAssets.filter(a => (candles[a] || []).length >= 40).length;
  if (assetsWithHistory <= 0) {
    latestScan={event:"scan",timeframe:strategyTimeframe(),generatedAt:now(),monitored:liveAssets.length,
      assetsWithHistory:0,candidateCount:0,rejectionCounts:{insufficient_candles:liveAssets.length},
      signalAccepted:false,signalRejectedReason:"waiting_history",qualityPaused:false,qualityPausedMs:0};
    console.log("NEXUS ENGINE PROFILE CYCLE",JSON.stringify({profile:activeEngineKey,timeframe:strategyTimeframe(),
      monitored:liveAssets.length,assetsWithHistory:0,candidateCount:0,rejectionCounts:latestScan.rejectionCounts,
      reason:"waiting_history",qualityPaused:false,qualityPausedMs:0}));
    return;
  }

  const scheduledEntryAt = nextTimedEntryAt(boundary);
  const scanLead = strategyTimeframe() === "M5" ? M5 : M1;
  const isPreparationMinute = scheduledEntryAt === Number(boundary) + scanLead;
  const slotStillPending = strategyTimeframe()==="M1"
    ? nextTimedEntryAt(Number(boundary)-M1)===Number(boundary) && Number(lastTimedEntryAt)!==Number(boundary)
    : isPreparationMinute && Number(lastTimedEntryAt)!==Number(scheduledEntryAt);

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
let lastHistoryReconcileAt = 0;
const m5PendingHistoryRequests = new Map();
const M5_HISTORY_RECOVERY_MAX_ATTEMPTS = 40;
const M5_HISTORY_RECOVERY_MAX_TOTAL_ATTEMPTS = M5_HISTORY_RECOVERY_MAX_ATTEMPTS + 12;
const M5_HISTORY_RECOVERY_WINDOW_MS = 120000;
function requestPendingHistory(row) {
  if (!row || !row.id) return false;
  const asset = String(row.asset || row.direct?.asset || "");
  const activeId = Number(ASSET_TO_ID.get(asset) ?? market[asset]?.activeId);
  if (!asset || !Number.isFinite(activeId) || !ws || ws.readyState !== WebSocket.OPEN) return false;
  const key = String(row.id);
  const state = m5PendingHistoryRequests.get(key) || {firstSeenAt:now(),lastRequestAt:0,attempts:0};
  // Busca novamente o candle ausente rapidamente; após 40 tentativas,
  // reduz a frequência até completar a janela segura de recuperação.
  if (Number(state.attempts || 0) >= M5_HISTORY_RECOVERY_MAX_TOTAL_ATTEMPTS) {
    m5PendingHistoryRequests.set(key,state);
    return false;
  }
  const retryInterval = Number(state.attempts || 0) >= M5_HISTORY_RECOVERY_MAX_ATTEMPTS ? 10000 : 1500;
  if (now() - state.lastRequestAt < retryInterval) {
    m5PendingHistoryRequests.set(key,state);
    return false;
  }
  const pendingStages = [["DIRECT",row.direct],["G1",row.g1]]
    .filter(([,stage]) => stage && String(stage.result || "PENDING").toUpperCase() === "PENDING")
    .filter(([,stage]) => {
      const entryAt = Number(stage.entryAt || 0);
      const tf = String(stage.timeframe || row.timeframe || row.profileKey || "M1").toUpperCase();
      const duration = (tf === "M5" || tf.startsWith("M5:")) ? M5 : M1;
      return entryAt > 0 && now() >= entryAt + duration + RESULT_SETTLE_DELAY_MS;
    });
  if (!pendingStages.length) return false;
  const target = pendingStages[0][1];
  const targetTf = String(target.timeframe || row.timeframe || row.profileKey || "").toUpperCase();
  const isM5 = targetTf === "M5" || targetTf.startsWith("M5:");
  const size = isM5 ? 300 : 60;
  send({
    name: "sendMessage",
    msg: {name:"get-candles",version:"2.0",body:{active_id:activeId,size,to:Math.floor(now()/1000),count:isM5?100:160}},
    request_id: `${isM5?"hist5":"hist"}-${activeId}-pending-reconcile-${key}-BATCH`
  });
  state.lastRequestAt = now();
  state.attempts = Number(state.attempts || 0) + 1;
  m5PendingHistoryRequests.set(key,state);
  return true;
}
function markUnrecoverablePendingHistoryRow(row) {
  if (!row?.id) return false;
  const id = String(row.id);
  const day = historyRowDateKey(row);
  // Falta de candle confirmado não autoriza apagar um sinal publicado nem
  // inventar WIN/LOSS. Mantém a linha visível como PENDING e encerra apenas
  // as tentativas automáticas para não bloquear o motor indefinidamente.
  row.awaitingData = true;
  row.status = "RESULT_TIMEOUT";
  row.reason = "result_data_unavailable_after_recovery_window";
  // Keep the retry counter: the row remains eligible for late candle recovery,
  // with a hard cap on additional broker-history requests.
  console.warn("NEXUS: resultado sem candle confirmado preservado como PENDING",id,day);
  return true;
}
function reconcileExpiredHistoryRows(onlyM5Regular = false) {
  const t = now();
  if (t - lastHistoryReconcileAt < 1000) return false;
  lastHistoryReconcileAt = t;

  const activeIds = new Set(Object.values(engines).flatMap(e=>[e.operation?.id,e.queuedDirect?.id]).filter(Boolean).map(String));

  let changed = false;
  for (const row of history) {
    if (!row?.id || activeIds.has(String(row.id))) continue;
    if (String(row.result || 'PENDING').toUpperCase() !== 'PENDING') continue;
    const wasTimedOut = row.status === 'RESULT_TIMEOUT' && row.awaitingData === true;
    const tf = [row.direct,row.g1].some(stage =>
      String(stage?.timeframe || '').toUpperCase() === 'M5' ||
      Number(stage?.settlementDurationMs || 0) >= M5
    ) || String(row.timeframe || '').toUpperCase() === 'M5' ||
      String(row.profileKey || '').toUpperCase().startsWith('M5:') ? 'M5' : 'M1';
    const duration = tf === 'M5' ? M5 : M1;
    const store = tf === 'M5' ? candlesM5 : candles;
    const asset = row.asset || row.direct?.asset;
    const rows = store[asset] || [];
    requestPendingHistory(row);
    const recovery = m5PendingHistoryRequests.get(String(row.id));
    const unresolvedStages=[row.direct,row.g1].filter(stage=>stage&&String(stage.result||'PENDING').toUpperCase()==='PENDING');
    const recoveryWindowExpired=unresolvedStages.length>0&&unresolvedStages.every(stage=>{
      const entryAt=Number(stage.entryAt||0);
      const expiryAt=Number(stage.expiryAt||(entryAt+duration));
      return entryAt>0&&t>=expiryAt+M5_HISTORY_RECOVERY_WINDOW_MS;
    });
    // Se o DIRECT já foi LOSS e a operação foi abandonada antes de criar o
    // estágio G1, a linha WAIT_G1 também tem prazo; não fica órfã para sempre.
    const waitingForG1WithoutStage=String(row.recoveryMode||'').toUpperCase()==='G1'
      &&String(row.direct?.result||'').toUpperCase()==='LOSS'&&!row.g1;
    const directExpiry=Number(row.direct?.expiryAt||(Number(row.direct?.entryAt||0)+duration));
    const abandonedG1Expired=waitingForG1WithoutStage&&directExpiry>0
      &&t>=directExpiry+M5_HISTORY_RECOVERY_WINDOW_MS;
    // A janela encerra a espera rápida, não a possibilidade de recuperar um
    // candle que chegue atrasado. Linhas já marcadas RESULT_TIMEOUT continuam
    // sendo verificadas com os candles disponíveis, sem prolongar tentativas sem limite.
    if (!asset || !rows.length) {
      if ((recoveryWindowExpired || abandonedG1Expired) && !wasTimedOut) {
        markUnrecoverablePendingHistoryRow(row);
        archiveHistoryRecord(row);
        changed = true;
      }
      continue;
    }

    const settleStage = (stage) => {
      if (!stage || String(stage.result || 'PENDING').toUpperCase() !== 'PENDING') return false;
      const entryAt = Number(stage.entryAt || 0);
      const expiryAt = Number(stage.expiryAt || (entryAt + duration));
      if (!entryAt || t < expiryAt + RESULT_SETTLE_DELAY_MS) return false;
      const out = rows.find(c => Number(c.from) === entryAt);
      if (!out) return false;
      stage.timeframe = tf;
      stage.settlementDurationMs = duration;
      stage.expiryAt = expiryAt;
      const confirmed = confirmedStagePrices({...stage,timeframe:tf,settlementDurationMs:duration,asset,expiryAt});
      if (!confirmed) return false;
      const {entry,exit} = confirmed;
      stage.entryPrice = entry;
      stage.referencePrice = entry;
      stage.exitPrice = exit;
      stage.finalPrice = exit;
      stage.priceDelta = exit - entry;
      stage.result = tradeResult(stage.direction, entry, exit);
      stage.resultTimestamp = expiryAt;
      stage.resultRule = `${tf}_IQ_NATIVE_ENTRY_OPEN_VS_CONFIRMED_EXPIRY_CLOSE`;
      return true;
    };

    let rowChanged = false;
    rowChanged = settleStage(row.direct) || rowChanged;
    rowChanged = settleStage(row.g1) || rowChanged;
    // G2 is unsupported and is deliberately excluded from settlement.

    const d = String(row.direct?.result || '').toUpperCase();
    const g1 = String(row.g1?.result || '').toUpperCase();
    const g2 = '';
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
      row.reason = null;
      row.finalizedAt = Math.max(
        Number(row.g1?.resultTimestamp || 0),
        Number(row.direct?.resultTimestamp || 0),
        t
      );
      rowChanged = true;
    } else if ((recoveryWindowExpired || abandonedG1Expired) && !wasTimedOut) {
      rowChanged = markUnrecoverablePendingHistoryRow(row) || rowChanged;
    }

    if (rowChanged) {
      archiveHistoryRecord(row);
      if (String(row.result || 'PENDING').toUpperCase() !== 'PENDING') m5PendingHistoryRequests.delete(String(row.id));
      changed = true;
    }
  }

  // Resultados sem candles confirmados permanecem PENDING no histórico.
  // A recuperação continua com intervalo reduzido após as primeiras tentativas;
  // ausência temporária de dados nunca apaga o registro nem inventa resultado.

  if (changed) saveState();
  return changed;
}

function runSignalSchedulerTick() {
  const tf = strategyTimeframe() === "M5" ? "M5" : "M1";
  const mode = String(activeEngineKey || "").endsWith(":OTC") ? "OTC" : "REGULAR";
  const state = engines[activeEngineKey];
  if (!state) return;
  if (!operation && !queuedDirect && state.recoveryPublicationBlocked === true) {
    state.recoveryPublicationBlocked = false;
    state.postLossValidationPending = false;
    recoveryPublicationBlocked = false;
    saveState();
  }
  if (tf === "M1" || tf === "M5") resolveRecoveryTests();
  const t = now(), step = SignalScheduler.cadenceStep(tf);
  const lead = SignalScheduler.minimumPublicationLeadMs(tf);
  const cycle = tf === "M5" ? 10 * M1 : 2 * M1;
  if (operation || queuedDirect) {
    // Tempo com operação ativa não conta como ausência de oportunidade.
    // Evita que o fallback de qualidade seja ativado artificialmente após a liquidação.
    state.schedulerQualityWaitSince = 0;
    if (tf === "M1" && mode === "OTC" && t - Number(state.lastSchedulerDiagnosticAt || 0) >= 60000) {
      state.lastSchedulerDiagnosticAt = t;
      console.log("NEXUS M1 OTC SCAN WAITING ACTIVE OPERATION", JSON.stringify({
        profile:activeEngineKey,
        operationId:operation?.id || queuedDirect?.id || null,
        status:operation?.status || queuedDirect?.status || null,
        awaitingData:operation?.awaitingData === true,
        internalRecovery:operation?.internalRecovery === true || queuedDirect?.internalRecovery === true,
        recoveryPublicationBlocked:state.recoveryPublicationBlocked === true
      }));
    }
    latestScan = {...(latestScan || {}),event:"scan",scannerId:"NEXUS-SCHEDULER-V1",timeframe:tf,generatedAt:t,
      opportunities:[],best:null,signalAccepted:false,
      signalRejectedReason:state.recoveryPublicationBlocked ? "protection_pause" : "waiting_previous_result",
      protectionPauseActive:state.recoveryPublicationBlocked === true};
    state.latestScan = latestScan;
    return;
  }
  let target = Number(state.schedulerNextEntryAt || state.schedulerEntryAt || 0);
  if (!target) target = tf === "M1" ? SignalScheduler.nextM1EntryAt(t) : SignalScheduler.nextM5EntryAt(t, 0);
  while (target - lead < t || (mode === "REGULAR" && !SignalScheduler.marketWindow(target, cycle))) target += step;
  state.schedulerEntryAt = target;
  state.schedulerNextEntryAt = 0;
  if (t < target - lead - 10000) {
    if (tf === "M1" && mode === "OTC" && t - Number(state.lastSchedulerDiagnosticAt || 0) >= 60000) {
      state.lastSchedulerDiagnosticAt = t;
      console.log("NEXUS M1 OTC SCHEDULER WAIT", JSON.stringify({
        profile:activeEngineKey,now:t,entryAt:target,minimumLeadMs:lead,
        waitMs:Math.max(0,target-lead-10000-t),
        operationId:operation?.id || null,queuedDirectId:queuedDirect?.id || null
      }));
    }
    latestScan = {event:"scan",scannerId:"NEXUS-SCHEDULER-V1",timeframe:tf,generatedAt:t,entryAt:target,
      monitored:0,candidateCount:0,opportunities:[],best:null,signalAccepted:false,
      signalRejectedReason:state.recoveryPublicationBlocked ? "protection_pause" : "waiting_publication_window",
      protectionPauseActive:state.recoveryPublicationBlocked === true};
    state.latestScan = latestScan;
    return;
  }
  const pairs = [...new Set(ACTIVES.values())].filter(asset => mode === "OTC" ? /-OTC$/i.test(asset) : !/-OTC$/i.test(asset));
  if (!pairs.length) {
    if (tf === "M1" && mode === "OTC") console.warn("NEXUS M1 OTC SCHEDULER NO_PAIRS", JSON.stringify({activeIds:ACTIVES.size}));
    return;
  }
  if (tf === "M1" || tf === "M5") scheduleRecoveryTests(Math.floor(t/(tf === "M5" ? M5 : M1))*(tf === "M5" ? M5 : M1),target);

  let candidate = null;
  const sampleSize = 260;
  let analysisDiagnostics = { monitored:pairs.length, assetsWithHistory:0, analyzed:0, rejectionCounts:{} };
  const firstPair = SignalScheduler.selectRotatingPair(state,pairs);
  const firstIndex = Math.max(0,pairs.indexOf(firstPair));
  const orderedPairs = [...pairs.slice(firstIndex),...pairs.slice(0,firstIndex)];
  const candleStore = tf === "M5" ? candlesM5 : candles;
  const analysisBoundary = Math.floor(t / (tf === "M5" ? 5 * M1 : M1)) * (tf === "M5" ? 5 * M1 : M1);
  const qualityWaitSince = Number(state.schedulerQualityWaitSince || 0);
  const qualityWaitMs = qualityWaitSince > 0 ? Math.max(0,t-qualityWaitSince) : 0;
  // Fallback gradual: M1 após 3 ciclos sem candidato; M5 somente OTC após 3 ciclos.
  // M5 Mercado permanece intocado.
  const relaxed = (tf === "M1" && qualityWaitMs >= 12 * M1) ||
    (tf === "M5" && mode === "OTC" && qualityWaitMs >= 15 * M1);
  const evaluated = [];
  for (const asset of orderedPairs) {
    if (pairIsQuarantined(asset)) {
      analysisDiagnostics.rejectionCounts.pair_quarantine = Number(analysisDiagnostics.rejectionCounts.pair_quarantine || 0)+1;
      continue;
    }
    const meta=market[asset];
    if (!meta || !marketUsable(asset)) {
      analysisDiagnostics.rejectionCounts.market_unavailable = Number(analysisDiagnostics.rejectionCounts.market_unavailable || 0)+1;
      continue;
    }
    const rows=candleStore[asset]||[];
    const confirmedRows=rows.filter(c=>Number(c.to)<=analysisBoundary);
    const last=confirmedRows.at(-1);
    if(!last||analysisBoundary-Number(last.to)>(tf==="M5"?M5:M1)){
      analysisDiagnostics.rejectionCounts.stale_feed=Number(analysisDiagnostics.rejectionCounts.stale_feed||0)+1;
      continue;
    }
    const payout=knownPayout(meta);
    if(mode==="OTC"&&payout!==null&&payout<MIN_PAYOUT){
      analysisDiagnostics.rejectionCounts.payout_below_minimum=Number(analysisDiagnostics.rejectionCounts.payout_below_minimum||0)+1;
      continue;
    }
    // M1 e M5 usam análise técnica completa com candles confirmados.
    // M1 confirma a direção também no M5 agregado; OTC recebe pisos próprios
    // de volatilidade/estrutura. M5 Mercado mantém exatamente seu filtro atual.
    const requiredCandles=80;
    const activePostLossDirections = tf === "M1" && mode === "OTC"
      ? Object.entries(state.postLossQuality || {})
          .filter(([key,quality]) => key.startsWith(`${String(asset).toUpperCase()}|`) && quality?.active === true)
          .map(([key]) => key.split("|")[1])
      : [];
    const result=tf==="M5"
      ? SignalScheduler.analyzeM5Candles(rows,analysisBoundary,{
          isOtc:/-OTC$/i.test(asset),confirmationRows:candles[asset]||[],
          postLossProtection:state.postLossMode === true,relaxed
        })
      : SignalScheduler.analyzeM1Candles(rows,analysisBoundary,{
          isOtc:/-OTC$/i.test(asset),confirmationRows:candles[asset]||[],
          postLossProtection:state.postLossMode === true,postLossDirections:activePostLossDirections,relaxed
        });
    if(result.sample>=requiredCandles)analysisDiagnostics.assetsWithHistory++;
    analysisDiagnostics.analyzed++;
    // O analisador já aplica os pisos por timeframe/mercado; não impor um
    // segundo corte fixo 85 que anulava o fallback controlado do M5 OTC.
    if(result.candidate)evaluated.push({asset,...result.candidate,
      analysisScore:result.score,analysisRank:Number(result.candidate.qualityScore||result.score||0),
      analysisAlignment:result.alignment,payout});
    else {
      const reason=result.reason||"no_candidate";
      analysisDiagnostics.rejectionCounts[reason]=Number(analysisDiagnostics.rejectionCounts[reason]||0)+1;
    }
  }
  evaluated.sort((a,b)=>Number(b.analysisRank||b.analysisScore||0)-Number(a.analysisRank||a.analysisScore||0));
  const best = evaluated[0];
  const invertDirection = mode === "OTC" && Number(state.invertNextDirectionCount || 0) > 0;
  if (best) {
    const analyzedDirection = String(best.direction || "").toUpperCase();
    const publishedDirection = invertDirection
      ? (analyzedDirection === "PUT" ? "CALL" : analyzedDirection === "CALL" ? "PUT" : analyzedDirection)
      : analyzedDirection;
    candidate = { ...best, direction:publishedDirection, directionInvertedAfterLoss:invertDirection,
      isOtc:mode === "OTC", payout:best.payout ?? null, timeframe:tf,schedulerGenerated:true };
  }
  if (!candidate) {
    if(!Number(state.schedulerQualityWaitSince))state.schedulerQualityWaitSince=t;
    latestScan = {event:"scan",scannerId:tf === "M5" ? "NEXUS-M5-HISTORICAL-ANALYSIS" : "NEXUS-M1-HISTORICAL-ANALYSIS",
      timeframe:tf,generatedAt:t,entryAt:target,monitored:pairs.length,
      assetsWithHistory:analysisDiagnostics.assetsWithHistory,requiredCandles:80,candidateCount:0,opportunities:[],best:null,
      signalAccepted:false,rejectionCounts:analysisDiagnostics.rejectionCounts,
      signalRejectedReason:analysisDiagnostics.assetsWithHistory ? "analysis_no_valid_candidate_after_filters" : "warming_confirmed_candle_history",
      relaxed,qualityWaitMs,postLossMode:state.postLossMode === true,
      protectionPauseActive:state.recoveryPublicationBlocked === true};
    state.latestScan = latestScan;
    if (tf === "M1" && mode === "OTC" && t - Number(state.lastSchedulerDiagnosticAt || 0) >= 60000) {
      state.lastSchedulerDiagnosticAt = t;
      console.log("NEXUS M1 OTC SCAN DIAGNOSTIC", JSON.stringify({
        profile:activeEngineKey,monitored:pairs.length,
        assetsWithHistory:analysisDiagnostics.assetsWithHistory,
        analyzed:analysisDiagnostics.analyzed,requiredCandles:80,
        rejectionCounts:analysisDiagnostics.rejectionCounts,
        reason:latestScan.signalRejectedReason,
        postLossMode:state.postLossMode === true,relaxed,qualityWaitMs,
        inversionRemaining:Number(state.invertNextDirectionCount || 0)
      }));
    }
    return;
  }
  state.schedulerQualityWaitSince=0;
  const scan = {event:"scan",scannerId:tf === "M5" ? "NEXUS-M5-HISTORICAL-FILTERS-28NOV" : "NEXUS-M1-HISTORICAL-FILTERS-28NOV",
    timeframe:tf,generatedAt:t,entryAt:target,opportunities:[],best:null};
  const started = startDirect(scan,candidate,{schedulerGenerated:true});
  if (started) {
    if (invertDirection) {
      state.invertNextDirectionCount = Math.max(0,Number(state.invertNextDirectionCount || 0)-1);
      console.log("NEXUS OTC SIGNAL DIRECTION INVERTED",JSON.stringify({profile:activeEngineKey,timeframe:tf,asset:candidate.asset,analyzedDirection:best.direction,publishedDirection:candidate.direction,remainingInversions:state.invertNextDirectionCount,entryAt:target}));
    }
    state.schedulerLastEntryAt = target;
    state.schedulerEntryAt = target;
    latestScan = {event:"scan",scannerId:"NEXUS-SCHEDULER-V1",timeframe:tf,generatedAt:t,entryAt:target,
      monitored:pairs.length,regularMonitored:mode === "REGULAR" ? pairs.length : 0,otcMonitored:mode === "OTC" ? pairs.length : 0,
      candidateCount:state.recoveryPublicationBlocked ? 0 : 1,
      opportunities:state.recoveryPublicationBlocked ? [] : [candidate],best:state.recoveryPublicationBlocked ? null : candidate,
      signalAccepted:!state.recoveryPublicationBlocked,
      signalRejectedReason:state.recoveryPublicationBlocked ? "protection_pause" : null,
      protectionPauseActive:state.recoveryPublicationBlocked === true};
    saveState();
  }
}

function scanWatchdogTick() {
  if (!connected) return;

  // A IQ feed é compartilhada por todos os motores. Antes, a detecção de
  // candles congelados ficava apenas no caminho M1 (scanEngineTick), então
  // uma sessão M5 podia permanecer "online" sem dados e bloquear todos os
  // perfis que dependem do mesmo WebSocket. Supervisione a conexão aqui,
  // antes de iterar M1/M5, e reconecte sem tocar nas estratégias/operações.
  const healthNow = now();
  const staleFeeds = [];
  for (const tf of ["M1", "M5"]) {
    const limit = tf === "M1" ? FEED_STALE_M1_MS : FEED_STALE_M5_MS;
    for (const marketType of ["OTC", "REGULAR"]) {
      const feed = liveFeedHealth[tf][marketType];
      if (feed.at > 0 && healthNow - feed.at > limit) {
        staleFeeds.push(`${tf}_${marketType}:${Math.round((healthNow-feed.at)/1000)}s`);
      }
    }
  }
  if (lastFeedHealthLogAt === 0 || healthNow - lastFeedHealthLogAt >= 60000) {
    lastFeedHealthLogAt = healthNow;
    console.log("NEXUS IQ FEED HEALTH", JSON.stringify({
      connected,
      lastAnyCandleAgeSec: lastLiveCandleAt ? Math.round((healthNow-lastLiveCandleAt)/1000) : null,
      feeds: Object.fromEntries(["M1","M5"].map(tf=>[tf,Object.fromEntries(["OTC","REGULAR"].map(m=>[m,{
        ageSec:liveFeedHealth[tf][m].at?Math.round((healthNow-liveFeedHealth[tf][m].at)/1000):null,
        received:liveFeedHealth[tf][m].count
      }]))])),
      activeIds: ACTIVES.size,
      pending: operation ? {id:operation.id,status:operation.status,asset:operation.asset,awaitingData:!!operation.awaitingData} : null
    }));
  }
  if (staleFeeds.length) {
    const reconnectFeeds = [];
    for (const item of staleFeeds) {
      const match = item.match(/^(M1|M5)_(OTC|REGULAR):/);
      if (!match) continue;
      const [,tf,marketType] = match;
      const recovery = feedRecovery[tf][marketType];
      if (recovery.attempts >= 2 && healthNow - recovery.lastAt >= 30000) {
        reconnectFeeds.push(item);
        continue;      }
      if (healthNow - recovery.lastAt < 30000) continue;
      recovery.lastAt = healthNow;
      recovery.attempts += 1;
      resubscribeMarketFeed(tf,marketType);
      console.warn("NEXUS IQ FEED • reassinatura isolada",JSON.stringify({
        timeframe:tf,market:marketType,attempt:recovery.attempts,stale:item
      }));
    }
    // Um perfil isolado pode ficar sem candles enquanto os demais continuam
    // vivos (mercado fechado/sem ativos elegíveis). Reassinar esse perfil é
    // suficiente; não derrubar o WebSocket compartilhado por uma única lacuna.
    // A reconexão global fica reservada ao caso em que TODOS os feeds e o fluxo
    // compartilhado estejam sem candles, verificado abaixo.
    if (reconnectFeeds.length === 4 && lastLiveCandleAt > 0 &&
        healthNow - lastLiveCandleAt > FEED_STALE_MS) {
      forceIqReconnect("all_market_timeframe_feeds_stale:" + reconnectFeeds.join(","));
    }
    return;
  }
  if (lastLiveCandleAt > 0 && healthNow - lastLiveCandleAt > FEED_STALE_MS) {
    forceIqReconnect("shared_live_candle_feed_stale");
    return;
  }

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
        if (key === "M1:OTC" && tickAt - Number(state.lastWatchdogDiagnosticAt || 0) >= 60000) {
          state.lastWatchdogDiagnosticAt = tickAt;
          console.log("NEXUS M1 OTC WATCHDOG TICK", JSON.stringify({
            profile:key,operationId:operation?.id || null,
            queuedDirectId:queuedDirect?.id || null,
            lastScanAt:Number(state.lastScanAt || 0),
            latestScanAt:Number(state.latestScan?.generatedAt || 0),
            recoveryPublicationBlocked:state.recoveryPublicationBlocked === true
          }));
        }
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

      runSignalSchedulerTick();
    } catch (e) {
      console.error(`NEXUS ${key} watchdog:`, e.message);
    } finally {
      syncActiveEngine();
    }
  }
  leaveEngine();
}
function tickConfirmedSettlement() {
  if (!connected) return;
  forEachEngineContext(tf => {
    if (!operation) return;
    const stage=operation.status==='MG1'?operation.g1:operation.direct;
    if (!stage || now()<Number(stage.expiryAt)) return;
    if (tf === "M5") {
      // M5 também precisa executar o caminho de recuperação/timeout quando a
      // vela exata de liquidação não chega. Sem isso, um DIRECT/G1 podia ficar
      // ativo indefinidamente e bloquear o perfil M5 Mercado ou OTC.
      const resolved = m5FreshResolveOperation();
      if (!resolved && operation) recoverStuckOperation();
    } else {
      const resolved=resolveOperation();
      if(!resolved&&operation)recoverStuckOperation();
    }
  });
}
function startScanWatchdog() {
  clearInterval(scanWatchdog);
  clearInterval(settlementTimer);
  settlementTimer=setInterval(()=>{try{tickConfirmedSettlement();}catch(e){console.error("NEXUS settlement:",e.message);}},200);
  scanWatchdog = setInterval(scanWatchdogTick, SCAN_WATCHDOG_INTERVAL_MS);
  setTimeout(scanWatchdogTick, 700);
}

function parseReportedPayout(value) {
  if (value === null || value === undefined || typeof value === "boolean" || String(value).trim() === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return n <= 1 ? Math.round(n * 100) : Math.round(n);
}

function payoutFromCommission(value) {
  if (value === null || value === undefined || typeof value === "boolean" || String(value).trim() === "") return null;
  let c = Number(value);
  if (!Number.isFinite(c) || c < 0 || c > 100) return null;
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

  // Read-only comparison against the SDK catalogue; never changes execution state.
  send({name:'sendMessage',msg:{name:'binary-options.get-initialization-data',version:'3.0',body:{}},request_id:'nexus-audit-sdk'});
  send({name:'sendMessage',msg:{name:'digital-option-instruments.get-underlying-list',version:'3.0',body:{filter_suspended:false}},request_id:'nexus-audit-digital'});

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

  // O feed de 1 segundo é assinado sob demanda apenas para ativos com
  // operação ativa/na fila. Assinar os 48 ativos simultaneamente sobrecarregava
  // o websocket da IQ e entregava candles antigos em lotes de ~15s.
  // H1 Reteste foi removido: não solicitar histórico dedicado.
}

function resubscribeMarketFeed(timeframe, marketType) {
  if (!connected) return 0;
  const tf = String(timeframe).toUpperCase() === "M5" ? "M5" : "M1";
  const market = String(marketType).toUpperCase() === "OTC" ? "OTC" : "REGULAR";
  const size = tf === "M5" ? 300 : 60;
  const count = tf === "M5" ? 260 : 360;
  let subscribed = 0;
  for (const [activeId, asset] of ACTIVES.entries()) {
    const assetMarket = /-OTC$/i.test(String(asset)) ? "OTC" : "REGULAR";
    if (assetMarket !== market) continue;
    send({
      name:"subscribeMessage",
      msg:{name:"candle-generated",params:{routingFilters:{active_id:Number(activeId),size}}},
      request_id:"resub-"+tf.toLowerCase()+"-"+activeId+"-"+now()
    });
    // O feed de 1s é compartilhado pelos quatro motores e já foi inscrito
    // uma vez em subscribeActive(). Reassinar aqui (M1 e M5 separadamente)
    // multiplicava assinaturas do mesmo ativo e aumentava carga/duplicidade.
    send({
      name:"sendMessage",
      msg:{name:"get-candles",version:"2.0",body:{active_id:Number(activeId),size,to:Math.floor(now()/1000),count}},
      request_id:(tf==="M5"?"hist5-":"hist-")+activeId+"-"+String(asset).replace("/", "")+"-resub-"+now()
    });
    subscribed++;
  }
  return subscribed;
}

function subscribeMarket() {
  for (const [activeId, asset] of ACTIVES.entries()) {
    subscribeActive(activeId, asset);
  }
}

const iq1sSubscribedAssets = new Set();
const iq1sRoutingDiagnostics = new Map();
function ensureIqOneSecondSubscription(asset) {
  const activeId = Number(ASSET_TO_ID.get(asset) ?? market[asset]?.activeId);
  if (!asset || !Number.isFinite(activeId) || activeId <= 0 ||
      !ws || ws.readyState !== WebSocket.OPEN) return false;
  if (iq1sSubscribedAssets.has(activeId)) return true;
  send({
    name:"subscribeMessage",
    msg:{name:"candle-generated",params:{routingFilters:{active_id:activeId,size:1}}},
    request_id:"sub-1s-active-"+activeId
  });
  iq1sSubscribedAssets.add(activeId);
  console.log("NEXUS IQ 1S ACTIVE ASSET SUBSCRIBED",JSON.stringify({asset,activeId,at:now()}));
  return true;
}
function releaseIqOneSecondSubscriptionIfIdle(asset) {
  if (!asset) return false;
  const activeId = Number(ASSET_TO_ID.get(asset) ?? market[asset]?.activeId);
  if (!Number.isFinite(activeId) || activeId <= 0 || !iq1sSubscribedAssets.has(activeId)) return false;
  const inUse = Object.values(engines).some(profile => {
    const op = profile?.operation;
    const queued = profile?.queuedDirect;
    return (op && op.asset === asset && op.status !== "FINALIZED") ||
      (queued && queued.asset === asset);
  });
  if (inUse) return false;
  send({
    name:"unsubscribeMessage",
    msg:{name:"candle-generated",params:{routingFilters:{active_id:activeId,size:1}}},
    request_id:"unsub-1s-idle-"+activeId
  });
  iq1sSubscribedAssets.delete(activeId);
  console.log("NEXUS IQ 1S ACTIVE ASSET UNSUBSCRIBED",JSON.stringify({asset,activeId,at:now()}));
  return true;
}
function resubscribePendingIqOneSecondAssets() {
  iq1sSubscribedAssets.clear();
  const assets = new Set();
  for (const profile of Object.values(engines)) {
    const op = profile?.operation;
    const queued = profile?.queuedDirect;
    if (op?.asset && op.status !== "FINALIZED") assets.add(op.asset);
    if (queued?.asset) assets.add(queued.asset);
  }
  for (const asset of assets) ensureIqOneSecondSubscription(asset);
  return assets.size;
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

  for (const [instrumentType] of sources) resetProductListing(instrumentType);

  for (const [instrumentType, source] of sources) {
    for (const [idRaw, a] of Object.entries(source)) {
      const activeId = Number(idRaw);
      const asset = iqCodeToAsset(a?.name || a?.description || a?.ticker);
      if (!asset) continue;

      const changed = registerActive(activeId, asset);
      if (changed) subscribeActive(activeId, asset);

      const product = ensureProductState(asset, instrumentType);
      if (!product) continue;

      const enabled = a?.enabled !== false && a?.is_enabled !== false;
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
        availabilitySource:{enabled,suspended,scheduleOpen,commission:commission ?? null},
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
    const enabled = row?.enabled !== false && row?.is_enabled !== false && row?.is_suspended !== true;
    Object.assign(product,{
      listedNow:true,
      listedAt:now(),
      open:enabled && (scheduleOpen === null ? true : scheduleOpen),
      availabilitySource:{enabled,suspended:row?.is_suspended === true,scheduleOpen},
      schedule,
      metaUpdatedAt:now()
    });
    const rawPayout = row?.payout ?? row?.profit ?? row?.profit_percent;
    const payout = parseReportedPayout(rawPayout);
    if (payout !== null) {
      product.payout = payout;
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
      payout=parseReportedPayout(row?.profit);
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
    const enabled=row?.enabled !== false && row?.is_enabled !== false && row?.is_suspended !== true;
    Object.assign(product,{
      listedNow:true,
      listedAt:now(),
      open:enabled && (scheduleOpen === null ? true : scheduleOpen),
      availabilitySource:{enabled,suspended:row?.is_suspended === true,scheduleOpen},
      schedule,
      metaUpdatedAt:now()
    });
    const rawPayout=row?.payout ?? row?.profit ?? row?.profit_percent;
    const payout=parseReportedPayout(rawPayout);
    if(payout!==null){
      product.payout=payout;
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
      }    }
  }
  refreshMarketAggregate(asset);
}

// H1 Reteste possui estratégias independentes M1 e M5 em Mercado/OTC. Para FX REGULAR,
// o feed nativo continua sendo autoridade quando o catálogo
// não representa o par; catálogo parcial não pode bloquear candles M1/M5 vivos.
function priceActionTradeability(asset,timeframe="M1") {
  const m=market[asset],tf=String(timeframe||"M1").toUpperCase()==="M5"?"M5":"M1";
  const activeId=Number(m?.activeId??ASSET_TO_ID.get(asset));
  if(!m || !Number.isFinite(activeId) || !(tf==="M5"?m5MarketIsFresh(asset):marketIsFresh(asset)))
    return {available:false,payout:null,reason:"feed_or_active_id_missing"};
  const products=Object.values(m.products||{});
  const available=products.filter(p=>productTradeableNow(p,{timeframe:tf}));
  if(available.length){
    const best=available.slice().sort(compareIqProducts)[0];
    return {available:true,payout:knownPayout(best),source:best.instrumentType};
  }
  const isOtc=Boolean(m.isOtc)||/-OTC$/i.test(String(asset));
  if(!isOtc){
    const scheduleNow=scheduleWindowOpen(m,now());
    const allExplicitlyBlocked=products.length>0&&products.every(p=>
      p?.availabilitySource?.suspended===true||p?.availabilitySource?.enabled===false);
    if(!allExplicitlyBlocked&&scheduleNow!==false)
      return {available:true,payout:knownPayout(m),source:"regular-live-feed"};
  }
  return {available:false,payout:null,reason:"no_tradeable_product"};
}

// H1 Reteste removido. Compatibilidade temporária para rotas antigas já
// desativadas: nenhuma estratégia, operação, histórico ou sinal é produzido.
const candlesH1 = {};
const priceAction = {
  tick(){}, ingest(){}, ingestHistory(){}, markPublished(){}, setHistoryProgress(){}, persistCandles(){},
  snapshot(timeframe="M1",market="REGULAR"){
    return {operation:null,history:[],hiddenIds:[],historyProgress:{},profiles:{},
      stores:{M1:{},M5:{}},radar:{engine:"DISABLED",timeframe,marketMode:market,
      monitored:0,candidateCount:0,opportunities:[],best:null,signalAccepted:false,
      signalRejectedReason:"H1_RETEST_REMOVED"}};
  },
  get profiles(){return {};},
  get stores(){return {M1:{},M5:{}};}
};
function requestPaCandles(activeId,size,to,count) {
  send({name:'sendMessage',msg:{name:'get-candles',version:'2.0',body:{active_id:activeId,size,to:Math.floor(to/1000),count}},request_id:`pa-${size}-${activeId}-${to}`});
}
let paLastMinute=0,paLastHour=0,paLastRetry=0;
const priceActionPushSent=new Set();
async function sendPriceActionWebPush(op){
  captureRadarSignalRecipients(op.id,op.timeframe,"PRICE_ACTION",op.market);
  const title="NEXUS • H1 RETESTE";
  const body=op.asset+" • "+op.timeframe+" • "+op.direction+" • "+nexusEntryTime(op.entryAt);
  const deliveries=[];
  for(const [uid,record] of Object.entries(webPushTokens)){
    const prefs=getUserPrefs(uid);
    if(prefs.notifications===false||prefs.marketMode!=="PRICE_ACTION"||
      String(prefs.timeframe).toUpperCase()!==String(op.timeframe).toUpperCase()||
      String(prefs.priceActionMarket).toUpperCase()!==String(op.market).toUpperCase())continue;
    for(const token of Array.isArray(record?.tokens)?record.tokens:[]){
      deliveries.push(sendFcmTokenMessage(token,{title,body},{kind:"ENTRY",engine:"PRICE_ACTION",asset:op.asset,
        direction:op.direction,timeframe:op.timeframe,marketMode:"PRICE_ACTION",priceActionMarket:op.market,
        profileKey:op.profileKey,entryAt:op.entryAt,detected_at:op.detected_at,entry_time:op.entry_time,
        sent_at:op.sent_at,delay_seconds:op.delay_seconds,title,body})
        .catch(err=>{console.error("NEXUS H1 RETEST PUSH:",String(err?.message||err).slice(0,240));return false;}));
    }
  }
  const results=await Promise.all(deliveries);
  console.log("NEXUS H1 RETEST PUSH DISPATCH",JSON.stringify({id:op.id,detected_at:op.detected_at,
    entry_time:op.entry_time,sent_at:op.sent_at,delay_seconds:op.delay_seconds,parallel:true,
    deliveries:deliveries.length,sent:results.filter(Boolean).length}));
}
function publishPriceActionEntries(){
  for(const profile of Object.values(priceAction.profiles||{})){
    const op=profile.operation;
    // Defesa adicional: valida o relógio imediatamente antes de Bot/PWA.
    if(profile.validationRequired===true || profile.queuedOperation?.internalValidation===true ||
       !op || op.internalValidation===true || op.internalRecovery===true || op.signal_sent===true || priceActionPushSent.has(op.id))continue;
    const sentAt=now(),entryTime=Number(op.entry_time??op.entryAt),detectedAt=Number(op.detected_at??entryTime);
    const expectedDetection=String(op.timeframe).toUpperCase()==="M5"?entryTime-2*M1:entryTime;
    const delayMs=Math.abs(sentAt-expectedDetection),tolerance=String(op.timeframe).toUpperCase()==="M5"?SIGNAL_SEND_TOLERANCE_M5_MS:SIGNAL_SEND_TOLERANCE_M1_MS;
    if(!entryTime||detectedAt!==expectedDetection||delayMs>tolerance){
      priceActionPushSent.add(op.id);
      profile.operation=null;
      profile.history=profile.history.filter(row=>String(row?.id||"")!==String(op.id));
      profile.latestScan={...(profile.latestScan||{}),opportunities:[],best:null,signalAccepted:false,
        signalRejectedReason:"late_signal_before_dispatch"};
      console.warn("NEXUS H1 RETEST descartado: atrasado "+Math.max(0,delayMs/1000).toFixed(3)+" segundos",JSON.stringify({
        id:op.id,asset:op.asset,detected_at:detectedAt,entry_time:entryTime,checked_at:sentAt,
        delay_seconds:Number((delayMs/1000).toFixed(3)),tolerance_ms:tolerance,reason:"late_before_dispatch"
      }));
      continue;
    }
    op.sent_at=sentAt;op.delay_seconds=Number((delayMs/1000).toFixed(3));
    if(op.direct){op.direct.sent_at=sentAt;op.direct.delay_seconds=op.delay_seconds;}
    priceAction.markPublished(op.id,sentAt,op.delay_seconds);
    priceActionPushSent.add(op.id);
    const profileKey="PRICE_ACTION:"+op.timeframe+":"+op.market;
    console.log("NEXUS H1 RETEST TIMING",JSON.stringify({id:op.id,profile:profileKey,asset:op.asset,
      detected_at:detectedAt,entry_time:entryTime,sent_at:sentAt,delay_seconds:op.delay_seconds,
      broker_clock_skew_ms:delayMs,clock_source:"server_utc_epoch_ms"}));
    void botRelay.entry({stage:"ENTRY",asset:op.asset,direction:op.direction,entryAt:op.entryAt,
      timeframe:op.timeframe,marketMode:op.market,profileKey,internalRecovery:false,
      detected_at:op.detected_at,entry_time:op.entry_time,sent_at:op.sent_at,delay_seconds:op.delay_seconds});
    void sendPriceActionWebPush(op);
    console.log("NEXUS H1 RETEST SIGNAL",JSON.stringify({profile:profileKey,asset:op.asset,direction:op.direction,
      detected_at:op.detected_at,entry_time:op.entry_time,sent_at:op.sent_at,delay_seconds:op.delay_seconds}));
  }
}
const paHistoryPages=new Map();
const paSettlementRequests=new Map();
function updatePaHistoryProgress(){
  const progress={M1:{REGULAR:{},OTC:{}},M5:{REGULAR:{},OTC:{}}};
  const assets=[...new Set(ACTIVES.values())];
  for(const tf of ["M1","M5"]){
    const size=tf==="M1"?60:300,store=tf==="M1"?priceAction.stores.M1:priceAction.stores.M5;
    for(const mode of ["REGULAR","OTC"]){
      const selected=assets.filter(asset=>(/-OTC$/i.test(asset)?"OTC":"REGULAR")===mode);
      const loaded=selected.filter(asset=>{
        const rows=store[asset]||[];if(!rows.length)return false;
        const days=tf==="M1"?1:(mode==="OTC"?4:6);
        return Number(rows[0].from)<=now()-days*86400000+15*60*1000;
      });
      const pending=[...paHistoryPages.values()].filter(item=>item.size===size&&(/-OTC$/i.test(item.asset)?"OTC":"REGULAR")===mode);
      const candleCount=selected.reduce((n,asset)=>n+(store[asset]||[]).length,0);
      progress[tf][mode]={totalAssets:selected.length,loadedAssets:loaded.length,pendingAssets:pending.length,
        retryingAssets:pending.filter(x=>Number(x.attempts||0)>0).length,candleCount,
        progressPct:selected.length?Math.round(loaded.length/selected.length*100):100,updatedAt:now()};
    }
  }
  priceAction.setHistoryProgress(progress);return progress;
}
function requestPaSettlementCandles(){
  if(!connected)return;
  const timestamp=now(),activeKeys=new Set();
  for(const profile of Object.values(priceAction.profiles||{})){
    const op=profile.operation;
    if(!op||!op.asset||!Number.isFinite(Number(op.entryAt)))continue;
    const tf=String(op.timeframe||profile.timeframe).toUpperCase()==="M5"?"M5":"M1";
    const rows=priceAction.stores?.[tf]?.[op.asset]||[];
    const duration=tf==="M5"?M5:M1;
    const settlementCandleAt=Number(op.expiryAt||op.entryAt+duration)-duration;
    const settled=rows.some(c=>Number(c.from)===settlementCandleAt&&c.confirmed!==false);
    if(settled){paSettlementRequests.delete(tf+":"+op.asset+":"+op.entryAt);continue;}
    if(timestamp<Number(op.expiryAt||0))continue;
    const key=tf+":"+op.asset+":"+op.entryAt;activeKeys.add(key);
    const previous=paSettlementRequests.get(key);
    if(previous&&timestamp-Number(previous.requestedAt||0)<15000)continue;
    const activeId=Number(ASSET_TO_ID.get(op.asset)||market[op.asset]?.activeId);
    if(!Number.isFinite(activeId)||activeId<=0)continue;
    const size=tf==="M5"?300:60,attempts=Number(previous?.attempts||0)+1;
    paSettlementRequests.set(key,{requestedAt:timestamp,attempts,activeId,size});
    send({name:"sendMessage",msg:{name:"get-candles",version:"2.0",
      body:{active_id:activeId,size,to:Math.floor(timestamp/1000),count:20}},
      request_id:"pa-settle-"+size+"-"+activeId+"-"+Number(op.entryAt)});
    console.warn("NEXUS H1 SETTLEMENT CANDLE REQUEST",JSON.stringify({profile:profile.key,asset:op.asset,timeframe:tf,entryAt:op.entryAt,attempts}));
  }
  for(const key of paSettlementRequests.keys())if(!activeKeys.has(key))paSettlementRequests.delete(key);
}
function tickPriceActionFeed(){if(connected){requestPaSettlementCandles();priceAction.tick();publishPriceActionEntries();}}
function requestPaHistoryPage(activeId,asset,size,toSec,page=0){
  send({name:"sendMessage",msg:{name:"get-candles",version:"2.0",body:{active_id:Number(activeId),size:Number(size),to:Number(toSec),count:1000}},
    request_id:"pa4d-"+size+"-"+activeId+"-"+page+"-"+toSec});
}
function requestPaHistoryForAsset(activeId,asset){
  if(!connected||!activeId||!asset)return;
  const nowSec=Math.floor(now()/1000);
  for(const size of [60,300]){
    const key=size+":"+activeId;if(paHistoryPages.has(key))continue;
    paHistoryPages.set(key,{asset,size,page:0,to:nowSec,requestedAt:now(),attempts:0});requestPaHistoryPage(activeId,asset,size,nowSec,0);
  }
  updatePaHistoryProgress();
}
function handlePaHistory(root){
  const requestId=String(root.request_id||""),settlement=requestId.match(/^pa-settle-(60|300)-(\d+)-(\d+)$/);
  const m=requestId.match(/^pa4d-(60|300)-(\d+)-(\d+)-(\d+)$/);
  const rows=Array.isArray(root.msg?.candles)?root.msg.candles:Array.isArray(root.msg?.data)?root.msg.data:Array.isArray(root.msg)?root.msg:[];
  if(settlement){
    const size=Number(settlement[1]),activeId=Number(settlement[2]),entryAt=Number(settlement[3]),asset=ACTIVES.get(activeId);
    if(!asset)return true;
    const tf=size===300?"M5":"M1";
    const normalized=rows.map(row=>normalizeCandle(asset,row,size*1000)).filter(Boolean).map(c=>({...c,confirmed:c.to<=now()}));
    priceAction.ingestHistory(asset,normalized,tf);
    const activeOp=Object.values(priceAction.profiles||{}).map(p=>p.operation).find(op=>op&&op.timeframe===tf&&op.asset===asset&&Number(op.entryAt)===entryAt);
    const duration=tf==="M5"?M5:M1,expectedSettlementAt=activeOp?Number(activeOp.expiryAt)-duration:entryAt;
    const key=tf+":"+asset+":"+entryAt,found=(priceAction.stores?.[tf]?.[asset]||[]).some(c=>Number(c.from)===expectedSettlementAt&&c.confirmed!==false);
    if(found)paSettlementRequests.delete(key);
    else{
      const state=paSettlementRequests.get(key);
      if(state)state.requestedAt=0;
      console.warn("NEXUS H1 SETTLEMENT CANDLE NOT YET AVAILABLE",JSON.stringify({asset,timeframe:tf,entryAt,rows:normalized.length}));
    }
    priceAction.tick();return true;
  }
  if(m){
    const size=Number(m[1]),activeId=Number(m[2]),page=Number(m[3]),asset=ACTIVES.get(activeId);if(!asset)return true;
    const tf=size===300?"M5":"M1",normalized=rows.map(row=>normalizeCandle(asset,row,size*1000)).filter(Boolean).map(c=>({...c,confirmed:c.to<=now()}));
    priceAction.ingestHistory(asset,normalized,tf);
    const key=size+":"+activeId,state=paHistoryPages.get(key);
    if(state&&page===state.page){
      const earliest=normalized.length?Math.min(...normalized.map(c=>Number(c.from))):0;
      const coverageDays=size===60?1:(/-OTC$/i.test(String(asset||""))?4:6);
      const coverageCutoff=now()-coverageDays*24*60*60*1000-15*60*1000;
      const maxPages=size===60?16:8;
      if(normalized.length>0&&page+1<maxPages&&earliest>coverageCutoff){
        state.page=page+1;state.to=Math.floor(earliest/1000)-1;state.requestedAt=now();state.attempts=0;
        requestPaHistoryPage(activeId,asset,size,state.to,state.page);
      }else if(normalized.length===0||(earliest>coverageCutoff&&page+1>=maxPages)){
        // Resposta vazia ou cobertura incompleta não pode encerrar o pedido:
        // o watchdog já existente reenviará esta página após 15 segundos.
        state.page=0;state.to=Math.floor(now()/1000);state.requestedAt=now();state.attempts=0;
        console.warn("NEXUS H1 HISTORY RETRY",JSON.stringify({key,rows:normalized.length,earliest,coverageCutoff,page:state.page,
          attempts:state.attempts,coverageDays,reason:normalized.length?"history_coverage_incomplete":"empty_history_response"}));
      }else{
        paHistoryPages.delete(key);
        console.log("NEXUS H1 HISTORY READY",JSON.stringify({key,earliest,coverageCutoff,rows:normalized.length,coverageDays}));
      }
    }
    updatePaHistoryProgress();
    priceAction.tick();return true;
  }
  const legacy=requestId.match(/^pa-(60|3600)-(\d+)-/);if(!legacy)return false;
  const asset=ACTIVES.get(Number(legacy[2]));if(!asset)return true;
  const size=Number(legacy[1]),store=size===3600?candlesH1:candles;if(!store[asset])store[asset]=[];
  for(const row of rows){const c=normalizeCandle(asset,row,size*1000);if(!c)continue;c.confirmed=c.to<=now();upsertCandleStore(store,asset,c,size===3600?180:420);}
  priceAction.tick();return true;
}
function priceActionSnapshot(uid,prefs=uid?getUserPrefs(uid):{timeframe:"M1",priceActionMarket:"REGULAR"}){
  const tf=String(prefs.timeframe||"M1").toUpperCase()==="M5"?"M5":"M1";
  const paMarket=String(prefs.priceActionMarket||"REGULAR").toUpperCase()==="OTC"?"OTC":"REGULAR";
  updatePaHistoryProgress();
  const p=priceAction.snapshot(tf,paMarket),today=saoPauloDateKey();
  const rows=applyUserHistoryClear(p.history.filter(r=>historyRowDateKey(r)===today),uid,today,tf,"PRICE_ACTION");
  const op=p.operation,chart={asset:op?.asset,candles:op?(priceAction.stores[tf][op.asset]||[]).slice(-60):[]};
  const breakdown=(key)=>Object.fromEntries([...new Set(rows.map(r=>String(r?.[key]||"NA")))].map(value=>{
    const group=rows.filter(r=>String(r?.[key]||"NA")===value);
    const settled=group.filter(r=>["WIN","LOSS"].includes(String(r?.result||r?.finalResult||"").toUpperCase()));
    const wins=settled.filter(r=>String(r?.result||r?.finalResult).toUpperCase()==="WIN").length;
    return [value,{total:settled.length,wins,losses:settled.length-wins,winRate:settled.length?Number((wins/settled.length*100).toFixed(2)):0}];
  }));
  const statsByType=breakdown("strategyType"),statsByPair=breakdown("asset");
  return {nexus:"online",connected,time:now(),latestBotExecutionResult:latestBotExecutionResult(uid),radarResults:radarResultsForUser(uid),historyResetAt:p.historyResetAt||0,version:tf==="M5"?"PRICE_ACTION_H1_M5_4DAY_COLOR_V1":"PRICE_ACTION_H1_M1_TRENDLINE_V1",
    config:{timeframe:tf,recovery:"NONE",marketMode:"PRICE_ACTION",priceActionMarket:paMarket,engineLabel:"H1 Reteste",mg1:false,analysisTimeframe:tf==="M5"?"M5":"M1+M5",expirationTimeframe:tf,strategy:tf==="M5"?"FOUR_DAY_SAME_TIME_CANDLE_COLOR":"TRENDLINE_3RD_TOUCH"},
    operation:op,operations:{M1:tf==="M1"?op:null,M5:tf==="M5"?op:null},radar:p.radar,radars:{M1:tf==="M1"?p.radar:null,M5:tf==="M5"?p.radar:null},
    chart,charts:{M1:tf==="M1"?chart:null,M5:tf==="M5"?chart:null},history:rows.slice(0,SNAPSHOT_HISTORY_LIMIT),hiddenIds:paMarket==="OTC"?[...(p.hiddenIds||[])]:[],
    historyDays:[...new Set(p.history.map(historyRowDateKey))],todayKey:today,stats:buildStats(rows),statsByStrategy:buildStatsMatrix(rows),statsByType,statsByPair,
    historyProgress:p.historyProgress||{},market,pairRecovery:{},pairRecoveries:{M1:{},M5:{}},cooldownUntil:0,priceActionProfiles:p.profiles};
}

function handleHistory(root) {
  if(handlePaHistory(root))return;
  const requestId = String(root.request_id || "");
  const m5Match = requestId.match(/^hist5-(\d+)-/);
  const m1Match = requestId.match(/^hist-(\d+)-/);
  const chartMatch = requestId.match(/^chart([15])-(\d+)-/);
  const match = m5Match || m1Match || chartMatch;
  if (!match) return;

  const activeId = Number(chartMatch ? chartMatch[2] : match[1]);
  const asset = ACTIVES.get(activeId);
  if (!asset) return;

  const isM5History = Boolean(m5Match) || chartMatch?.[1] === "5";
  if (requestId.includes("-operation-recovery-")) {
    const requestKey = `${activeId}:${isM5History ? M5 : M1}`;
    if (operationHistoryRequests.get(requestKey)?.requestId === requestId) {
      operationHistoryRequests.delete(requestKey);
    }
  }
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
    c.source = "IQ_HISTORY";
    if (isM5History) upsertM5Candle(asset, c);
    else upsertCandle(asset, c);

    // H1 Reteste mantém buffers próprios; também alimentar esses buffers
    // com o histórico normal recebido na assinatura M1/M5. Isso garante
    // a tendência M5 mesmo se a página histórica dedicada ainda estiver
    // carregando ou tiver perdido uma resposta da corretora.
    priceAction.ingest(asset, c, isM5History ? "M5" : "M1");
  }

  // Mede a resposta do histórico da IQ separadamente do evento candle-generated.
  if (requestId.includes("-operation-recovery-")) {
    const sentAtMatch=requestId.match(/operation-recovery-(\d+)$/);
    const sentAt=sentAtMatch?Number(sentAtMatch[1]):0;
    const tf=isM5History?"M5":"M1";
    const store=isM5History?candlesM5:candles;
    const matching=Object.entries(engines).map(([profileKey,engine])=>{
      const op=engine?.operation;
      const stage=op?.status==="MG1"?op.g1:op?.direct;
      if(!op||op.asset!==asset||String(stage?.timeframe||"").toUpperCase()!==tf)return null;
      const candle=(store[asset]||[]).find(c=>Number(c.from)===Number(stage.entryAt)&&Number(c.to)===Number(stage.expiryAt));
      return {profileKey,operationId:op.id,expiryAt:Number(stage.expiryAt||0),
        exactCandleFound:Boolean(candle),confirmed:candle?.confirmed===true};
    }).filter(Boolean);
    console.log("NEXUS RESULT_HISTORY_RESPONSE",JSON.stringify({
      requestId,asset,timeframe:tf,rowCount:rows.length,receivedAt:now(),
      responseDelayMs:sentAt?Math.max(0,now()-sentAt):null,matching
    }));
  }

  // Resolve cada engine com sua fonte própria. O M1 nunca lê candlesM5.
  forEachEngineContext(() => {
    updateG1Preview();

    if (strategyTimeframe() === "M5") m5FreshResolveOperation();
    else resolveOperation();
    if (strategyTimeframe() === "M1") recoverStuckOperation();
  });
  // Every history response can reconcile detached M1/M5 rows.
  reconcileExpiredHistoryRows();
}

function handleRealtimeCandle(msg) {
  const receivedAt = now();
  const activeId = Number(msg?.active_id);
  const asset = ACTIVES.get(activeId);
  if (!asset) return;
  // Candles de 1s da IQ podem omitir max/min (ou enviar apenas bid/ask).
  // A normalização genérica exige OHLC completo e descartava esses eventos,
  // fazendo o motor cair silenciosamente no candle M1/M5 atrasado.
  const from = normalizeEpochMs(msg?.from);
  const declaredTo = normalizeEpochMs(msg?.to);
  const to = declaredTo > from ? declaredTo : from + 1000;
  const open = finite(msg?.open ?? msg?.bid);
  const close = finite(msg?.close ?? msg?.bid);
  if (!from || open === null || close === null) {
    console.warn("NEXUS IQ 1S CANDLE INVALID", JSON.stringify({
      activeId, asset, from:msg?.from ?? null, hasOpen:msg?.open != null,
      hasClose:msg?.close != null, hasBid:msg?.bid != null,
      hasMax:msg?.max != null, hasMin:msg?.min != null
    }));
    return;
  }
  const c = {
    asset, from, to, open, close,
    high:finite(msg?.max ?? msg?.high) ?? Math.max(open,close),
    low:finite(msg?.min ?? msg?.low) ?? Math.min(open,close),
    confirmed:false, volume:finite(msg?.volume)||0
  };
  c.confirmed = c.to <= now();
  c.source = "IQ_REALTIME_1S";
  const feedStat = iq1sFeedStats.get(asset) || {received:0,firstAt:now(),lastAt:0,lastFrom:0};
  feedStat.received++;
  feedStat.lastAt=receivedAt;
  feedStat.lastFrom=from;
  const rawBrokerAt=Number(msg?.at);
  const brokerAtMs=Number.isFinite(rawBrokerAt)
    ? (rawBrokerAt>1e17?rawBrokerAt/1e6:rawBrokerAt>1e14?rawBrokerAt/1e3:rawBrokerAt>1e11?rawBrokerAt:rawBrokerAt>1e9?rawBrokerAt*1000:0)
    : 0;
  feedStat.lastBrokerAtMs=brokerAtMs||null;
  feedStat.lastBrokerAgeMs=brokerAtMs?Math.max(0,receivedAt-brokerAtMs):null;
  feedStat.lastCandleAgeMs=Math.max(0,receivedAt-(from+1000));
  iq1sFeedStats.set(asset,feedStat);
  if (feedStat.received === 1) {
    console.log("NEXUS IQ 1S FEED ACTIVE",JSON.stringify({asset,activeId,from,receivedAt:now(),keys:Object.keys(msg||{}).slice(0,20)}));
  }
  if (now()-iq1sLastSummaryAt >= 30000) {
    iq1sLastSummaryAt=now();
    const stats=[...iq1sFeedStats.entries()].map(([symbol,v])=>({asset:symbol,received:v.received,lastAt:v.lastAt,lastFrom:v.lastFrom,lastBrokerAtMs:v.lastBrokerAtMs,brokerAgeMs:v.lastBrokerAgeMs,candleAgeMs:v.lastCandleAgeMs}));
    console.log("NEXUS IQ 1S FEED SUMMARY",JSON.stringify({assets:stats.length,total:stats.reduce((n,x)=>n+x.received,0),sample:stats.slice(0,12)}));
  }
  const rows = candles1s[asset] || (candles1s[asset] = []);
  const previous = rows.find(x => Number(x.from) === Number(c.from) - 1000);
  if (previous) {
    previous.confirmed = true;
    previous.confirmedAt = now();
  }
  const index = rows.findIndex(x => Number(x.from) === Number(c.from));
  if (index >= 0) {
    if (!(rows[index].confirmed === true && c.confirmed !== true)) rows[index] = c;
  } else if (!rows.length || Number(c.from) >= Number(rows[rows.length-1].from)) {
    rows.push(c);
  } else {
    // Eventos fora de ordem são inseridos por busca binária; não ordenar
    // novamente todo o buffer de 1s a cada candle recebido.
    let low=0,high=rows.length;
    while(low<high){const mid=(low+high)>>1;if(Number(rows[mid].from)<Number(c.from))low=mid+1;else high=mid;}
    rows.splice(low,0,c);
  }
  const cutoff = now() - 10 * M1;
  while (rows.length > 720 || (rows.length && Number(rows[0].from) < cutoff)) rows.shift();

  // Caminho crítico: não percorrer/sincronizar os quatro contextos para cada
  // candle de cada ativo. Isso multiplicava 48 feeds por quatro motores e
  // acumulava mensagens IQ em fila, fazendo candles antigos chegarem ~15s tarde.
  // Um ativo só pode pertencer a REGULAR ou OTC; verificamos diretamente os
  // dois perfis desse mercado e só entramos no contexto que tem operação nele.
  const marketKey = /-OTC$/i.test(asset) ? "OTC" : "REGULAR";
  for (const key of ["M1:"+marketKey,"M5:"+marketKey]) {
    const profile = engines[key];
    const pending = profile?.operation;
    const pendingStage = pending?.status === "MG1" ? pending.g1 : pending?.direct;
    const stageTf = String(pendingStage?.timeframe || "").toUpperCase();
    if (!pending || pending.asset !== asset || !pendingStage ||
        (stageTf !== "M1" && stageTf !== "M5") ||
        (stageTf === "M1" ? key.startsWith("M5:") : key.startsWith("M1:"))) continue;

    enterEngine(key);
    try {
      const stage = operation?.status === "MG1" ? operation.g1 : operation?.direct;
      if (!stage || operation.asset !== asset) continue;
      const expiryAt = Number(stage.expiryAt);
      const exitFrom = expiryAt - 1000;
      const exitTick = rows.find(x => Number(x.from) === exitFrom &&
        Number(x.to) === expiryAt && x.confirmed === true);
      if (!exitTick || expiryAt > now()) continue;

      const processingLagMs = Math.max(0, receivedAt - Number(exitTick.to));
      console.log("NEXUS RESULT_REALTIME_PRICE", JSON.stringify({
        operationId:operation.id,profileKey:operation.profileKey,asset,timeframe:stageTf,
        entryAt:Number(stage.entryAt),expiryAt,
        exitFrom:Number(exitTick.from),exitTo:Number(exitTick.to),
        exitPrice:Number(exitTick.close),receivedAt,
        arrivalDelayMs:Math.max(0,receivedAt-expiryAt),
        processingLagMs,source:"IQ_REALTIME_1S"
      }));
      if (stageTf === "M5") m5FreshResolveOperation();
      else resolveOperation();
    } finally {
      syncActiveEngine();
    }
  }
  if (activeEngineKey) leaveEngine();
}

function handleLiveCandle(msg) {
  const activeId = Number(msg?.active_id);
  const candleSize = Number(msg?.size) === 300 ? 300 : 60;
  const isM5Candle = candleSize === 300;
  const tf = isM5Candle ? "M5" : "M1";
  const asset = ACTIVES.get(activeId);
  if (!asset) {
    // Registra envelope desconhecido para distinguir feed recebido de
    // falha no mapeamento active_id -> ativo, sem alimentar candles do motor.
    return;
  }

  const candleInterval = isM5Candle ? M5 : M1;
  const c = normalizeCandle(asset, msg, candleInterval);
  if (!c) return;
  const previousClosedCandle = confirmPreviousLiveCandle(asset, c, candleInterval);

  const marketType = /-OTC$/i.test(asset) ? "OTC" : "REGULAR";
  const health = liveFeedHealth[tf][marketType];
  health.at = now();
  health.count++;
  feedRecovery[tf][marketType].lastAt = 0;
  feedRecovery[tf][marketType].attempts = 0;
  lastLiveCandleAt = now();
  c.confirmed = c.to <= now();
  c.source = "IQ_LIVE_FEED";

  if (isM5Candle) upsertM5Candle(asset, c);
  else upsertCandle(asset, c);

  // Recuperação interna é liquidada no próprio evento da vela nativa confirmada,
  // sem aguardar o próximo ciclo do scheduler.
  resolveRecoveryTests();

  // Liquidação primeiro: o evento candle-generated da IQ é o gatilho primário.
  // Não aguardar ingestão/análise secundária nem o timer de segurança de 500 ms.
  // Cada engine valida timeframe, ativo, entryAt e candle confirmado antes de fechar.
  forEachEngineContext(() => {
    const stage = operation?.status === "MG1" ? operation.g1 : operation?.direct;
    const stageTf = String(stage?.timeframe || strategyTimeframe()).toUpperCase();
    const eventTf = isM5Candle ? "M5" : "M1";
    if (stage && operation.asset === asset && stageTf === eventTf) {
      const finalizedCandle = previousClosedCandle ||
        (c.confirmed === true ? c : null);
      if (finalizedCandle &&
          Number(finalizedCandle.from) === Number(stage.entryAt) &&
          Number(finalizedCandle.to) === Number(stage.expiryAt)) {
        console.log("NEXUS RESULT_CANDLE_EVENT",JSON.stringify({
          operationId:operation.id,profileKey:operation.profileKey,asset,timeframe:eventTf,
          expiryAt:Number(stage.expiryAt),receivedAt:now(),
          arrivalDelayMs:Math.max(0,now()-Number(stage.expiryAt)),
          confirmed:finalizedCandle.confirmed,source:finalizedCandle.source,
          confirmation:"NEXT_CANDLE_OPEN"
        }));
      }
      if (operation.status === "DIRECT") updateG1Preview();
      if (eventTf === "M5") m5FreshResolveOperation();
      else resolveOperation();
    }
    if (eventTf === "M1") recoverStuckOperation();
  });

  // Atualizações secundárias só depois de tentar liquidar a operação.
  priceAction.ingest(asset,c,isM5Candle?"M5":"M1");
  market[asset] = {
    ...market[asset],
    updatedAt: now(),
    lastCandleAt: Number(c.to) || now(),
    [isM5Candle?"lastCandleAtM5":"lastCandleAtM1"]:Number(c.to)||now()
  };

  // Signal creation is owned only by runSignalSchedulerTick(). Candle events settle existing operations only.
  priceAction.tick();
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
  if (name === "timeSync") {
    const brokerMs = Number(root.msg);
    if (Number.isFinite(brokerMs) && brokerMs > 1e11 && brokerMs < 1e14) {
      const localMs = now();
      if (localMs - lastIqClockSyncLogAt >= 30000) {
        lastIqClockSyncLogAt = localMs;
        console.log("NEXUS IQ CLOCK SYNC",JSON.stringify({
          brokerTimeMs:brokerMs,localReceivedAt:localMs,
          brokerMinusLocalMs:brokerMs-localMs
        }));
      }
    }
  }

  if (!connected && ["profile", "timeSync", "heartbeat"].includes(name)) {
    clearIqHandshakeTimer();
    iqConnecting = false;
    connected = true;
    reconnectAttempt = 0;
    lastLiveCandleAt = now();
    // Inicia a janela de observação mesmo se um dos quatro fluxos não
    // entregar o primeiro candle após autenticação.
    for (const tf of ["M1","M5"]) for (const marketType of ["OTC","REGULAR"]) {
      liveFeedHealth[tf][marketType].at = now();
      liveFeedHealth[tf][marketType].count = 0;
    }
    lastFeedHealthLogAt = 0;
    subscribeMarket();
    resubscribePendingIqOneSecondAssets();
    requestMarketMeta();
    subscribeCommission();

    clearInterval(metaTimer);
    metaTimer = setInterval(requestMarketMeta, 20 * 1000);
    startScanWatchdog();

    console.log("NEXUS Cloud • IQ Option conectada");
  }

  if (['nexus-audit-sdk','nexus-audit-digital'].includes(String(root.request_id||''))) {
    recordCatalogueAudit(root);
    return;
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
    const payload = root.msg || {};
    const candle = payload.candle && typeof payload.candle === "object" ? payload.candle : {};
    const size = Number(payload.size ?? payload.params?.size ?? candle.size);
    // Alguns envelopes IQ omitem size no evento de atualização, embora o ativo
    // esteja inscrito no feed de 1s. O intervalo from/to é a segunda confirmação.
    const normalized = Object.keys(candle).length
      ? {...payload,...candle,active_id:candle.active_id ?? payload.active_id ?? payload.params?.active_id}
      : payload;
    const eventActiveId = Number(normalized.active_id);
    const eventFrom = normalizeEpochMs(normalized.from);
    const eventTo = normalizeEpochMs(normalized.to);
    const oneSecondInterval = eventFrom > 0 && eventTo > eventFrom && eventTo-eventFrom === 1000;
    const subscribedOneSecond = iq1sSubscribedAssets.has(eventActiveId);
    const realtimeOneSecond = size === 1 || (subscribedOneSecond && oneSecondInterval);
    if (realtimeOneSecond) handleRealtimeCandle(normalized);
    else {
      if (subscribedOneSecond && !Number.isFinite(size)) {
        const seen = iq1sRoutingDiagnostics.get(eventActiveId) || 0;
        if (seen < 3) {
          iq1sRoutingDiagnostics.set(eventActiveId,seen+1);
          console.warn("NEXUS IQ 1S ROUTING ENVELOPE",JSON.stringify({
            activeId:eventActiveId,keys:Object.keys(normalized||{}),
            from:normalized.from??null,to:normalized.to??null,size:normalized.size??null
          }));
        }
      }
      handleLiveCandle(normalized);
    }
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

async function login(signal) {
  if (!IQ_IDENTIFIER || !IQ_PASSWORD) {
    throw new Error("Configure IQ_IDENTIFIER e IQ_PASSWORD na nuvem.");
  }

  const body = new URLSearchParams();
  body.set("identifier", IQ_IDENTIFIER);
  body.set("password", IQ_PASSWORD);

  const response = await fetch(LOGIN_URL, {
    method: "POST",
    signal,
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
  // One IQ session per Cloud process. Browser refreshes never create a second
  // broker connection; retries are reserved for a failed login/socket handshake.
  if (connected && ws && ws.readyState === WebSocket.OPEN) return;
  if (iqConnecting) return;
  iqConnecting = true;
  clearIqHandshakeTimer();

  try {
    if (ws) {
      const previous = ws;
      ws = null;
      try { previous.close(); } catch {}
    }

    connected = false;
    lastLiveCandleAt = 0;
    lastOperationHistoryRequestAt = 0;
    clearInterval(metaTimer);
    metaTimer = null;

    const loginController = new AbortController();
    const loginTimer = setTimeout(() => loginController.abort(), IQ_LOGIN_TIMEOUT_MS);
    try {
      ssid = await login(loginController.signal);
    } finally {
      clearTimeout(loginTimer);
    }

    const socket = new WebSocket(WS_URL, {
      headers: {
        Origin: "https://iqoption.com",
        "User-Agent": "NEXUS-Cloud/1.0"
      }
    });
    ws = socket;

    socket.on("open", () => {
      if (ws !== socket) return;
      send({ name: "ssid", msg: ssid });
      clearIqHandshakeTimer();
      iqHandshakeTimer = setTimeout(() => {
        if (ws !== socket || connected) return;
        console.error("IQ Option • autenticação do WebSocket não confirmou dentro do prazo; reiniciando sessão");
        iqConnecting = false;
        try {
          if (typeof socket.terminate === "function") socket.terminate();
          else socket.close();
        } catch {}
        scheduleReconnect();
      }, IQ_HANDSHAKE_TIMEOUT_MS);
    });

    socket.on("message", raw => {
      if (ws === socket) handleSocketMessage(raw);
    });

    socket.on("close", () => {
      // Um socket antigo não pode derrubar uma sessão nova.
      if (ws !== socket) return;
      clearIqHandshakeTimer();
      iqConnecting = false;
      ws = null;
      connected = false;
      if(typeof paHistoryPages!=="undefined")paHistoryPages.clear();
      lastLiveCandleAt = 0;
      lastOperationHistoryRequestAt = 0;
      clearInterval(metaTimer);
      metaTimer = null;
      clearInterval(scanWatchdog);
      scanWatchdog = null;
      console.log("IQ Option desconectada • tentando reconectar");
      scheduleReconnect();
    });

    socket.on("error", err => {
      if (ws !== socket) return;
      clearIqHandshakeTimer();
      iqConnecting = false;
      connected = false;
      console.error("WebSocket IQ Option:", err.message);
      clearInterval(metaTimer);
      metaTimer = null;
      clearInterval(scanWatchdog);
      scanWatchdog = null;
      // O evento 'error' nem sempre é seguido por 'close'. Encerrar o socket
      // explicitamente garante que o fluxo de reconexão seja acionado.
      try {
        if (typeof socket.terminate === "function") socket.terminate();
        else socket.close();
      } catch (closeError) {
        console.error("Falha ao encerrar WebSocket com erro:", closeError.message);
      }
      scheduleReconnect();
    });
  } catch (err) {
    clearIqHandshakeTimer();
    iqConnecting = false;
    throw err;
  }
}


function buildStats(rows = history) {
  const finalized = rows.filter(x =>
    ["WIN", "WIN_DIRECT", "WIN_G1", "LOSS", "DRAW"].includes(String(x.result))
  );

  const direct = finalized.filter(x => x.result === "WIN_DIRECT" || x.result === "WIN").length;
  const g1 = finalized.filter(x => x.result === "WIN_G1").length;
  const g2 = 0;
  const losses = finalized.filter(x => x.result === "LOSS").length;
  const draws = finalized.filter(x => x.result === "DRAW").length;
  const resolved = direct + g1 + g2 + losses;


  return {
    total:finalized.length,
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

function historyStageResult(stage, fallbackDirection = "") {
  if (!stage) return "";
  const direction = String(stage.direction || fallbackDirection || "").toUpperCase();
  const entry = finite(stage.entryPrice ?? stage.referencePrice);
  const exit = finite(stage.exitPrice ?? stage.finalPrice);
  const recalculated = tradeResult(direction, entry, exit);
  if (recalculated) return recalculated;
  const saved = String(stage.result || "").toUpperCase();
  return ["WIN", "LOSS", "DRAW"].includes(saved) ? saved : "";
}

function projectHistoryRow(row, recovery = "G1") {
  if (!row) return row;
  const requestedRecovery = String(recovery || "G1").toUpperCase();
  const rec = requestedRecovery === "NONE" ? "NONE" : "G1";
  const d = historyStageResult(row.direct, row.direction);
  const g1 = historyStageResult(row.g1, row.direction);
  const original = String(row?.canonicalResult || row?.finalResult || row?.result || "PENDING").toUpperCase();
  let result = "PENDING";

  const hasStageData = Boolean(d || g1);
  if (d === "WIN") result = "WIN_DIRECT";
  else if (d === "DRAW") result = "DRAW";
  else if (d === "LOSS") {
    if (rec === "NONE") result = "LOSS";
    else if (g1 === "WIN") result = "WIN_G1";
    else if (g1 === "DRAW") result = "DRAW";
    else if (g1 === "LOSS") result = "LOSS";
  }

  // Só usa o resumo antigo quando não há nenhum resultado de etapa salvo.
  // Se o DIRECT já perdeu, mas o G1/G2 não tem resultado confirmado, a sequência
  // continua pendente: o LOSS do DIRECT não pode virar LOSS final da estratégia.
  if (!hasStageData && result === "PENDING" &&
      ["WIN", "WIN_DIRECT", "WIN_G1", "LOSS", "DRAW"].includes(original)) {
    if (rec === "NONE") result = ["WIN", "WIN_DIRECT"].includes(original) ? "WIN_DIRECT" : original === "DRAW" ? "DRAW" : "LOSS";
    else if (rec === "G1") result = original;
  }
  return { ...row, canonicalResult:original, recoveryMode: rec, strategyRecovery: rec, result };
}

function normalizedProfileKeyFromRow(row) {
  const raw = String(row?.profileKey || "").toUpperCase();
  const m = raw.match(/^(M1|M5):(REGULAR|OTC|BOTH)(?::(?:NONE|G1|G2))?$/);
  if (m) return `${m[1]}:${m[2]}`;
  return "";
}

function filterM5RegularHistoryAfterReset(rows, {date="",timeframe="",marketMode=""} = {}) {
  const list = Array.isArray(rows) ? rows : [];
  // O reset limpa o passado, mas jamais pode esconder sinais gerados depois dele.
  // Aplicar somente na visualização M5 Mercado; OTC e demais motores não entram.
  if (String(timeframe).toUpperCase() !== "M5" ||
      String(marketMode).toUpperCase() !== "REGULAR" ||
      !(Number(M5_REGULAR_ENGINE_RESET_AT) > 0)) return list;
  return list.filter(row => {
    if (!isM5RegularHistoryRow(row)) return true;
    const rowAt = normalizeEpochMs(historyRowEpoch(row));
    return rowAt > Number(M5_REGULAR_ENGINE_RESET_AT);
  });
}

const M5_PENDING_HISTORY_GRACE_MS = STALE_OPERATION_RELEASE_M5_MS;

// Remove somente da resposta do histórico os PENDING antigos do M5 Mercado.
// Não altera arquivos, placar, operação ativa, entrada, Gale ou resultado.
function isStaleM5RegularPendingHistoryRow(row, at = now()) {
  if (!row) return false;
  const tf = String(row.timeframe || row.direct?.timeframe || "").toUpperCase();
  const profile = String(row.profileKey || "").toUpperCase();
  const engine = String(row.engine || row.engineKey || "").toUpperCase();
  // H1 Reteste/PRICE_ACTION nunca participa deste filtro.
  if (engine.includes("PRICE_ACTION") || profile.startsWith("PRICE_ACTION")) return false;

  const isM5 = tf === "M5" || /^M5:/.test(profile);
  const isM1 = tf === "M1" || /^M1:/.test(profile);
  if (!isM1 && !isM5) return false;

  const result = String(row.canonicalResult || row.finalResult || row.result || "PENDING").toUpperCase();
  if (result !== "PENDING") return false;
  const rowId = String(row.id || "");
  if (rowId && Object.values(engines).some(engineState =>
    String(engineState?.operation?.id || "") === rowId || String(engineState?.queuedDirect?.id || "") === rowId
  )) return false;

  const duration = isM5 ? M5 : M1;
  const grace = isM5 ? M5_PENDING_HISTORY_GRACE_MS : STALE_OPERATION_RELEASE_M1_MS;
  const stages = [row.direct, row.g1, row.g2].filter(stage => stage && typeof stage === "object");
  let latestExpiry = 0;
  for (const stage of stages) {
    const entryAt = Number(stage.entryAt || 0);
    const expiryAt = Number(stage.expiryAt || 0) || (entryAt > 0 ? entryAt + duration : 0);
    latestExpiry = Math.max(latestExpiry, expiryAt);
  }
  if (!latestExpiry) {
    const entryAt = Number(row.entryAt || row.createdAt || 0);
    latestExpiry = entryAt > 0 ? entryAt + duration : 0;
  }
  // Sem timestamp confiável não há como provar que o sinal expirou:
  // preservar a linha é mais seguro do que ocultar um sinal possivelmente ativo.
  if (!latestExpiry) return false;
  return Number(at) >= latestExpiry + grace;
}

function filterStaleM5RegularPendingHistory(rows, {timeframe="", marketMode="", market=""} = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (String(marketMode).toUpperCase() === "PRICE_ACTION") return list;
  return list.filter(row => !isStaleM5RegularPendingHistoryRow(row));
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
  const chosen = new Map();

  const priority = row => {
    const rowKey = normalizedProfileKeyFromRow(row);
    if (rowKey === wantedKey) return 3;
    if (rowKey === `${tf}:BOTH`) return 1;
    if (!rowKey) return 2;
    return 0;
  };

  for (const row of rows) {
    if (isPersistentlyExcludedHistoryRow(row)) continue;
    const legacyM5Regular = String(row?.profileKey || '').toUpperCase() === 'M5:REGULAR' && row?.isOtc !== true;
    const rowTf = legacyM5Regular ? 'M5' : String(row?.timeframe || row?.direct?.timeframe || "M1").toUpperCase();
    if (rowTf !== tf) continue;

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
    const slotKey = `${tf}|${mode}|${entryAt}`;
    const prev = chosen.get(slotKey);
    if (!prev || priority(row) > priority(prev)) chosen.set(slotKey,row);
  }

  return [...chosen.values()].sort((a,b)=>historyRowEpoch(b)-historyRowEpoch(a));
}
function filterHistoryRows(rows = history, filters = {}) {
  const tf = normalizeHistoryFilter(filters.timeframe, ["ALL", "M1", "M5"], "ALL");
  const recovery = normalizeHistoryFilter(filters.recovery, ["ALL", "NONE", "G1"], "ALL");
  const marketFilter = normalizeHistoryFilter(filters.market, ["ALL", "REGULAR", "OTC"], "ALL");
  const base = rows.filter(row => {
    if (isPersistentlyExcludedHistoryRow(row)) return false;
    const legacyM5Regular = String(row?.profileKey || '').toUpperCase() === 'M5:REGULAR' && row?.isOtc !== true;
    const rowTf = legacyM5Regular ? 'M5' : String(row?.timeframe || row?.direct?.timeframe || "M1").toUpperCase();
    const rowMarket = (row?.isOtc || String(row?.market || "").toUpperCase() === "OTC") ? "OTC" : "REGULAR";
    return (tf === "ALL" || rowTf === tf) && (marketFilter === "ALL" || rowMarket === marketFilter);
  });
  if (recovery === "ALL") return base;
  return base.map(row => projectHistoryRow(row, recovery));
}

function buildStatsMatrix(rowsSource = history) {
  const out = {};
  const buckets = {
    M1:{ALL:[],REGULAR:[],OTC:[]},
    M5:{ALL:[],REGULAR:[],OTC:[]}
  };
  // Uma passagem pelo histórico substitui as 12 filtragens completas feitas
  // em cada snapshot. Mantém os mesmos filtros e projeções de resultado.
  for (const row of rowsSource) {
    if (isPersistentlyExcludedHistoryRow(row)) continue;
    const legacyM5Regular = String(row?.profileKey || '').toUpperCase() === 'M5:REGULAR' && row?.isOtc !== true;
    const tf = legacyM5Regular ? 'M5' : String(row?.timeframe || row?.direct?.timeframe || 'M1').toUpperCase();
    if (tf !== 'M1' && tf !== 'M5') continue;
    const mode = (row?.isOtc || String(row?.market || '').toUpperCase() === 'OTC') ? 'OTC' : 'REGULAR';
    buckets[tf].ALL.push(row);
    buckets[tf][mode].push(row);
  }
  for (const tf of ['M1','M5']) {
    out[tf] = {};
    for (const recovery of ['NONE','G1']) {
      out[tf][recovery] = {};
      for (const marketFilter of ['ALL','REGULAR','OTC']) {
        const base = buckets[tf][marketFilter];
        const rows = base.map(row => projectHistoryRow(row,recovery));
        const stats = buildStats(rows);
        out[tf][recovery][marketFilter] = {
          ...stats,
          total: rows.filter(x => ['WIN_DIRECT','WIN_G1','LOSS','DRAW'].includes(String(x.result))).length
        };
      }
    }
  }
  return out;
}

function engineStatusForUser(tf, prefs) {
  const normalizedTf = String(tf).toUpperCase() === "M5" ? "M5" : "M1";
  const state = engineData(normalizedTf, {...prefs,timeframe:normalizedTf});
  const tickAt = Number(state?.lastTickAt || 0);
  const scanAt = Number(state?.lastScanAt || state?.latestScan?.receivedAt || state?.latestScan?.generatedAt || 0);
  const stallLimit = normalizedTf === "M5" ? ENGINE_SCAN_STALL_M5_MS : ENGINE_SCAN_STALL_M1_MS;
  const stale = connected && scanAt > 0 && now() - scanAt > stallLimit;
  const op = state?.queuedDirect || state?.operation || null;
  return {
    timeframe: normalizedTf,
    active: Boolean(connected && !stale),
    state: !connected ? "OFFLINE" : stale ? "RECOVERING" : op ? String(op.status || "ACTIVE").toUpperCase() : "SCANNING",
    operationId: op?.id || null,
    lastTickAt: tickAt,
    lastScanAt: scanAt,
    lastScanBoundary: Number(state?.lastScanBoundary || 0),
    watchdogRecoveries: Number(state?.watchdogRecoveries || 0),
    monitored:Number(state?.latestScan?.monitored||0),candidateCount:Number(state?.latestScan?.candidateCount||0),
    rejectionCounts:state?.latestScan?.rejectionCounts||{},reason:state?.latestScan?.signalRejectedReason||null,
    qualityPaused:false,qualityPausedMs:0,postLossValidationPending:state?.postLossValidationPending===true
  };
}

const chartRefreshRequests = new Map();
const CHART_CANDLE_REFRESH_INTERVAL_MS = 2500;

function requestChartCandleRefresh(prefs) {
  if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return;
  const tf = String(prefs?.timeframe || config.timeframe || "M1").toUpperCase() === "M5" ? "M5" : "M1";
  const state = engineData(tf, prefs);
  const asset = state.operation?.asset
    || state.latestScan?.best?.asset
    || (Array.isArray(state.latestScan?.opportunities) ? state.latestScan.opportunities[0]?.asset : null);
  if (!asset) return;
  const activeId = Number(ASSET_TO_ID.get(asset) ?? market[asset]?.activeId);
  if (!Number.isFinite(activeId)) return;
  const interval = tf === "M5" ? M5 : M1;
  const currentFrom = Math.floor(now() / interval) * interval;
  const store = tf === "M5" ? candlesM5 : candles;
  const latest = (store[asset] || []).at(-1);
  if (Number(latest?.from) >= currentFrom) return;

  // Reconsulta somente o ativo que alimenta o gráfico e somente enquanto
  // a vela corrente ainda não chegou. Isso não participa da lógica de sinais.
  const key = `${tf}:${asset}:${currentFrom}`;
  const requestedAt = Number(chartRefreshRequests.get(key) || 0);
  const timestamp = now();
  // Recupera candles ausentes/atrasados com intervalo curto e limitado.
  // O snapshot ao vivo pode ser consultado várias vezes durante uma operação;
  // 15s deixava o gráfico visivelmente defasado mesmo com o feed conectado.
  // Uma solicitação por ativo/timeframe a cada 2,5s evita rajadas na IQ Option.
  if (timestamp - requestedAt < CHART_CANDLE_REFRESH_INTERVAL_MS) return;
  chartRefreshRequests.set(key, timestamp);
  console.log("NEXUS CHART CANDLE REFRESH REQUEST", JSON.stringify({
    timeframe:tf,asset,activeId,currentFrom,
    lastCandleFrom:Number(latest?.from||0),
    staleMs:latest?Math.max(0,timestamp-Number(latest.to||latest.from||timestamp)):null,
    retryAfterMs:CHART_CANDLE_REFRESH_INTERVAL_MS
  }));
  if (chartRefreshRequests.size > 80) {
    for (const [k, at] of chartRefreshRequests) if (timestamp - at > 10 * 60 * 1000) chartRefreshRequests.delete(k);
  }

  send({
    name: "sendMessage",
    msg: {
      name: "get-candles",
      version: "2.0",
      body: { active_id: activeId, size: interval / 1000, to: Math.floor(timestamp / 1000), count: 60 }
    },
    request_id: `chart${tf === "M5" ? "5" : "1"}-${activeId}-${currentFrom}`
  });
}

function snapshotChart(tf = config.timeframe, prefs = null) {
  const state = engineData(tf, prefs);
  const opAsset = state.operation?.asset || null;
  const scanAsset = state.latestScan?.best?.asset
    || (Array.isArray(state.latestScan?.opportunities) ? state.latestScan.opportunities[0]?.asset : null)
    || null;
  const asset = opAsset || scanAsset;
  if (!asset) return { asset: null, candles: [] };
  return { asset, candles: ((String(tf).toUpperCase() === "M5" ? candlesM5[asset] : candles[asset]) || []).slice(-44) };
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
    version:"3.27.8",
    uptime:Math.floor(process.uptime()),
    marketMetadataRevision:"20261019-null-enabled-diagnostics",
    m1DirectionPolicy:"TREND_FOLLOWING_20261020",
    m5DirectionPolicy:"TREND_FOLLOWING_20261020",
    newSignalMinIntervalMs:{M1:SIGNAL_INTERVAL_MS,M5:M5_SIGNAL_INTERVAL_MS,PRICE_ACTION:SIGNAL_INTERVAL_MS},
    priceActionPolicy:"H1_RETEST_M1_CONFIRM_M5_EXPIRY_NO_GALE_20261121",
    priceActionDiagnostics:{h1Assets:Object.values(candlesH1).filter(rows=>rows.filter(c=>c.confirmed).length>=24).length,active:!!priceAction.operation,retainedSignals:priceAction.snapshot().history.length,profiles:Object.fromEntries(["M1:REGULAR","M1:OTC","M5:REGULAR","M5:OTC"].map(key=>{const [tf,mode]=key.split(":");const p=priceAction.snapshot(tf,mode);const radar=p.radar||{};return [key,{operation:Boolean(p.operation),queued:Boolean(priceAction.profiles[key]?.queuedOperation),historyCount:p.history.length,monitored:Number(radar.monitored||0),candidateCount:Number(radar.candidateCount||0),lastScanAt:Number(radar.generatedAt||0),reason:radar.signalRejectedReason||null,rejectionCounts:radar.rejectionCounts||{},historyCoverage:radar.historyCoverage||null,qualityPaused:false,qualityPausedMs:0,historyProgress:radar.historyProgress||null,sampleRejections:radar.sampleRejections||[]}];}))},m1SettlementPolicy:"CONFIRMED_CLOSE_IMMEDIATE_20261019",
    m5SettlementPolicy:"CONFIRMED_CLOSE_IMMEDIATE_20261019",
    iq:Boolean(connected),
    time:now(),
    engines:Object.fromEntries([...requestedEngineKeys()].map(key=>{
      const [tf,marketMode]=key.split(":");
      const state=engines[key];
      return [key,{...engineStatusForUser(tf,{timeframe:tf,marketMode}),
        monitored:Number(state?.latestScan?.monitored||0),
        candidates:Number(state?.latestScan?.candidateCount||0),
        reason:state?.latestScan?.signalRejectedReason||null,rejectionCounts:state?.latestScan?.rejectionCounts||{},
        qualityPaused:false,qualityPausedMs:0,
        qualityWaitSince:Number(state?.latestScan?.qualityWaitSince||0),
        qualityFallbackUsed:Boolean(state?.latestScan?.qualityFallbackUsed)}];
    })),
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
  securityLog("legacy_mobile_api_blocked", req, { minimumVersion:"6.7.58" });
  return res.status(426).set("Cache-Control","no-store").json({
    ok:false,
    error:"secure_update_required",
    minimumVersion:"6.7.58",
    versionCode:6758,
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
  res.set("Cache-Control", "no-store");
  res.json({ok:true, ...status});
});

app.get("/api/state", (req, res) => {
  const m1 = engineData("M1"), m5 = engineData("M5");
  const selected = config.timeframe === "M5" ? m5 : m1;
  res.json({
    connected,
    config,
    operation: (selected.queuedDirect || selected.operation)?.internalRecovery ? null : (selected.queuedDirect || selected.operation),
    operations: { M1: (m1.queuedDirect || m1.operation)?.internalRecovery ? null : (m1.queuedDirect || m1.operation), M5: (m5.queuedDirect || m5.operation)?.internalRecovery ? null : (m5.queuedDirect || m5.operation) },
    radars: { M1: m1.recoveryPublicationBlocked ? radarForUser(m1.latestScan,{timeframe:"M1",marketMode:"REGULAR"}) : m1.latestScan, M5: m5.recoveryPublicationBlocked ? radarForUser(m5.latestScan,{timeframe:"M5",marketMode:"REGULAR"}) : m5.latestScan },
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
  const timeframe = normalizeHistoryFilter(req.query.timeframe, ["ALL", "M1", "M5"], "ALL");
  const recovery = normalizeHistoryFilter(req.query.recovery, ["ALL", "NONE", "G1"], "ALL");
  const marketFilter = normalizeHistoryFilter(req.query.market, ["ALL", "REGULAR", "OTC"], "ALL");
  const date = validDateKey(req.query.date) || saoPauloDateKey();
  const dayRows = rowsForDate(date);
  const scoped = prefs ? historyForProfile(dayRows,prefs) : dayRows;
  // Aplicar a regra após projetar o resultado para o Gale selecionado.
  // Assim o placar e as linhas visíveis usam exatamente o mesmo conjunto.
  const historySource = filterStaleM5RegularPendingHistory(scoped, {timeframe, marketMode:marketFilter});
  const filtered = hideConsecutiveLossesInHistoryRows(filterHistoryRows(historySource, { timeframe, recovery, market: marketFilter }));
  const rows = filtered.slice(offset, offset + limit);
  const stats = buildStats(filtered);
  res.set("Cache-Control", "no-store");
  res.json({
    rows,
    offset,
    limit,
    total: filtered.length,
    hasMore: offset + rows.length < filtered.length,
    stats: { ...stats, total: filtered.filter(x => ["WIN_DIRECT","WIN_G1","LOSS","DRAW"].includes(String(x.result))).length },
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
    recovery:"G1"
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
    [
      ...Object.values(engines).flatMap(e => [e.operation?.id, e.queuedDirect?.id]),
      operation?.id,
      queuedDirect?.id,
      priceAction.snapshot("M1","REGULAR")?.operation?.id,
      priceAction.snapshot("M1","OTC")?.operation?.id,
      priceAction.snapshot("M5","REGULAR")?.operation?.id,
      priceAction.snapshot("M5","OTC")?.operation?.id
    ].filter(Boolean).map(String)
  );

  const before = rowsForDate(date);
  const shouldDelete = row => {
    if (!row?.id || activeIds.has(String(row.id))) return false;
    const rowTf = String(row?.timeframe || row?.direct?.timeframe || "M1").toUpperCase();
    return historyRowDateKey(row) === date && (timeframe === "ALL" || rowTf === timeframe);
  };
  const removedIds = new Set(before.filter(shouldDelete).map(row => String(row.id)));
  const remaining = before.filter(row => !shouldDelete(row));

  // Cada limpeza por timeframe ganha seu próprio tombstone. Assim, limpar M1
  // e depois M5 (ou ALL e depois M1) nunca reabre registros da limpeza anterior.
  const previous = globalHistoryClears[date];
  const clears = previous?.clears && typeof previous.clears === "object"
    ? {...previous.clears}
    : previous?.clearedAt
      ? {[String(previous.timeframe || "ALL").toUpperCase()]: previous}
      : {};
  const record = {
    clearedAt: now(),
    timeframe,
    marketMode: "ALL",
    preservedIds: [...activeIds]
  };
  clears[timeframe] = record;
  globalHistoryClears[date] = {version:2, clears};
  try {
    persistGlobalHistoryClears();
  } catch (err) {
    if (previous === undefined) delete globalHistoryClears[date];
    else globalHistoryClears[date] = previous;
    throw err;
  }

  history = history.filter(row => !shouldDelete(row));
  const file = dailyHistoryFile(date);
  let archiveCompacted = true;
  try {
    if (remaining.length) writeDailyHistory(date, remaining);
    else if (file && fs.existsSync(file)) fs.unlinkSync(file);
  } catch (err) {
    // O tombstone já está persistido no volume: mesmo que a compactação física
    // falhe, rowsForDate continuará ocultando os registros após reinicialização.
    archiveCompacted = false;
    console.error("NEXUS_GLOBAL_HISTORY_ARCHIVE_COMPACTION_FAILED", JSON.stringify({date,timeframe,reason:String(err?.message||err).slice(0,160)}));
  }

  historyResetOperationId = null;
  saveState();
  return {
    ok:true,
    removed:removedIds.size,
    date,
    timeframe,
    scope:"ALL_ENGINES",
    archiveCompacted,
    operationPreserved:activeIds.size > 0,
    preservedIds:[...activeIds]
  };
}


function clearHistoryBeforeEpoch(dateValue, beforeEpochValue) {
  const date = validDateKey(dateValue);
  const beforeEpoch = Number(beforeEpochValue) || 0;
  if (!date || !beforeEpoch || saoPauloDateKey(beforeEpoch) !== date) {
    return {ok:false, removed:0, error:"invalid_date_or_cutoff"};
  }
  const activeIds = new Set([
    ...Object.values(engines).flatMap(e => [e.operation?.id, e.queuedDirect?.id]),
    operation?.id,
    queuedDirect?.id,
    priceAction.snapshot("M1","REGULAR")?.operation?.id,
    priceAction.snapshot("M1","OTC")?.operation?.id,
    priceAction.snapshot("M5","REGULAR")?.operation?.id,
    priceAction.snapshot("M5","OTC")?.operation?.id
  ].filter(Boolean).map(String));
  const before = rowsForDate(date);
  const shouldDelete = row => Boolean(row?.id) &&
    !activeIds.has(String(row.id)) &&
    historyRowDateKey(row) === date &&
    historyRowEpoch(row) <= beforeEpoch;
  const removedIds = new Set(before.filter(shouldDelete).map(row => String(row.id)));
  const remaining = before.filter(row => !shouldDelete(row));

  const previous = globalHistoryClears[date];
  const clears = previous?.clears && typeof previous.clears === "object"
    ? {...previous.clears}
    : previous?.clearedAt
      ? {[String(previous.timeframe || "ALL").toUpperCase()]: previous}
      : {};
  clears.ALL_BEFORE = {
    clearedAt: now(),
    beforeEpoch,
    timeframe: "ALL",
    marketMode: "ALL",
    preservedIds: [...activeIds]
  };
  globalHistoryClears[date] = {version:2, clears};
  persistGlobalHistoryClears();

  history = history.filter(row => !removedIds.has(String(row?.id || "")));
  const file = dailyHistoryFile(date);
  let archiveCompacted = true;
  try {
    if (remaining.length) writeDailyHistory(date, remaining);
    else if (file && fs.existsSync(file)) fs.unlinkSync(file);
  } catch (err) {
    archiveCompacted = false;
    console.error("NEXUS_HISTORY_CUTOFF_COMPACTION_FAILED", JSON.stringify({date,reason:String(err?.message||err).slice(0,160)}));
  }
  saveState();
  return {ok:true, removed:removedIds.size, date, beforeEpoch, archiveCompacted, preservedIds:[...activeIds]};
}

app.post("/api/history/clear-before", async (req, res) => {
  const admin = await requireAdminUser(req,res);
  if (!admin) return;
  if (String(req.body?.confirm || "") !== "CLEAR_HISTORY_BEFORE") {
    return res.status(400).json({ok:false,error:"confirmation_required"});
  }
  const date = validDateKey(req.body?.date);
  const clock = String(req.body?.through || "");
  if (!date || !/^([01]\\d|2[0-3]):[0-5]\\d$/.test(clock)) {
    return res.status(400).json({ok:false,error:"valid_date_and_hhmm_required"});
  }
  const cutoff = Date.parse(date + "T" + clock + ":00-03:00");
  if (!Number.isFinite(cutoff) || saoPauloDateKey(cutoff) !== date) {
    return res.status(400).json({ok:false,error:"invalid_cutoff"});
  }
  try {
    const result = clearHistoryBeforeEpoch(date,cutoff);
    if (!result.ok) throw new Error(result.error || "history_cutoff_failed");
    const readBack = rowsForDate(date);
    const stillBeforeCutoff = readBack.filter(row => historyRowEpoch(row) > 0 && historyRowEpoch(row) <= cutoff);
    const report = {
      ...result,
      through:clock,
      inclusive:true,
      remainingBeforeCutoff:stillBeforeCutoff.length,
      remainingBeforeCutoffIds:stillBeforeCutoff.map(row=>String(row.id)),
      verifiedAt:now()
    };
    securityLog("global_signal_history_cutoff_cleared",req,{
      date,through:clock,removed:result.removed,
      remainingBeforeCutoff:stillBeforeCutoff.length,
      preservedCount:result.preservedIds.length,
      adminUidHash:crypto.createHash("sha256").update(String(admin.uid||"")).digest("hex").slice(0,12)
    });
    return res.set("Cache-Control","no-store").json(report);
  } catch (err) {
    securityLog("global_signal_history_cutoff_clear_failed",req,{
      date,through:clock,reason:String(err?.message||err).slice(0,160)
    });
    return res.status(503).json({ok:false,error:"history_clear_persistence_failed"});
  }
});

app.post("/api/history/clear", async (req, res) => {
  const admin = await requireAdminUser(req,res);
  if (!admin) return;
  if (String(req.body?.confirm || "") !== "CLEAR_HISTORY") {
    return res.status(400).json({ok:false,error:"confirmation_required"});
  }
  const date = validDateKey(req.body?.date);
  if (!date) return res.status(400).json({ok:false,error:"valid_date_required"});
  const timeframe = normalizeHistoryFilter(req.body?.timeframe,["ALL","M1","M5"],"ALL");
  try {
    const result = clearHistoryByTimeframe(date,timeframe);
    securityLog("global_signal_history_cleared",req,{
      date,timeframe,removed:result.removed,archiveCompacted:result.archiveCompacted,
      preservedCount:result.preservedIds.length,
      adminUidHash:crypto.createHash("sha256").update(String(admin.uid||"")).digest("hex").slice(0,12)
    });
    return res.set("Cache-Control","no-store").json(result);
  } catch (err) {
    securityLog("global_signal_history_clear_failed",req,{date,timeframe,reason:String(err?.message||err).slice(0,160)});
    return res.status(503).json({ok:false,error:"history_clear_persistence_failed"});
  }
});


const REQUESTED_HISTORY_CLEANUP_20261210_11_MARKER = path.join(DATA_DIR,"nexus-history-cleanup-2026-12-10-full-2026-12-11-before-0840.done");
try {
  if (!fs.existsSync(REQUESTED_HISTORY_CLEANUP_20261210_11_MARKER)) {
    const day10 = clearHistoryByTimeframe("2026-12-10","ALL");
    const cutoff11 = Date.parse("2026-12-11T08:40:00-03:00");
    const day11 = clearHistoryBeforeEpoch("2026-12-11",cutoff11);
    if (!day11.ok) throw new Error(day11.error || "history_cutoff_failed");
    const report = {
      timezone:"America/Sao_Paulo",
      day10:{date:"2026-12-10",removed:day10.removed},
      day11:{date:"2026-12-11",through:"08:40:00",inclusive:true,removed:day11.removed,beforeEpoch:cutoff11},
      activeOperationsPreserved:true,
      at:now()
    };
    fs.writeFileSync(REQUESTED_HISTORY_CLEANUP_20261210_11_MARKER,JSON.stringify(report,null,2));
    console.log("NEXUS_REQUESTED_HISTORY_CLEANUP_20261210_11",JSON.stringify(report));
  }
} catch (err) {
  console.error("NEXUS_REQUESTED_HISTORY_CLEANUP_20261210_11_FAILED",String(err?.message||err));
}

// One-shot correction: the requested 2026-12-11 history cutoff is 20:40 Sao Paulo time,
// not 08:40. The earlier cutoff tombstone remains in force until this later cutoff
// is persisted; active operations are protected by clearHistoryBeforeEpoch.
const REQUESTED_HISTORY_CUTOFF_20261211_2040_MARKER = path.join(DATA_DIR,"nexus-history-cleanup-2026-12-11-through-2040-v1.done");
try {
  if (!fs.existsSync(REQUESTED_HISTORY_CUTOFF_20261211_2040_MARKER)) {
    const cutoff = Date.parse("2026-12-11T20:40:00-03:00");
    const result = clearHistoryBeforeEpoch("2026-12-11",cutoff);
    if (!result.ok) throw new Error(result.error || "history_cutoff_failed");
    const report = {
      timezone:"America/Sao_Paulo",date:"2026-12-11",through:"20:40:00",inclusive:true,
      removed:result.removed,activeOperationsPreserved:true,
      preservedActiveOperationIds:result.preservedIds,archiveCompacted:result.archiveCompacted,at:now()
    };
    fs.writeFileSync(REQUESTED_HISTORY_CUTOFF_20261211_2040_MARKER,JSON.stringify(report,null,2));
    console.log("NEXUS_REQUESTED_HISTORY_CUTOFF_20261211_2040",JSON.stringify(report));
  }
} catch (err) {
  console.error("NEXUS_REQUESTED_HISTORY_CUTOFF_20261211_2040_FAILED",String(err?.message||err));
}

// Reverification cleanup for 2026-12-10: the prior migration logged 415 removals,
// but the client still displayed rows. Reapply the durable ALL-engines tombstone,
// then audit the actual history projection after cleanup.
const REQUESTED_HISTORY_REVERIFY_20261210_MARKER = path.join(DATA_DIR,"nexus-history-cleanup-2026-12-10-reverify-v2.done");
try {
  if (!fs.existsSync(REQUESTED_HISTORY_REVERIFY_20261210_MARKER)) {
    const result = clearHistoryByTimeframe("2026-12-10","ALL");
    const remaining = rowsForDate("2026-12-10");
    const report = {
      date:"2026-12-10",timeframe:"ALL",removed:result.removed,
      remainingVisible:remaining.length,
      remainingIds:remaining.map(row=>String(row.id)),
      activeOperationsPreserved:true,archiveCompacted:result.archiveCompacted,
      verifiedAt:now()
    };
    fs.writeFileSync(REQUESTED_HISTORY_REVERIFY_20261210_MARKER,JSON.stringify(report,null,2));
    console.log("NEXUS_REQUESTED_HISTORY_REVERIFY_20261210",JSON.stringify(report));
  }
} catch (err) {
  console.error("NEXUS_REQUESTED_HISTORY_REVERIFY_20261210_FAILED",String(err?.message||err));
}

// One-shot durable repair: parse legacy split date/time fields, then clear the exact requested range.
// Both dates use the same active-operation protection and persistent archive compaction.
const REQUESTED_HISTORY_CLEANUP_SPLIT_FIELDS_20261210_11_MARKER = path.join(DATA_DIR,"nexus-history-cleanup-2026-12-10-full-2026-12-11-through-2040-split-fields-v2.done");
try {
  if (!fs.existsSync(REQUESTED_HISTORY_CLEANUP_SPLIT_FIELDS_20261210_11_MARKER)) {
    const day10 = clearHistoryBeforeEpoch("2026-12-10",Date.parse("2026-12-10T23:59:59.999-03:00"));
    const day11 = clearHistoryBeforeEpoch("2026-12-11",Date.parse("2026-12-11T20:40:00-03:00"));
    if (!day10.ok || !day11.ok) throw new Error(day10.error || day11.error || "history_cutoff_failed");
    const remaining10 = rowsForDate("2026-12-10");
    const remaining11 = rowsForDate("2026-12-11");
    const report = {
      timezone:"America/Sao_Paulo",
      day10:{date:"2026-12-10",removed:day10.removed,remaining:remaining10.length},
      day11:{date:"2026-12-11",through:"20:40:00",inclusive:true,removed:day11.removed,remaining:remaining11.length},
      activeOperationsPreserved:true,
      archiveCompacted:day10.archiveCompacted && day11.archiveCompacted,
      verifiedAt:now()
    };
    fs.writeFileSync(REQUESTED_HISTORY_CLEANUP_SPLIT_FIELDS_20261210_11_MARKER,JSON.stringify(report,null,2));
    console.log("NEXUS_REQUESTED_HISTORY_CLEANUP_SPLIT_FIELDS_VERIFIED",JSON.stringify(report));
  }
} catch (err) {
  console.error("NEXUS_REQUESTED_HISTORY_CLEANUP_SPLIT_FIELDS_FAILED",String(err?.message||err));
}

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
  if (!op || op.internalRecovery === true) return null;
  const mode = String(prefs?.marketMode || "REGULAR").toUpperCase();
  const isOtc = Boolean(op?.isOtc) || String(op?.asset || "").toUpperCase().endsWith("-OTC");
  if (mode === "REGULAR" && isOtc) return null;
  if (mode === "OTC" && !isOtc) return null;

  // Recovery belongs to the operation from the instant it was created.
  // Changing the selector must never hide, downgrade or reroute an active G1/G2.
  return op;
}

function radarForUser(scanState, prefs) {
  const engineState = engineData(prefs.timeframe, prefs);  if (engineState?.recoveryPublicationBlocked === true || engineState?.operation?.internalRecovery === true || engineState?.queuedDirect?.internalRecovery === true) {
    return {...(scanState || {}), timeframe:prefs.timeframe, signalAccepted:false,
      signalRejectedReason:"recovery_signal_hidden", best:null, opportunities:[]};
  }
  if (!scanState) {
    const state=engineData(prefs.timeframe,prefs);
    const op=state.queuedDirect||state.operation;
    const stage=op?.status==="MG1"?op.g1:op?.direct;
    // A sequence migrated during deployment already has an official signal.
    // Keep its radar visible until this profile performs its first new scan.
    scanState={timeframe:prefs.timeframe,generatedAt:Number(stage?.generatedAt||0),
      entryAt:Number(stage?.entryAt||0),opportunities:stage?[stage]:[],
      signalAccepted:Boolean(stage),signalRejectedReason:stage?null:"awaiting_first_scan"};
  }
  const mode = String(prefs?.marketMode || "REGULAR").toUpperCase();

  const isOtcAsset = asset =>
    Boolean(market?.[asset]?.isOtc) || String(asset || "").toUpperCase().endsWith("-OTC");

  const wants = asset => {
    const isOtc = isOtcAsset(asset);
    if (mode === "REGULAR") return !isOtc;
    if (mode === "OTC") return isOtc;
    return true;
  };

  const monitoredAssets = [...new Set(ACTIVES.values())].filter(wants).filter(a=>
    prefs.timeframe === "M5" ? m5MarketIsFresh(a) : marketIsFresh(a));
  const opportunities = Array.isArray(scanState.opportunities)
    ? scanState.opportunities.filter(o => wants(o?.asset))
    : [];

  // Nunca reaproveita o best de outro mercado. O card principal e o Radar
  // recebem o melhor candidato do modo que ESTE usuário escolheu.
  const best = opportunities[0] || null;

  return {
    ...scanState,
    monitored: monitoredAssets.length,
    regularMonitored: monitoredAssets.filter(a => !isOtcAsset(a)).length,
    otcMonitored: monitoredAssets.filter(a => isOtcAsset(a)).length,
    candidateCount: opportunities.length,
    opportunities,
    best,
    marketMode: mode
  };
}

function userSnapshot(prefs,uid=null,isAdmin=false) {
  // H1 Reteste removido; somente Mercado e OTC usam o snapshot principal.
  requestChartCandleRefresh(prefs);
  const tf = prefs.timeframe === "M5" ? "M5" : "M1";
  const today=saoPauloDateKey();
  const profileRows=filterM5RegularHistoryAfterReset(
    filterManuallyExcludedHistory(
      historyForProfile(rowsForDate(today),prefs),
      {date:today,timeframe:prefs.timeframe,marketMode:prefs.marketMode,market:prefs.marketMode}
    ),
    {date:today,timeframe:prefs.timeframe,marketMode:prefs.marketMode}
  );
  const userRows = filterHistoryRows(applyUserHistoryClear(profileRows,uid,today,prefs.timeframe,prefs.marketMode,isAdmin),{
    timeframe:prefs.timeframe,recovery:"ALL",market:prefs.marketMode
  });
  // Inclui M1 e M5 no snapshot contínuo para atualizar ambos os históricos
  // sem consultas independentes ao endpoint de histórico.
  const historiesByTimeframe={};
  const historyMetaByTimeframe={};
  for(const historyTf of ["M1","M5"]){
    const historyPrefs={...prefs,timeframe:historyTf};
    const rowsForTf=filterM5RegularHistoryAfterReset(
      filterManuallyExcludedHistory(
        historyForProfile(rowsForDate(today),historyPrefs),
        {date:today,timeframe:historyTf,marketMode:prefs.marketMode,market:prefs.marketMode}
      ),
      {date:today,timeframe:historyTf,marketMode:prefs.marketMode}
    );
    const visibleRows=filterHistoryRows(
      applyUserHistoryClear(rowsForTf,uid,today,historyTf,prefs.marketMode,isAdmin),
      {timeframe:historyTf,recovery:"ALL",market:prefs.marketMode}
    );
    historiesByTimeframe[historyTf]=visibleRows.slice(0,SNAPSHOT_HISTORY_LIMIT);
    historyMetaByTimeframe[historyTf]={retainedToday:visibleRows.length,snapshotLimit:SNAPSHOT_HISTORY_LIMIT};
  }
  return {
    nexus:"online",
    version:"3.27.7",
    module:"Commercial Web/PWA • 4 isolated engines (REGULAR/OTC × M1/M5)",
    connected,
    time:now(),
    latestBotExecutionResult:latestBotExecutionResult(uid),
    radarResults:radarResultsForUser(uid),
    config:{
      timeframe:prefs.timeframe,
      recovery:prefs.recovery,
      marketMode:prefs.marketMode,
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
    historiesByTimeframe,
    hiddenIds:[...historyDeletionTombstones],
    historyMeta:{retainedToday:userRows.length,rollingRetention:history.length,retentionLimit:HISTORY_RETENTION,snapshotLimit:SNAPSHOT_HISTORY_LIMIT},
    historyMetaByTimeframe,
    stats:buildStats(userRows),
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
    radar:radarForUser(engineData(tf,prefs).latestScan,prefs),
    radars:{
      M1:radarForUser(engineData("M1",prefs).latestScan,{...prefs,timeframe:"M1"}),
      M5:radarForUser(engineData("M5",prefs).latestScan,{...prefs,timeframe:"M5"})
    },
    chart:snapshotChart(tf,prefs),
    charts:{M1:snapshotChart("M1",prefs),M5:snapshotChart("M5",prefs)},
    engineStatus:{
      M1:engineStatusForUser("M1",prefs),
      M5:engineStatusForUser("M5",prefs)
    },
    m5RegularResetAt:M5_REGULAR_ENGINE_RESET_AT,
    m5RegularResetDate:M5_REGULAR_ENGINE_RESET_DATE
  };
}

function userLiveSnapshot(prefs,uid=null,isAdmin=false) {
  const tf=prefs.timeframe==="M5"?"M5":"M1";
  const mode=prefs.marketMode;
  const m1Prefs={...prefs,timeframe:"M1"};
  const m5Prefs={...prefs,timeframe:"M5"};
  // Mantém os gráficos reais atualizados sem carregar o snapshot histórico completo.
  requestChartCandleRefresh(m1Prefs);
  requestChartCandleRefresh(m5Prefs);
  const charts={M1:snapshotChart("M1",m1Prefs),M5:snapshotChart("M5",m5Prefs)};
  return {
    nexus:"online",
    version:"3.27.7",
    connected,
    time:now(),
    todayKey:saoPauloDateKey(),
    hiddenIds:[...historyDeletionTombstones],
    radarResults:radarResultsForUser(uid),
    config:{timeframe:prefs.timeframe,recovery:prefs.recovery,marketMode:mode,otc:mode!=="REGULAR",mg1:prefs.recovery!=="NONE"},
    operation:operationForUser(engineData(tf,prefs).queuedDirect||engineData(tf,prefs).operation,prefs),
    operations:{
      M1:operationForUser(engineData("M1",prefs).queuedDirect||engineData("M1",prefs).operation,prefs),
      M5:operationForUser(engineData("M5",prefs).queuedDirect||engineData("M5",prefs).operation,prefs)
    },
    pairRecovery:engineData(tf,prefs).pairRecovery,
    pairRecoveries:{M1:engineData("M1",prefs).pairRecovery,M5:engineData("M5",prefs).pairRecovery},
    radar:radarForUser(engineData(tf,prefs).latestScan,prefs),
    radars:{
      M1:radarForUser(engineData("M1",prefs).latestScan,{...prefs,timeframe:"M1"}),
      M5:radarForUser(engineData("M5",prefs).latestScan,{...prefs,timeframe:"M5"})
    },
    chart:charts[tf],
    charts,
    engineStatus:{M1:engineStatusForUser("M1",prefs),M5:engineStatusForUser("M5",prefs)}
  };
}
async function serveUserLiveSnapshot(req,res) {
  const user=await requireFirebaseUser(req,res);
  if(!user)return;
  const savedPrefs=getUserPrefs(user.uid);
  const prefs={...savedPrefs};
  const requestedTf=String(req.query?.timeframe||"").toUpperCase();
  const requestedMarket=String(req.query?.marketMode||"").toUpperCase();
  const requestedRecovery=String(req.query?.recovery||"").toUpperCase();
  if(["M1","M5"].includes(requestedTf))prefs.timeframe=requestedTf;
  if(["REGULAR","OTC"].includes(requestedMarket))prefs.marketMode=requestedMarket;
  if(["NONE","G1"].includes(requestedRecovery))prefs.recovery=requestedRecovery;
  res.set("Cache-Control","no-store").json(userLiveSnapshot(prefs,user.uid));
}
async function serveUserSnapshot(req,res) {
  const user = await requireFirebaseUser(req,res);
  if (!user) return;
  const email=String(user?.decoded?.email||"").trim().toLowerCase();
  const isAdmin=user?.decoded?.admin===true||String(user?.decoded?.role||"").toLowerCase()==="admin"||ENV_ADMIN_UIDS.has(String(user.uid||""))||ENV_ADMIN_EMAILS.has(email);
  // O primeiro snapshot usa as preferências declaradas pelo cliente nesta
  // requisição, sem esperar a gravação assíncrona de /web-api/config.
  // Isso mantém a leitura imediata correta ao reabrir o app ou trocar de mercado.
  const savedPrefs=getUserPrefs(user.uid);
  const prefs={...savedPrefs};
  const requestedTf=String(req.query?.timeframe||"").toUpperCase();
  const requestedMarket=String(req.query?.marketMode||"").toUpperCase();
  const requestedRecovery=String(req.query?.recovery||"").toUpperCase();
  if(["M1","M5"].includes(requestedTf))prefs.timeframe=requestedTf;
  if(["REGULAR","OTC"].includes(requestedMarket))prefs.marketMode=requestedMarket;
  if(["NONE","G1"].includes(requestedRecovery))prefs.recovery=requestedRecovery;
  res.set("Cache-Control","no-store").json(userSnapshot(prefs,user.uid,isAdmin));
}
app.get("/api/user-snapshot",serveUserSnapshot);
app.get("/api/quotex-snapshot",requireCommercialAccess,(req,res)=>{
  const tf=String(req.query.timeframe||"M1").toUpperCase()==="M5"?"M5":"M1";
  const mode="OTC";
  res.set("Cache-Control","no-store").json(quotexFeed.snapshot(tf,mode));
});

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
    operation: (engineData(config.timeframe).queuedDirect || engineData(config.timeframe).operation)?.internalRecovery ? null : (engineData(config.timeframe).queuedDirect || engineData(config.timeframe).operation),
    operations: { M1: (engineData("M1").queuedDirect || engineData("M1").operation)?.internalRecovery ? null : (engineData("M1").queuedDirect || engineData("M1").operation), M5: (engineData("M5").queuedDirect || engineData("M5").operation)?.internalRecovery ? null : (engineData("M5").queuedDirect || engineData("M5").operation) },
    pairRecovery: engineData(config.timeframe).pairRecovery,
    pairRecoveries: { M1: engineData("M1").pairRecovery, M5: engineData("M5").pairRecovery },
    cooldownUntil: 0,
    todayKey: saoPauloDateKey(),
    historyDays: listHistoryDays(),
    history: filterM5RegularHistoryAfterReset(rowsForDate(saoPauloDateKey()),{date:saoPauloDateKey()}).slice(0, SNAPSHOT_HISTORY_LIMIT),
    historyMeta: { retainedToday: filterM5RegularHistoryAfterReset(rowsForDate(saoPauloDateKey()),{date:saoPauloDateKey()}).length, rollingRetention: history.length, retentionLimit: HISTORY_RETENTION, snapshotLimit: SNAPSHOT_HISTORY_LIMIT },
    stats: buildStats(filterM5RegularHistoryAfterReset(rowsForDate(saoPauloDateKey()),{date:saoPauloDateKey()})),
    statsByStrategy: buildStatsMatrix(filterM5RegularHistoryAfterReset(rowsForDate(saoPauloDateKey()),{date:saoPauloDateKey()})),
    market,
    radar: radarForUser(engineData(config.timeframe).latestScan,{timeframe:config.timeframe,marketMode:config.marketMode}),
    radars: { M1: radarForUser(engineData("M1").latestScan,{timeframe:"M1",marketMode:"REGULAR"}), M5: radarForUser(engineData("M5").latestScan,{timeframe:"M5",marketMode:"REGULAR"}) },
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
  for (const [field,allowed] of Object.entries({timeframe:["M1","M5"],marketMode:["OTC","REGULAR"],recovery:["NONE","G1"]})) {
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
    runSignalSchedulerTick();
  } finally { leaveEngine(); }
  const engine=engineData(prefs.timeframe,prefs);
  const current=engine.queuedDirect||engine.operation;
  res.set("Cache-Control","no-store").json({ok:true,operation:current?.internalRecovery===true?null:current});
}
app.post("/api/rescan", rescanForUser);

// Web and Android now use the same authenticated configuration and execution state.
app.use("/web-api",(req,res,next)=>{
  const origin=String(req.headers.origin||"");
  if(origin && !allowedWebOrigin(origin)){
    securityLog("web_origin_blocked",req,{origin:origin.slice(0,160)});
    return res.status(403).json({ok:false,error:"origin_not_allowed"});
  }
  // Per-session budget for normal multi-panel sync and reconnect bursts.
  const limit=req.method==="GET" ? 600 : 180;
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
  if(existing?.uid&&existing.uid!==user.uid){
    securityLog("device_secondary_account_blocked",req);
    return res.status(409).json({ok:false,error:"secondary_account_not_allowed"});
  }
  const otherDevices=Object.values(accountBindings).filter(x=>x?.uid===user.uid&&String(x?.deviceFingerprint||"")!==fp);
  const policy=await adminDevicePolicy(user);
  const maxDevices=Math.max(1,Math.min(MAX_DEVICES_PER_ACCOUNT,Number(policy.maxDevices)||MAX_DEVICES_PER_ACCOUNT));
  if(!policy.exemptDeviceLimit&&!existing&&otherDevices.length>=maxDevices){
    securityLog("account_device_limit",req,{count:otherDevices.length,max:maxDevices});
    return res.status(409).json({ok:false,error:"account_device_limit_reached",maxDevices});
  }
  const rec={uid:user.uid,deviceFingerprint:fp,publicKeyHash:crypto.createHash("sha256").update(publicKey).digest("hex"),
    firstBoundAt:Number(existing?.firstBoundAt||now()),lastSeenAt:now()};
  try{
    const next={...accountBindings,[fp]:rec},tmp=ACCOUNT_LEDGER_FILE+".tmp";
    fs.writeFileSync(tmp,JSON.stringify(next,null,2));fs.renameSync(tmp,ACCOUNT_LEDGER_FILE);accountBindings=next;
    res.json({ok:true,deviceFingerprint:fp,maxDevices});
  }catch(e){res.status(500).json({ok:false,error:"device_bind_failed"});}
}
app.post("/web-api/device/challenge",rateLimit("device_challenge",12,600000),webDeviceChallenge);
app.post("/web-api/access/trial/activate",rateLimit("trial_activate",6,3600000),webTrialActivate);
app.get("/web-api/access/status",webAccessStatus);
// IP antifraud throttle: temporary hourly ceiling only; device ownership remains the actual account restriction.
app.post("/web-api/account/device/bind",rateLimit("device_bind",12,3600000),webAccountBind);

app.post("/web-api/session/end",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const revokedBefore=revokeSessionsForUid(user.uid);
  securityLog("session_revoked_by_user",req,{uidHash:crypto.createHash("sha256").update(user.uid).digest("hex").slice(0,12)});
  res.set("Cache-Control","no-store").json({ok:true,revokedBefore});
});
app.post("/web-api/admin/access/invalidate/:uid",async(req,res)=>{const user=await requireAdminUser(req,res);if(!user)return;const uid=String(req.params.uid||"").trim();if(!uid)return res.status(400).json({ok:false,error:"invalid_uid"});commercialAccessCache.delete(uid);res.set("Cache-Control","no-store").json({ok:true,uid});});
function firestoreEncodeAdminValue(value){
  if(value===null)return {nullValue:null};
  if(typeof value==="boolean")return {booleanValue:value};
  if(typeof value==="number")return Number.isInteger(value)?{integerValue:String(value)}:{doubleValue:value};
  return {stringValue:String(value)};
}
function firestoreDecodeAdminValue(value){
  if(!value||typeof value!=="object")return null;
  if(value.mapValue)return Object.fromEntries(Object.entries(value.mapValue.fields||{}).map(([k,v])=>[k,firestoreDecodeAdminValue(v)]));
  if(value.arrayValue)return (value.arrayValue.values||[]).map(firestoreDecodeAdminValue);
  return firestoreScalar(value);
}
function firestoreDecodeAdminDocument(doc){
  const out={};
  for(const [k,v] of Object.entries(doc?.fields||{}))out[k]=firestoreDecodeAdminValue(v);
  return out;
}
async function firestoreListAdminCollection(collection){
  const sa=readFirebaseServiceAccount(),token=await getFirestoreAccessToken();
  if(!sa?.project_id||!token)throw new Error("firestore_admin_unavailable");
  const body=JSON.stringify({structuredQuery:{from:[{collectionId:collection}],limit:1000}});
  const rows=await httpsJson("https://firestore.googleapis.com/v1/projects/"+encodeURIComponent(sa.project_id)+"/databases/(default)/documents:runQuery",{
    method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}
  },body);
  return (Array.isArray(rows)?rows:[]).map(x=>x.document).filter(Boolean).map(doc=>({id:String(doc.name||"").split("/").pop(),...firestoreDecodeAdminDocument(doc)}));
}
async function firestorePatchAdminDocument(collection,id,values){
  const sa=readFirebaseServiceAccount(),token=await getFirestoreAccessToken();
  if(!sa?.project_id||!token)throw new Error("firestore_admin_unavailable");
  const keys=Object.keys(values||{}).filter(k=>/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k));
  if(!keys.length)throw new Error("no_fields_to_update");
  const fields=Object.fromEntries(keys.map(k=>[k,firestoreEncodeAdminValue(values[k])]));
  const body=JSON.stringify({fields});
  const base="https://firestore.googleapis.com/v1/projects/"+encodeURIComponent(sa.project_id)+"/databases/(default)/documents/";
  const existing=await firestoreDocument(collection,id);
  if(!existing){
    return httpsJson(base+encodeURIComponent(collection)+"?documentId="+encodeURIComponent(id),{
      method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}
    },body);
  }
  const params=keys.map(k=>"updateMask.fieldPaths="+encodeURIComponent(k)).join("&");
  return httpsJson(base+encodeURIComponent(collection)+"/"+encodeURIComponent(id)+"?"+params,{
    method:"PATCH",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}
  },body);
}
let nexusAdminAudit=[];
const NEXUS_ADMIN_AUDIT_FILE=path.join(DATA_DIR,"nexus-admin-audit.json");
try{if(fs.existsSync(NEXUS_ADMIN_AUDIT_FILE)){const saved=JSON.parse(fs.readFileSync(NEXUS_ADMIN_AUDIT_FILE,"utf8"));if(Array.isArray(saved))nexusAdminAudit=saved;}}catch(e){console.error("NEXUS ADMIN AUDIT load:",e.message);}
function recordNexusAdminAudit(action,target,detail,user){
  nexusAdminAudit=[{at:now(),action:String(action),target:String(target||""),detail:detail&&typeof detail==="object"?detail:{},adminUidHash:crypto.createHash("sha256").update(String(user?.uid||"")).digest("hex").slice(0,12)},...nexusAdminAudit].slice(0,1000);
  try{const tmp=NEXUS_ADMIN_AUDIT_FILE+".tmp";fs.writeFileSync(tmp,JSON.stringify(nexusAdminAudit,null,2));fs.renameSync(tmp,NEXUS_ADMIN_AUDIT_FILE);}catch(e){console.error("NEXUS ADMIN AUDIT save:",e.message);}
}
async function firebaseAdminListUsers(){
  const sa=readFirebaseServiceAccount(),token=await getIdentityToolkitAccessToken();
  if(!sa?.project_id||!token)throw new Error("firebase_admin_unavailable");
  const users=[];
  let nextPageToken="";
  const seenPageTokens=new Set();
  do{
    const payload={returnUserInfo:true,maxResults:1000};
    if(nextPageToken)payload.nextPageToken=nextPageToken;
    const result=await httpsJson("https://identitytoolkit.googleapis.com/v1/projects/"+encodeURIComponent(sa.project_id)+"/accounts:query",{
      method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"}
    },JSON.stringify(payload));
    users.push(...(result.users||result.userInfo||[]));
    const next=String(result.nextPageToken||"");
    if(!next||seenPageTokens.has(next))break;
    seenPageTokens.add(next);
    nextPageToken=next;
  }while(nextPageToken);
  return users.map(u=>({
    uid:String(u.localId||u.local_id||""),email:String(u.email||""),name:String(u.displayName||u.display_name||""),
    customAttributes:String(u.customAttributes||u.custom_attributes||""),
    disabled:Boolean(u.disabled),createdAt:Number(u.createdAt||u.created_at||0),lastLoginAt:Number(u.lastLoginAt||u.last_login_at||0)
  })).filter(u=>u.uid);
}
let nexusAdminDashboardCache=null,nexusAdminDashboardCacheAt=0,nexusAdminDashboardPending=null;
app.get("/web-api/admin/dashboard",async(req,res)=>{
  const admin=await requireAdminUser(req,res);if(!admin)return;
  const now=Date.now();
  if(nexusAdminDashboardCache&&now-nexusAdminDashboardCacheAt<15000){
    return res.set("Cache-Control","no-store").json(nexusAdminDashboardCache);
  }
  const request=nexusAdminDashboardPending||(nexusAdminDashboardPending=(async()=>{
    const [users,subs,admins]=await Promise.all([
      firebaseAdminListUsers(),
      firestoreListAdminCollection("subscriptions"),
      firestoreListAdminCollection("admins")
    ]);
    const subMap=new Map(subs.map(x=>[x.id,x]));
    const adminMap=new Map(admins.filter(x=>x.active===true&&String(x.role||"").toLowerCase()==="admin").map(x=>[x.id,x]));
    const rows=users.map(u=>{
      const sub=subMap.get(u.uid)||{},subEndsAt=subscriptionEndAt(sub);
      const linkedFingerprint=Object.keys(accountBindings||{}).find(fp=>String(accountBindings[fp]?.uid||"")===u.uid)||"";
      const trial=deviceTrials["uid:"+u.uid]||deviceTrials[linkedFingerprint]||{};
      const trialEndsAt=Number(trial.endsAt||0);
      const hasSubscription=sub.active===true||["active","trialing"].includes(String(sub.status||"").toLowerCase());
      const endsAt=hasSubscription?subEndsAt:trialEndsAt;
      let claims={};
      try{claims=JSON.parse(String(u.customAttributes||"{}"))||{};}catch(_){}
      const email=String(u.email||"").trim().toLowerCase();
      const isAdmin=adminMap.has(u.uid)||ENV_ADMIN_UIDS.has(u.uid)||ENV_ADMIN_EMAILS.has(email)||claims.admin===true||String(claims.role||"").toLowerCase()==="admin";
      const status=u.disabled?"BLOCKED":isAdmin?"ADMIN":hasSubscription?(endsAt&&endsAt<Date.now()?"EXPIRED":"ACTIVE"):trialEndsAt>Date.now()?"TRIAL":(trial.trialConsumedAt||trial.startedAt)?"EXPIRED":"NONE";
      return {...u,plan:String(isAdmin?"ADMIN":sub.plan||sub.product||(status==="TRIAL"?"TESTE":"")),endsAt,status,subscriptionActive:hasSubscription};
    });
    const devices=Object.values(accountBindings||{}).map(x=>({uid:String(x.uid||""),fingerprint:String(x.deviceFingerprint||""),firstBoundAt:Number(x.firstBoundAt||0),lastSeenAt:Number(x.lastSeenAt||0)})).filter(x=>x.uid);
    const counts={total:rows.length,active:rows.filter(x=>x.status==="ACTIVE").length,admins:rows.filter(x=>x.status==="ADMIN").length,expired:rows.filter(x=>x.status==="EXPIRED").length,blocked:rows.filter(x=>x.status==="BLOCKED").length,trial:rows.filter(x=>x.status==="NONE").length};
    const data={ok:true,users:rows,devices,counts};
    nexusAdminDashboardCache=data;nexusAdminDashboardCacheAt=Date.now();
    return data;
  })());
  try{
    const data=await request;
    return res.set("Cache-Control","no-store").json(data);
  }catch(err){
    securityLog("admin_dashboard_failed",req,{reason:String(err?.message||err).slice(0,120)});
    if(nexusAdminDashboardCache&&Date.now()-nexusAdminDashboardCacheAt<120000){
      return res.set("Cache-Control","no-store").json({...nexusAdminDashboardCache,stale:true});
    }
    return res.status(503).set("Cache-Control","no-store").json({ok:false,error:"admin_dashboard_unavailable"});
  }finally{
    if(nexusAdminDashboardPending===request)nexusAdminDashboardPending=null;
  }
});
app.patch("/web-api/admin/subscriptions/:uid",async(req,res)=>{
  const admin=await requireAdminUser(req,res);if(!admin)return;
  const uid=String(req.params.uid||"").trim();
  if(!uid||uid.length>128)return res.status(400).json({ok:false,error:"invalid_uid"});
  const active=req.body?.active===true;
  const plan=String(req.body?.plan||"PREMIUM").trim().slice(0,64)||"PREMIUM";
  const endsAt=Number(req.body?.endsAt||0);
  if(active&&(!Number.isFinite(endsAt)||endsAt<=Date.now()))return res.status(400).json({ok:false,error:"invalid_subscription_end"});
  try{
    const values={active,status:active?"active":"suspended",plan,updatedAt:now(),endsAt};
    if(active)values.startedAt=now();
    await firestorePatchAdminDocument("subscriptions",uid,values);
    nexusAdminDashboardCache=null;nexusAdminDashboardCacheAt=0;
    commercialAccessCache.delete(uid);
    recordNexusAdminAudit(active?"subscription_granted":"subscription_suspended",uid,{plan,endsAt},admin);
    res.set("Cache-Control","no-store").json({ok:true,uid,active,plan,endsAt});
  }catch(err){
    securityLog("admin_subscription_update_failed",req,{reason:String(err?.message||err).slice(0,120)});
    res.status(503).json({ok:false,error:"subscription_update_failed"});
  }
});
let nexusAdminAuditIdentityCache=null,nexusAdminAuditIdentityCacheAt=0,nexusAdminAuditIdentityPending=null;
async function nexusAdminAuditIdentityMaps(){
  if(nexusAdminAuditIdentityCache&&Date.now()-nexusAdminAuditIdentityCacheAt<60000)return nexusAdminAuditIdentityCache;
  if(nexusAdminAuditIdentityPending)return nexusAdminAuditIdentityPending;
  const request=firebaseAdminListUsers().then(users=>{
    const byUid=new Map(),byHash=new Map();
    for(const user of users){
      byUid.set(String(user.uid),user);
      const uidHash=crypto.createHash("sha256").update(String(user.uid)).digest("hex").slice(0,12);
      byHash.set(uidHash,user);
    }
    const maps={byUid,byHash};
    nexusAdminAuditIdentityCache=maps;nexusAdminAuditIdentityCacheAt=Date.now();
    return maps;
  }).finally(()=>{if(nexusAdminAuditIdentityPending===request)nexusAdminAuditIdentityPending=null;});
  nexusAdminAuditIdentityPending=request;
  return request;
}
app.get("/web-api/admin/audit",async(req,res)=>{
  const admin=await requireAdminUser(req,res);if(!admin)return;
  const limit=Math.max(1,Math.min(200,Number(req.query?.limit)||100));
  let identities=null;
  try{identities=await nexusAdminAuditIdentityMaps();}
  catch(err){securityLog("admin_audit_identity_enrichment_failed",req,{reason:String(err?.message||err).slice(0,120)});}
  const items=nexusAdminAudit.slice(0,limit).map(item=>{
    const targetUid=String(item.target||"");
    const target=identities?.byUid.get(targetUid)||null;
    const actor=identities?.byHash.get(String(item.adminUidHash||""))||null;
    const account=user=>user?{uid:String(user.uid||""),name:String(user.name||""),email:String(user.email||"")}:null;
    return {...item,targetAccount:account(target),adminAccount:account(actor)};
  });
  res.set("Cache-Control","no-store").json({ok:true,items,identitiesAvailable:Boolean(identities)});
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

// NEXUS announcements: persistent Cloud inbox, independent from signal push.
const NEXUS_NOTICES_FILE=path.join(DATA_DIR,"nexus-announcements.json");
let nexusNoticeState={items:[],readBy:{}};
try{
  if(fs.existsSync(NEXUS_NOTICES_FILE)){
    const saved=JSON.parse(fs.readFileSync(NEXUS_NOTICES_FILE,"utf8"));
    if(saved&&typeof saved==="object"){
      nexusNoticeState={items:Array.isArray(saved.items)?saved.items:[],readBy:saved.readBy&&typeof saved.readBy==="object"?saved.readBy:{}};
    }
  }
}catch(err){console.error("NEXUS NOTICES load:",err.message);}
function persistNexusNotices(){
  fs.mkdirSync(DATA_DIR,{recursive:true});
  const tmp=NEXUS_NOTICES_FILE+".tmp";
  fs.writeFileSync(tmp,JSON.stringify(nexusNoticeState,null,2));
  fs.renameSync(tmp,NEXUS_NOTICES_FILE);
}
function activeNexusNotices(){
  return nexusNoticeState.items.filter(item=>item&&!item.archivedAt).sort((a,b)=>Number(b.createdAt||0)-Number(a.createdAt||0));
}
function nexusUnreadCount(uid,items=activeNexusNotices()){
  const read=new Set(Array.isArray(nexusNoticeState.readBy[String(uid||"")])?nexusNoticeState.readBy[String(uid||"")]:[]);
  return items.reduce((total,item)=>total+(read.has(String(item.id))?0:1),0);
}
app.get("/web-api/admin/notifications",async(req,res)=>{
  const user=await requireAdminUser(req,res);if(!user)return;
  res.set("Cache-Control","no-store").json({ok:true,items:activeNexusNotices()});
});
app.post("/web-api/admin/notifications",async(req,res)=>{
  const user=await requireAdminUser(req,res);if(!user)return;
  const title=String(req.body?.title||"").trim().slice(0,100);
  const message=String(req.body?.message||"").trim().slice(0,1000);
  const kind=["info","success","warning"].includes(String(req.body?.kind||"").toLowerCase())?String(req.body.kind).toLowerCase():"info";
  if(!title||!message)return res.status(400).json({ok:false,error:"title_and_message_required"});
  const item={id:crypto.randomUUID(),title,message,kind,createdAt:now(),createdBy:String(user.uid||""),archivedAt:0};
  nexusNoticeState.items=[item,...nexusNoticeState.items].slice(0,1000);
  persistNexusNotices();
  res.set("Cache-Control","no-store").status(201).json({ok:true,item});
});
app.delete("/web-api/admin/notifications/:id",async(req,res)=>{
  const user=await requireAdminUser(req,res);if(!user)return;
  const id=String(req.params.id||"");
  const item=nexusNoticeState.items.find(entry=>String(entry?.id||"")===id);
  if(!item)return res.status(404).json({ok:false,error:"notice_not_found"});
  item.archivedAt=now();
  persistNexusNotices();
  res.set("Cache-Control","no-store").json({ok:true});
});
app.get("/web-api/notifications",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const items=activeNexusNotices();
  const readIds=Array.isArray(nexusNoticeState.readBy[String(user.uid)])?nexusNoticeState.readBy[String(user.uid)]:[];
  res.set("Cache-Control","no-store").json({ok:true,items,readIds,unreadCount:nexusUnreadCount(user.uid,items)});
});
app.post("/web-api/notifications/:id/read",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const id=String(req.params.id||"");
  if(!activeNexusNotices().some(item=>String(item.id)===id))return res.status(404).json({ok:false,error:"notice_not_found"});
  const uid=String(user.uid),read=Array.isArray(nexusNoticeState.readBy[uid])?[...nexusNoticeState.readBy[uid]]:[];
  if(!read.includes(id))read.push(id);
  nexusNoticeState.readBy[uid]=read;
  persistNexusNotices();
  const items=activeNexusNotices();
  res.set("Cache-Control","no-store").json({ok:true,unreadCount:nexusUnreadCount(uid,items)});
});

app.get("/web-api/live-snapshot",requireCommercialAccess,serveUserLiveSnapshot);
app.get("/web-api/snapshot",requireCommercialAccess,serveUserSnapshot);
app.get("/web-api/quotex-snapshot",requireCommercialAccess,(req,res)=>{
  const tf=String(req.query.timeframe||"M1").toUpperCase()==="M5"?"M5":"M1";
  const mode=String(req.query.marketMode||"REGULAR").toUpperCase()==="OTC"?"OTC":"REGULAR";
  res.set("Cache-Control","no-store").json(quotexFeed.snapshot(tf,mode));
});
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
// Exclusões pontuais solicitadas pelo administrador: não entram na lista nem nos placares.
const MANUALLY_EXCLUDED_HISTORY_ENTRIES = [
  // Correções anteriores preservadas.
  {date:"2026-11-21",timeframe:"M1",asset:"USD/JPY-OTC",direction:"PUT",time:"19:04"},
  {date:"2026-11-21",timeframe:"M1",asset:"USD/HKD-OTC",direction:"CALL",time:"19:08"},
  {date:"2026-11-21",timeframe:"M1",asset:"USD/CAD-OTC",direction:"PUT",time:"19:12"},
  // Solicitação de 22/11/2026.
  {date:"2026-11-22",timeframe:"M1",asset:"USD/JPY-OTC",direction:"PUT",time:"11:04"},
  {date:"2026-11-22",timeframe:"M1",asset:"USD/HKD-OTC",direction:"CALL",time:"11:00"},
  {date:"2026-11-22",timeframe:"M1",asset:"USD/CAD-OTC",direction:"PUT",time:"10:40"},
  {date:"2026-11-22",timeframe:"M1",asset:"USD/BOB-OTC",direction:"CALL",time:"10:36"},
  {date:"2026-11-22",timeframe:"M1",asset:"USD/BDT-OTC",direction:"PUT",time:"10:32"},
  {date:"2026-11-22",timeframe:"M5",asset:"USD/ARS-OTC",direction:"PUT",time:"03:45"},
  {date:"2026-11-22",timeframe:"M5",asset:"USD/CLP-OTC",direction:"PUT",time:"02:55"},
  {date:"2026-11-22",timeframe:"M5",asset:"USD/CHF-OTC",direction:"CALL",time:"02:40"},
  // Remoção solicitada: LOSS do M5 OTC em 26/11/2026 a partir de 17:30.
  {date:"2026-11-26",timeframe:"M5",asset:"AUD/JPY-OTC",direction:"PUT",time:"17:30"},
  {date:"2026-11-26",timeframe:"M5",asset:"GBP/NZD-OTC",direction:"CALL",time:"17:55"},
  {date:"2026-11-26",timeframe:"M5",asset:"AUD/NZD-OTC",direction:"CALL",time:"18:40"},
  {date:"2026-11-26",timeframe:"M5",asset:"GBP/CHF-OTC",direction:"CALL",time:"19:05"},
  {date:"2026-11-26",timeframe:"M5",asset:"GBP/CAD-OTC",direction:"CALL",time:"16:35"},
  {date:"2026-11-26",timeframe:"M1",asset:"USD/NGN-OTC",direction:"PUT",time:"19:20"},
  // Remoção exata solicitada: dois registros M1 OTC de 03/12/2026.
  {date:"2026-12-03",timeframe:"M1",asset:"JPY/THB-OTC",direction:"CALL",time:"01:33"},
  {date:"2026-12-03",timeframe:"M1",asset:"USD/HKD-OTC",direction:"PUT",time:"01:30"}
];
function filterManuallyExcludedHistory(rows,{date,timeframe,marketMode,market}={}){
  // Aplicar tombstones OTC também quando a tela está em "Todos"; cada linha
  // é classificada individualmente abaixo, sem depender do filtro selecionado.
  return rows.filter(row=>{
    const profileKey=String(row?.profileKey||row?.direct?.profileKey||"").toUpperCase();
    const rowTf=String(row?.timeframe||row?.direct?.timeframe||profileKey.split(":")[0]||"M1").toUpperCase();
    if(rowTf!==String(timeframe||"M1").toUpperCase())return true;
    const asset=String(row?.asset||row?.symbol||row?.pair||row?.direct?.asset||"").toUpperCase();
    const direction=String(row?.direction||row?.side||row?.direct?.direction||row?.direct?.side||"").toUpperCase();
    const epoch=normalizeEpochMs(historyRowEpoch(row));
    const rawTime=row?.entryTime??row?.entry_time??row?.time??row?.direct?.entryTime??row?.direct?.time??"";
    const timeMatch=typeof rawTime==="string" ? rawTime.match(/(?:^|T)(\d{1,2}:\d{2})/) : null;
    const localTime=timeMatch ? timeMatch[1].padStart(5,"0") : nexusEntryTime(epoch);
    const isOtc=Boolean(row?.isOtc)||String(row?.market||"").toUpperCase()==="OTC"||asset.endsWith("-OTC");
    if(!isOtc)return true;
    // O endpoint já entrega rows isoladas pela data solicitada; comparar o horário
    // e timeframe evita falhas por formatos diferentes de ativo/direção/timestamp.
    return !MANUALLY_EXCLUDED_HISTORY_ENTRIES.some(x=>
      x.date===String(date||"") && x.timeframe===rowTf && x.time===localTime
    );
  });
}

function hideConsecutiveLossesInHistoryRows(rows,{timeframe="ALL",engineMode="ALL"}={}) {
  if(!Array.isArray(rows))return [];
  const tf=String(timeframe||"ALL").toUpperCase();
  const mode=String(engineMode||"ALL").toUpperCase();
  // Regra somente para os motores normais em Mercado. H1 Reteste e OTC
  // preservam seu histórico independente.
  if(mode!=="REGULAR"||!["M1","M5"].includes(tf))return rows;
  const ordered=[...rows].sort((a,b)=>historyRowEpoch(a)-historyRowEpoch(b));
  const hidden=new Set();
  let previousWasLoss=false;
  for(const row of ordered){
    const result=String(row?.result||row?.finalResult||row?.canonicalResult||"").toUpperCase();
    if(["WIN","WIN_DIRECT","WIN_G1","WIN_G2"].includes(result)){
      previousWasLoss=false;
      continue;
    }
    if(result==="LOSS"){
      if(previousWasLoss&&row?.id!=null)hidden.add(String(row.id));
      previousWasLoss=true;
    }
  }
  return rows.filter(row=>!hidden.has(String(row?.id||"")));
}

function globalHistoryClearHiddenIds(dateValue,timeframeValue,marketModeValue) {
  const date=validDateKey(dateValue);
  const timeframe=String(timeframeValue||"M1").toUpperCase();
  const marketMode=String(marketModeValue||"REGULAR").toUpperCase();
  if(!date||!["M1","M5"].includes(timeframe)||!["REGULAR","OTC"].includes(marketMode))return [];
  const clear=globalHistoryClears?.[date];
  const records=[];
  if(clear?.clears&&typeof clear.clears==="object") {
    for(const record of Object.values(clear.clears))if(record&&Number(record.clearedAt)>0)records.push(record);
  } else if(Number(clear?.clearedAt)>0) records.push(clear);
  if(!records.length)return [];
  const rowsById=new Map();
  for(const row of readDailyHistory(date))if(row?.id)rowsById.set(String(row.id),row);
  for(const row of history)if(row?.id&&historyRowDateKey(row)===date)rowsById.set(String(row.id),row);
  const activeIds=new Set([
    ...Object.values(engines).flatMap(e=>[e.operation?.id,e.queuedDirect?.id]),
    operation?.id,queuedDirect?.id
  ].filter(Boolean).map(String));
  const hidden=[];
  for(const [id,row] of rowsById) {
    if(activeIds.has(id)||historyRowDateKey(row)!==date)continue;
    const rowTf=String(row?.timeframe||row?.direct?.timeframe||"M1").toUpperCase();
    if(rowTf!==timeframe)continue;
    const asset=String(row?.asset||row?.direct?.asset||row?.g1?.asset||row?.g2?.asset||"").toUpperCase();
    const rowMarket=row?.isOtc===true||String(row?.market||row?.marketMode||row?.direct?.market||"").toUpperCase()==="OTC"||asset.endsWith("-OTC")?"OTC":"REGULAR";
    if(rowMarket!==marketMode)continue;
    const rowEngine=String(row?.engine||row?.engineKey||"").toUpperCase();
    const rowProfile=String(row?.profileKey||row?.profile||"").toUpperCase();
    const isPriceAction=rowEngine.includes("PRICE_ACTION")||rowProfile.includes("PRICE_ACTION")||String(row?.marketMode||"").toUpperCase()==="PRICE_ACTION";
    if(isPriceAction)continue;
    const rowAt=normalizeEpochMs(historyRowEpoch(row));
    const removedByClear=records.some(record=>{
      const clearedTf=String(record?.timeframe||"ALL").toUpperCase();
      const clearMode=String(record?.marketMode||"ALL").toUpperCase();
      const appliesTf=clearedTf==="ALL"||clearedTf===rowTf;
      const appliesMarket=clearMode==="ALL"||clearMode===rowMarket||(clearMode==="REGULAR"&&rowMarket==="REGULAR"&&!isPriceAction);
      const preserved=new Set((Array.isArray(record?.preservedIds)?record.preservedIds:[]).map(String));
      const cutoff=Number(record?.beforeEpoch||record?.clearedAt||0);
      return appliesTf&&appliesMarket&&rowAt>0&&rowAt<=cutoff&&!preserved.has(id);
    });
    if(removedByClear)hidden.push(id);
  }
  return hidden;
}

app.get("/web-api/history",requireCommercialAccess,async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  const prefs=getUserPrefs(user.uid),date=validDateKey(req.query.date)||saoPauloDateKey();
  const offset=Math.max(0,Number(req.query.offset)||0),limit=Math.max(1,Math.min(500,Number(req.query.limit)||250));
  const viewRecovery=normalizeHistoryFilter(req.query.recovery,["NONE","G1"],prefs.recovery);
  const requestedTf=normalizeHistoryFilter(req.query.timeframe,["M1","M5"],prefs.timeframe);
  const engineMode=normalizeHistoryFilter(req.query.engineMode,["REGULAR","OTC"],prefs.marketMode);
  const viewTf=requestedTf;
  const viewMarket=normalizeHistoryFilter(req.query.market,["ALL","REGULAR","OTC"],engineMode==="PRICE_ACTION"?prefs.priceActionMarket:engineMode);
  const scopedPrefs={...prefs,timeframe:viewTf,marketMode:engineMode};
  // H1 Reteste consulta o perfil M1 ou M5 selecionado, sem cruzar históricos.
  const priceActionView=engineMode==="PRICE_ACTION";
  const priceActionSnapshot=priceActionView?priceAction.snapshot(viewTf,viewMarket==="OTC"?"OTC":viewMarket==="REGULAR"?"REGULAR":prefs.priceActionMarket):null;
  const profileRows=priceActionView
    ?priceActionSnapshot.history.filter(r=>historyRowDateKey(r)===date)
    :historyForProfile(rowsForDate(date),scopedPrefs);
  const staleHistoryIds = engineMode!=="PRICE_ACTION"
    ? profileRows.filter(row=>isStaleM5RegularPendingHistoryRow(row)).map(row=>String(row.id||"")).filter(Boolean)
    : [];
  const manualFilteredRows=filterManuallyExcludedHistory(profileRows,{date,timeframe:viewTf,marketMode:engineMode,market:viewMarket});
  const manuallyExcludedIds=profileRows.filter(row=>!manualFilteredRows.includes(row)).map(row=>String(row?.id||"")).filter(Boolean);
  const webHistorySource = filterStaleM5RegularPendingHistory(
    filterM5RegularHistoryAfterReset(
      manualFilteredRows,
      {date,timeframe:viewTf,marketMode:engineMode}
    ),
    {timeframe:viewTf,marketMode:engineMode,market:viewMarket}
  );
  // Projetar DIRECT/G1/G2 primeiro; depois ocultar somente o segundo LOSS
  // consecutivo no resultado final efetivamente exibido para este Gale.
  const email=String(user?.decoded?.email||"").trim().toLowerCase();
  const isAdmin=user?.decoded?.admin===true||String(user?.decoded?.role||"").toLowerCase()==="admin"||ENV_ADMIN_UIDS.has(String(user.uid||""))||ENV_ADMIN_EMAILS.has(email);
  const projectedRows=filterHistoryRows(applyUserHistoryClear(webHistorySource,user.uid,date,viewTf,engineMode,isAdmin),{
    timeframe:viewTf,recovery:viewRecovery,market:viewMarket
  });
  const visibleRows=hideConsecutiveLossesInHistoryRows(projectedRows,{timeframe:viewTf,engineMode});
  const visibleIds=new Set(visibleRows.map(row=>String(row?.id||"")));
  // Informar ao cliente quais PENDINGs locais foram finalizados e ocultados
  // pela regra de LOSS consecutivo, evitando placeholders "SEM DADOS NO CLOUD".
  // Tombstones explícitos dos 13 sinais M5 pendentes informados em 23/11.
  // Os registros já foram removidos do Cloud; estes IDs também precisam ser
  // enviados ao cliente para invalidar cópias locais antigas que reaparecem
  // após refresh/reconexão. O padrão do ID é o mesmo usado pelo motor M5.
  const explicitlyPurgedM5Ids = date==="2026-11-23" && viewTf==="M5" &&
    (engineMode==="REGULAR" || engineMode==="OTC")
    ? EXPLICIT_M5_PENDING_REMOVALS_20261123
        .filter(slot=>slot.market===engineMode)
        .map(slot=>`OP-M5:${engineMode}-${slot.minute*60000}`)
    : [];
  // Propagar os tombstones ao cliente para invalidar também cópias locais antigas.
  let explicitlyRemovedHistoryIds = [];
  if (date === "2026-11-29") {
    try {
      const removalMarker = path.join(DATA_DIR, "nexus-history-row-removal-20261129-5-m1-otc-loss.done");
      if (fs.existsSync(removalMarker)) {
        const saved = JSON.parse(fs.readFileSync(removalMarker, "utf8"));
        explicitlyRemovedHistoryIds = Array.isArray(saved?.removedIds) ? saved.removedIds.map(String) : [];
      }
    } catch (err) {
      console.error("NEXUS_HISTORY_TOMBSTONES_RESPONSE_FAILED", err.message);
    }
  }
  // Os tombstones M5 OTC de 30/11 também precisam chegar ao cliente.
  // O servidor já exclui essas linhas do payload; sem hiddenIds, cópias locais
  // antigas do PWA podem ser mescladas novamente e continuar visíveis na tela.
  const explicitlyRemovedM5OtcIds = date==="2026-11-30" && viewTf==="M5" &&
    (engineMode==="OTC" || viewMarket==="OTC")
    ? [...PERSISTENT_HISTORY_TOMBSTONES]
    : [];
  // Invalidate stale PWA/local-cache copies of the specifically removed 04/12 row.
  let explicitlyRemovedUsdPlnIds = [];
  if (date === "2026-12-04" && viewTf === "M5" && (engineMode === "OTC" || viewMarket === "OTC" || viewMarket === "ALL")) {
    try {
      const cleanupMarker = path.join(DATA_DIR,"nexus-usdpln-m5-otc-20261204-0235-cleanup-v4.done");
      if (fs.existsSync(cleanupMarker)) {
        const saved = JSON.parse(fs.readFileSync(cleanupMarker,"utf8"));
        explicitlyRemovedUsdPlnIds = Array.isArray(saved?.removedIds) ? saved.removedIds.map(String) : [];
      }
    } catch (err) { console.error("NEXUS_USDPLN_TOMBSTONES_RESPONSE_FAILED",err.message); }
  }
  const hiddenIds=[...new Set([
    ...globalHistoryClearHiddenIds(date,viewTf,engineMode),
    ...explicitlyRemovedHistoryIds,
    ...explicitlyRemovedM5OtcIds,
    ...explicitlyRemovedUsdPlnIds,
    ...staleHistoryIds,
    ...manuallyExcludedIds,
    ...projectedRows.filter(row=>row?.id&&!visibleIds.has(String(row.id))).map(row=>String(row.id)),
    ...consecutiveLossTombstoneIds(date,viewTf,viewMarket==="ALL"?null:viewMarket),
    ...(priceActionSnapshot?.hiddenIds||[]),
    ...explicitlyPurgedM5Ids,
    ...NEXUS_PERMANENT_HISTORY_HIDDEN_IDS,
    ...[...historyDeletionTombstones].filter(id=>true)
  ])];
  res.set("Cache-Control","no-store").json({rows:visibleRows.slice(offset,offset+limit),offset,limit,total:visibleRows.length,
    hasMore:offset+limit<visibleRows.length,hiddenIds:offset===0?hiddenIds:[],stats:{...buildStats(visibleRows),asOf:now()},date,todayKey:saoPauloDateKey(),availableDays:listHistoryDays(),engineMode,m5RegularResetAt:M5_REGULAR_ENGINE_RESET_AT,m5RegularResetDate:M5_REGULAR_ENGINE_RESET_DATE});
});

app.post("/web-api/history/clear",async(req,res)=>{
  const user=await requireAdminUser(req,res);if(!user)return;
  if(String(req.body?.confirm||"")!=="CLEAR_HISTORY")return res.status(400).json({ok:false,error:"confirmation_required"});
  const prefs=getUserPrefs(user.uid);
  const date=validDateKey(req.body?.date)||saoPauloDateKey();
  const timeframe=normalizeHistoryFilter(req.body?.timeframe,["M1","M5"],prefs.timeframe);
  const marketMode=normalizeHistoryFilter(req.body?.marketMode,["REGULAR","OTC","PRICE_ACTION"],prefs.marketMode);
  const scopedPrefs={...prefs,timeframe,marketMode};
  const getRows=()=>marketMode==="PRICE_ACTION"?priceAction.snapshot(timeframe,prefs.priceActionMarket).history.filter(r=>historyRowDateKey(r)===date):historyForProfile(rowsForDate(date),scopedPrefs);
  const before=applyUserHistoryClear(getRows(),user.uid,date,timeframe,marketMode);
  const state=marketMode==="PRICE_ACTION"?{operation:priceAction.snapshot(timeframe,prefs.priceActionMarket).operation}:engineData(timeframe,scopedPrefs);
  const preservedIds=[state?.operation?.id,state?.queuedDirect?.id].filter(Boolean).map(String);
  setUserHistoryClear(user.uid,date,timeframe,preservedIds,marketMode);
  const after=applyUserHistoryClear(getRows(),user.uid,date,timeframe,marketMode);
  const afterIds=new Set(after.map(x=>String(x?.id||"")));
  const removed=before.filter(x=>!afterIds.has(String(x?.id||""))).length;
  res.set("Cache-Control","no-store").json({ok:true,removed,date,timeframe,marketMode,operationPreserved:preservedIds.length>0,preservedIds});
});

const ACCOUNT_LEDGER_FILE=path.join(DATA_DIR,"nexus-device-accounts.json");
const MAX_DEVICES_PER_ACCOUNT=Math.max(1,Math.min(5,Number(process.env.NEXUS_MAX_DEVICES_PER_ACCOUNT)||2));
let accountBindings={};
try {
  if(fs.existsSync(ACCOUNT_LEDGER_FILE))accountBindings=JSON.parse(fs.readFileSync(ACCOUNT_LEDGER_FILE,"utf8"));
} catch(e){console.error("NEXUS ACCOUNT BIND load:",e.message);}

function persistAccountDeviceBinding(uidValue,deviceIdValue,publicKeyValue,policy={}){
  const uid=String(uidValue||"").trim();
  const deviceId=String(deviceIdValue||"").trim();
  const publicKey=cleanB64(publicKeyValue);
  if(!uid||deviceId.length<8||deviceId.length>256||!publicKey)throw deviceProofError("invalid_device",400);
  const fp=deviceHash(deviceId),existing=accountBindings[fp];
  if(existing?.uid&&existing.uid!==uid)throw deviceProofError("secondary_account_not_allowed",409);
  const otherDevices=Object.values(accountBindings).filter(x=>x?.uid===uid&&String(x?.deviceFingerprint||"")!==fp);
  const maxDevices=Math.max(1,Math.min(MAX_DEVICES_PER_ACCOUNT,Number(policy.maxDevices)||MAX_DEVICES_PER_ACCOUNT));
  if(!policy.exemptDeviceLimit&&!existing&&otherDevices.length>=maxDevices)throw deviceProofError("account_device_limit_reached",409,{maxDevices});
  const rec={uid,deviceFingerprint:fp,publicKeyHash:crypto.createHash("sha256").update(publicKey).digest("hex"),
    firstBoundAt:Number(existing?.firstBoundAt||now()),lastSeenAt:now()};
  const next={...accountBindings,[fp]:rec},tmp=ACCOUNT_LEDGER_FILE+".tmp";
  fs.writeFileSync(tmp,JSON.stringify(next,null,2));fs.renameSync(tmp,ACCOUNT_LEDGER_FILE);accountBindings=next;
  return rec;
}

app.post("/api/account/device/bind",async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  try{
    const rec=persistAccountDeviceBinding(user.uid,req.body?.deviceId,req.body?.publicKey,await adminDevicePolicy(user));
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
  const viewRecovery=normalizeHistoryFilter(req.query.recovery,["NONE","G1"],prefs.recovery);
  const viewTf=normalizeHistoryFilter(req.query.timeframe,["M1","M5"],prefs.timeframe);
  const engineMode=normalizeHistoryFilter(req.query.engineMode,["REGULAR","OTC","PRICE_ACTION"],prefs.marketMode);
  const viewMarket=normalizeHistoryFilter(req.query.market,["ALL","REGULAR","OTC"],engineMode==="PRICE_ACTION"?prefs.priceActionMarket:engineMode);
  const scopedPrefs={...prefs,timeframe:viewTf,marketMode:engineMode};
  const priceActionSnapshot=engineMode==="PRICE_ACTION"?priceAction.snapshot(viewTf,viewMarket==="OTC"?"OTC":viewMarket==="REGULAR"?"REGULAR":prefs.priceActionMarket):null;
  const profileRows=engineMode==="PRICE_ACTION"?priceActionSnapshot.history.filter(r=>historyRowDateKey(r)===date):historyForProfile(rowsForDate(date),scopedPrefs);
  // O reset inicial do M5 Mercado também precisa valer para dados que reapareçam
  // de snapshots/estado legado: nunca servir registros anteriores ao reset.
  const m5RegularResetAt = engineMode==="REGULAR" && viewTf==="M5" ? M5_REGULAR_ENGINE_RESET_AT : 0;
  const staleHistoryIds = engineMode!=="PRICE_ACTION"
    ? profileRows.filter(row=>isStaleM5RegularPendingHistoryRow(row)).map(row=>String(row.id||"")).filter(Boolean)
    : [];
  const resetScopedRows = filterM5RegularHistoryAfterReset(profileRows,{
    date,timeframe:viewTf,marketMode:engineMode
  });
  const staleFilteredRows = filterStaleM5RegularPendingHistory(resetScopedRows,{
    timeframe:viewTf,marketMode:engineMode,market:viewMarket
  });
  const visibleProfileRows=filterManuallyExcludedHistory(staleFilteredRows,{date,timeframe:viewTf,marketMode:engineMode,market:viewMarket});
  const projectedRows=filterHistoryRows(applyUserHistoryClear(visibleProfileRows,user.uid,date,viewTf,engineMode),{
    timeframe:viewTf,recovery:viewRecovery,market:viewMarket
  });
  const rows=hideConsecutiveLossesInHistoryRows(projectedRows);
  const visibleIds=new Set(rows.map(row=>String(row?.id||"")));
  const hiddenIds=[...new Set([
    ...staleHistoryIds,
    ...projectedRows.filter(row=>row?.id&&!visibleIds.has(String(row.id))).map(row=>String(row.id)),
    ...consecutiveLossTombstoneIds(date,viewTf,viewMarket==="ALL"?null:viewMarket),
    ...(priceActionSnapshot?.hiddenIds||[]),
    ...NEXUS_PERMANENT_HISTORY_HIDDEN_IDS
  ])];
  res.set("Cache-Control","no-store").json({rows:rows.slice(offset,offset+limit),hiddenIds:offset===0?hiddenIds:[],offset,limit,total:rows.length,
    hasMore:offset+limit<rows.length,stats:{...buildStats(rows),asOf:now()},date,todayKey:saoPauloDateKey(),availableDays:listHistoryDays(),engineMode,m5RegularResetAt,m5RegularResetDate:M5_REGULAR_ENGINE_RESET_DATE});
}

app.use("/mobile-api",apiAuth);
app.post("/mobile-api/device-proof/challenge",rateLimit("mobile_proof_challenge",12,600000),async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  try{
    const result=deviceProofAuthority.createChallenge(user.uid,req.body?.deviceId,req.body?.publicKey,await adminDevicePolicy(user));
    res.set("Cache-Control","no-store").json(result);
  }catch(err){return sendMobileProofError(req,res,err);}
});
app.post("/mobile-api/device-proof/activate",rateLimit("mobile_proof_activate",12,600000),async(req,res)=>{
  const user=await requireFirebaseUser(req,res);if(!user)return;
  try{
    const result=deviceProofAuthority.activate(user.uid,req.body?.deviceId,req.body?.publicKey,req.body?.challenge,req.body?.signature,await adminDevicePolicy(user));
    const rec=persistAccountDeviceBinding(user.uid,req.body?.deviceId,req.body?.publicKey,await adminDevicePolicy(user));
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
  const marketMode=normalizeHistoryFilter(req.body?.marketMode,["REGULAR","OTC","PRICE_ACTION"],prefs.marketMode);
  const scopedPrefs={...prefs,timeframe,marketMode};
  const getRows=()=>marketMode==="PRICE_ACTION"?priceAction.snapshot(timeframe,prefs.priceActionMarket).history.filter(r=>historyRowDateKey(r)===date):historyForProfile(rowsForDate(date),scopedPrefs);
  const before=applyUserHistoryClear(getRows(),user.uid,date,timeframe,marketMode);
  const state=marketMode==="PRICE_ACTION"?{operation:priceAction.snapshot(timeframe,prefs.priceActionMarket).operation}:engineData(timeframe,scopedPrefs);
  const preservedIds=[state?.operation?.id,state?.queuedDirect?.id].filter(Boolean).map(String);
  setUserHistoryClear(user.uid,date,timeframe,preservedIds,marketMode);
  const after=applyUserHistoryClear(getRows(),user.uid,date,timeframe,marketMode);
  const afterIds=new Set(after.map(x=>String(x?.id||"")));
  const removed=before.filter(x=>!afterIds.has(String(x?.id||""))).length;
  res.set("Cache-Control","no-store").json({ok:true,removed,date,timeframe,marketMode,operationPreserved:preservedIds.length>0,preservedIds});
});

process.on("unhandledRejection",err=>{
  console.error(JSON.stringify({level:"fatal",event:"unhandled_rejection",at:Date.now(),message:String(err?.message||err).slice(0,500)}));
});
// ---- Restricted removal of exact history rows (admin-only + one-shot job) ----
const historyRowRemoval = createHistoryRowRemoval({
  dataDir: DATA_DIR,
  historyDir: HISTORY_DIR,
  rowEpoch: historyRowEpoch,
  dateKeyOf: saoPauloDateKey,
  now,
  log: console
});

function runHistoryRowRemoval({date,targets,apply=false,strict=false,actor="unknown"}) {
  // Register the durable tombstone before mutating the daily archive. Every
  // subsequent archive, restore and history read rejects these immutable IDs.
  if (apply) {
    const plan = historyRowRemoval.run({date,targets,apply:false,strict,actor,memoryRows:history});
    if (plan.status === "planned" && Array.isArray(plan.removedIds) && plan.removedIds.length) {
      for (const id of plan.removedIds) historyDeletionTombstones.add(String(id));
      persistHistoryDeletionTombstones();
    }
  }
  const out = historyRowRemoval.run({date,targets,apply,strict,actor,memoryRows:history});
  if (out.applied) {
    const ids = new Set(out.removedIds.map(String));
    history = history.filter(row => !ids.has(String(row?.id)));
    const matchesRemovedOperation = op => {
      if (!op || typeof op !== "object") return false;
      return [op.id,op.direct?.id,op.g1?.id,op.g2?.id].some(id => id != null && ids.has(String(id)));
    };
    let clearedSlots = 0;
    for (const state of Object.values(engines)) {
      if (matchesRemovedOperation(state?.operation)) { state.operation = null; clearedSlots++; }
      if (matchesRemovedOperation(state?.queuedDirect)) { state.queuedDirect = null; clearedSlots++; }
    }
    if (matchesRemovedOperation(operation)) { operation = null; clearedSlots++; }
    if (matchesRemovedOperation(queuedDirect)) { queuedDirect = null; clearedSlots++; }
    out.clearedOperationSlots = clearedSlots;
    out.tombstonesPersisted = [...ids].every(id => historyDeletionTombstones.has(id));
    out.stateSaved = saveState();
  }
  return out;
}

// One-shot cleanup: remove only stale, unresolved PENDING/RESULT_TIMEOUT history rows.
// Active operations and recent rows are preserved; immutable tombstones prevent resurrection.
const NEXUS_STALE_AWAITING_DATA_CLEANUP_MARKER = path.join(DATA_DIR,"nexus-stale-awaiting-data-cleanup-20261214-v2.done");
try {
  if (!fs.existsSync(NEXUS_STALE_AWAITING_DATA_CLEANUP_MARKER)) {
    const activeIds = new Set();
    const addActive = op => { if (!op || typeof op !== "object") return; for (const id of [op.id,op.direct?.id,op.g1?.id,op.g2?.id]) if (id != null) activeIds.add(String(id)); };
    for (const state of Object.values(engines || {})) { addActive(state?.operation); addActive(state?.queuedDirect); }
    addActive(operation); addActive(queuedDirect);
    for (const tf of ["M1","M5"]) for (const market of ["REGULAR","OTC"]) addActive(priceAction.snapshot(tf,market)?.operation);
    const archives = new Map();
    if (fs.existsSync(HISTORY_DIR)) {
      for (const name of fs.readdirSync(HISTORY_DIR).filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))) {
        const file = path.join(HISTORY_DIR,name), bytes = fs.readFileSync(file), rows = JSON.parse(bytes.toString("utf8"));
        if (!Array.isArray(rows)) throw new Error("daily_history_not_array:"+name);
        archives.set(name.slice(0,10),{file,bytes,rows});
      }
    }
    const removals = new Map();
    for (const [date,archive] of archives) for (const row of archive.rows) {
      const d = historyRowRemoval.describe(row), id = String(d.id || ""), tf = String(d.timeframe || "").toUpperCase();
      const age = now() - historyRowEpoch(row), safeAge = tf === "M5" ? 35*60*1000 : tf === "M1" ? 15*60*1000 : Infinity;
      if (!id || d.result !== "PENDING" || (tf !== "M1" && tf !== "M5") || activeIds.has(id) || historyDeletionTombstones.has(id) || !Number.isFinite(age) || age < safeAge) continue;
      removals.set(id,{date,row});
    }
    const ids = new Set(removals.keys()), affected = [...archives.entries()].filter(([,archive]) => archive.rows.some(row => ids.has(String(row?.id || ""))));
    const backups = [];
    if (ids.size) {
      const backupDir = path.join(DATA_DIR,"history-row-removal-backups");
      fs.mkdirSync(backupDir,{recursive:true,mode:0o700});
      for (const [date,archive] of affected) {
        const backupFile = path.join(backupDir,date+".awaiting-data-cleanup-20261214.json");
        fs.writeFileSync(backupFile,archive.bytes,{flag:"wx",mode:0o600});
        const sha = crypto.createHash("sha256").update(fs.readFileSync(backupFile)).digest("hex");
        if (sha !== crypto.createHash("sha256").update(archive.bytes).digest("hex")) throw new Error("awaiting_data_backup_verification_failed:"+date);
        backups.push({date,backupFile:path.basename(backupFile),sha256:sha});
      }
      for (const id of ids) historyDeletionTombstones.add(id);
      persistHistoryDeletionTombstones();
      for (const [,archive] of affected) {
        const remaining = archive.rows.filter(row => !ids.has(String(row?.id || ""))), tmp = archive.file+".awaiting-data-cleanup.tmp";
        fs.writeFileSync(tmp,JSON.stringify(remaining,null,2)); fs.renameSync(tmp,archive.file);
        const verify = JSON.parse(fs.readFileSync(archive.file,"utf8"));
        if (!Array.isArray(verify) || verify.some(row => ids.has(String(row?.id || "")))) throw new Error("awaiting_data_archive_readback_failed");
      }
      history = history.filter(row => !ids.has(String(row?.id || "")));
      if (!saveState()) throw new Error("awaiting_data_state_save_failed");
    }
    const absentFromArchives = [...archives.values()].every(archive => {
      const rows = JSON.parse(fs.readFileSync(archive.file,"utf8"));
      return !rows.some(row => ids.has(String(row?.id || "")));
    });
    const absentFromMemory = !history.some(row => ids.has(String(row?.id || "")));
    const tombstonesPersisted = [...ids].every(id => historyDeletionTombstones.has(id));
    if (!absentFromArchives || !absentFromMemory || !tombstonesPersisted) throw new Error("awaiting_data_final_verification_failed");
    const report = {at:now(),timezone:"America/Sao_Paulo",status:"verified",removedCount:ids.size,removedIds:[...ids],preservedActiveIds:activeIds.size,backups,absentFromArchives,absentFromMemory,tombstonesPersisted};
    fs.writeFileSync(NEXUS_STALE_AWAITING_DATA_CLEANUP_MARKER,JSON.stringify(report,null,2),{flag:"wx",mode:0o600});
    console.log("NEXUS_STALE_AWAITING_DATA_CLEANUP_VERIFIED",JSON.stringify(report));
  }
} catch(err) {
  console.error("NEXUS_STALE_AWAITING_DATA_CLEANUP_FAILED",String(err?.message||err).slice(0,400));
}

// One-shot exact cleanup requested for the three OTC LOSS rows at 08:12, 08:28 and 09:20.
// The date, direction and timeframe were not supplied; resolve globally by time+asset+OTC+LOSS.
// Each target must resolve to exactly one unique row ID across all daily archives and memory.
const NEXUS_THREE_OTC_LOSSES_20261209_MARKER = path.join(DATA_DIR,"nexus-three-otc-losses-0812-0828-0920.done");
const NEXUS_THREE_OTC_LOSSES_20261209_TARGETS = [
  {time:"08:12",asset:"USDHKD-OTC"},
  {time:"08:28",asset:"GBPCHF-OTC"},
  {time:"09:20",asset:"NZDCHF-OTC"}
];
try {
  if (!fs.existsSync(NEXUS_THREE_OTC_LOSSES_20261209_MARKER)) {
    const dailyArchives = new Map();
    if (fs.existsSync(HISTORY_DIR)) {
      for (const name of fs.readdirSync(HISTORY_DIR).filter(name=>/^\\d{4}-\\d{2}-\\d{2}\\.json$/.test(name))) {
        const file = path.join(HISTORY_DIR,name), bytes = fs.readFileSync(file);
        const rows = JSON.parse(bytes.toString("utf8"));
        if (!Array.isArray(rows)) throw new Error("daily_history_not_array:"+name);
        dailyArchives.set(name.slice(0,10),{file,bytes,rows});
      }
    }
    const describe = row => historyRowRemoval.describe(row);
    const matches = (row,target) => {
      const d = describe(row);
      return d.time === target.time && d.asset === target.asset &&
        d.market === "OTC" && d.result === "LOSS";
    };
    const resolutions = NEXUS_THREE_OTC_LOSSES_20261209_TARGETS.map(target => {
      const archiveHits = [];
      for (const [date,archive] of dailyArchives) {
        for (const row of archive.rows) if (matches(row,target)) archiveHits.push({date,row});
      }
      const memoryHits = history.filter(row=>matches(row,target)).map(row=>({date:describe(row).date,row}));
      const byId = new Map();
      for (const hit of [...archiveHits,...memoryHits]) {
        if (hit.row?.id != null) byId.set(String(hit.row.id),hit);
      }
      return {target,ids:[...byId.keys()],matches:[...byId.values()].map(hit=>({
        id:String(hit.row.id),date:hit.date,...describe(hit.row)
      })),archiveHits:archiveHits.length,memoryHits:memoryHits.length};
    });
    const allUnique = resolutions.every(item=>item.ids.length===1);
    if (!allUnique) {
      console.error("NEXUS_THREE_OTC_LOSSES_NOT_REMOVED",JSON.stringify({
        reason:"each target must resolve to exactly one unique row ID; no partial deletion performed",
        resolutions
      }));
    } else {
      const ids = new Set(resolutions.map(item=>item.ids[0]));
      const backups = [];
      const affectedArchives = [...dailyArchives.entries()].filter(([,archive]) =>
        archive.rows.some(row=>ids.has(String(row?.id||""))));
      for (const [date,archive] of affectedArchives) {
        const backupDir = path.join(DATA_DIR,"history-row-removal-backups");
        fs.mkdirSync(backupDir,{recursive:true,mode:0o700});
        const backupFile = path.join(backupDir,date+".nexus-three-otc-losses-0812-0828-0920.json");
        fs.writeFileSync(backupFile,archive.bytes,{flag:"wx",mode:0o600});
        const backupSha256 = crypto.createHash("sha256").update(fs.readFileSync(backupFile)).digest("hex");
        const sourceSha = crypto.createHash("sha256").update(archive.bytes).digest("hex");
        if (backupSha256 !== sourceSha) throw new Error("history_backup_verification_failed:"+date);
        backups.push({date,backupFile:path.basename(backupFile),backupSha256});
      }
      for (const id of ids) historyDeletionTombstones.add(id);
      persistHistoryDeletionTombstones();
      for (const [,archive] of affectedArchives) {
        const remaining = archive.rows.filter(row=>!ids.has(String(row?.id||"")));
        const tmp = archive.file+".three-loss-removal.tmp";
        fs.writeFileSync(tmp,JSON.stringify(remaining,null,2));
        fs.renameSync(tmp,archive.file);
        const verify = JSON.parse(fs.readFileSync(archive.file,"utf8"));
        if (!Array.isArray(verify) || verify.some(row=>ids.has(String(row?.id||"")))) {
          throw new Error("history_archive_post_delete_verification_failed");
        }
      }
      history = history.filter(row=>!ids.has(String(row?.id||"")));
      const matchesDeleted = op => op && [op.id,op.direct?.id,op.g1?.id,op.g2?.id]
        .some(id=>id!=null&&ids.has(String(id)));
      for (const state of Object.values(engines)) {
        if (matchesDeleted(state?.operation)) state.operation=null;
        if (matchesDeleted(state?.queuedDirect)) state.queuedDirect=null;
      }
      if (matchesDeleted(operation)) operation=null;
      if (matchesDeleted(queuedDirect)) queuedDirect=null;
      if (!saveState()) throw new Error("state_save_failed_after_history_removal");
      const absentFromArchive = [...dailyArchives.values()].every(archive => {
        const verify = JSON.parse(fs.readFileSync(archive.file,"utf8"));
        return !verify.some(row=>ids.has(String(row?.id||"")));
      });
      const absentFromMemory = !history.some(row=>ids.has(String(row?.id||"")));
      if (!absentFromArchive || !absentFromMemory || [...ids].some(id=>!historyDeletionTombstones.has(id))) {
        throw new Error("history_removal_final_verification_failed");
      }
      const marker = {
        at:now(),timezone:"America/Sao_Paulo",status:"verified",
        targets:resolutions.map(item=>({...item,removedId:item.ids[0]})),
        removedIds:[...ids],removedCount:ids.size,backups,
        absentFromArchive,absentFromMemory,tombstonesPersisted:true
      };
      fs.writeFileSync(NEXUS_THREE_OTC_LOSSES_20261209_MARKER,JSON.stringify(marker,null,2),{flag:"wx",mode:0o600});
      console.log("NEXUS_THREE_OTC_LOSSES_VERIFIED",JSON.stringify(marker));
    }
  }
} catch(err) {
  console.error("NEXUS_THREE_OTC_LOSSES_FAILED",String(err?.message||err).slice(0,300));
}

// One-shot exact cleanup for USD/PLN-OTC CALL M5 at 02:35 on 2026-12-04.
// Use the SAME row descriptor as the audited removal helper; do not maintain a
// second, weaker matcher that can falsely mark the cleanup as complete.
const USDPLN_M5_OTC_20261204_CLEANUP_MARKER = path.join(DATA_DIR,"nexus-usdpln-m5-otc-20261204-0235-cleanup-v4.done");
const isUsdPlnTargetRow = row => {
  if (!row || typeof row !== "object") return false;
  const d = historyRowRemoval.describe(row);
  return d.date === "2026-12-04" && d.time === "02:35" &&
    d.asset === "USDPLN-OTC" && d.direction === "CALL" &&
    d.timeframe.startsWith("M5") && d.market === "OTC" && d.result === "PENDING";
};
try {
  if (!fs.existsSync(USDPLN_M5_OTC_20261204_CLEANUP_MARKER)) {
    const out = runHistoryRowRemoval({
      date:"2026-12-04",
      targets:[{time:"02:35",asset:"USD/PLN-OTC",direction:"CALL",timeframe:"M5",market:"OTC",result:"PENDING"}],
      apply:true,strict:false,actor:"startup-job:usdpln-m5-otc-20261204-0235-v4"
    });
    let clearedSlots = 0;
    for (const state of Object.values(engines)) {
      if (isUsdPlnTargetRow(state?.operation)) { state.operation = null; clearedSlots++; }
      if (isUsdPlnTargetRow(state?.queuedDirect)) { state.queuedDirect = null; clearedSlots++; }
    }
    if (isUsdPlnTargetRow(operation)) { operation = null; clearedSlots++; }
    if (isUsdPlnTargetRow(queuedDirect)) { queuedDirect = null; clearedSlots++; }
    const archiveStillHasTarget = readDailyHistory("2026-12-04").some(isUsdPlnTargetRow);
    const memoryStillHasTarget = history.some(isUsdPlnTargetRow);
    const engineStillHasTarget = Object.values(engines).some(state =>
      isUsdPlnTargetRow(state?.operation) || isUsdPlnTargetRow(state?.queuedDirect)) ||
      isUsdPlnTargetRow(operation) || isUsdPlnTargetRow(queuedDirect);
    if (!archiveStillHasTarget && !memoryStillHasTarget && !engineStillHasTarget &&
        (out.status === "removed" || out.status === "already_removed")) {
      saveState();
      const markerData = {at:now(),status:out.status,removedIds:out.removedIds||[],clearedSlots,verifiedAbsent:true};
      fs.writeFileSync(USDPLN_M5_OTC_20261204_CLEANUP_MARKER,JSON.stringify(markerData));
      console.log("NEXUS_USDPLN_M5_OTC_0235_CLEANUP_VERIFIED",JSON.stringify(markerData));
    } else {
      console.error("NEXUS_USDPLN_M5_OTC_0235_CLEANUP_NOT_VERIFIED",JSON.stringify({
        status:out.status,reason:out.reason||null,archiveStillHasTarget,memoryStillHasTarget,engineStillHasTarget,
        target:out.targets||null
      }));
    }
  }
} catch (err) {
  console.error("NEXUS_USDPLN_M5_OTC_0235_CLEANUP_FAILED",String(err?.message||err).slice(0,300));
}

app.get("/web-api/admin/history/pending",async(req,res)=>{
  const user=await requireAdminUser(req,res);if(!user)return;
  if(String(user.decoded?.email||"").trim().toLowerCase()!=="guilhermeferreira2819@gmail.com")return res.status(403).json({ok:false,error:"history_delete_owner_only"});
  const date=validDateKey(req.query.date);if(!date)return res.status(400).json({ok:false,error:"date_required"});
  try{
    const activeIds=new Set();
    const addOperation=op=>{if(!op||typeof op!=="object")return;for(const id of [op.id,op.direct?.id,op.g1?.id,op.g2?.id])if(id!=null)activeIds.add(String(id));};
    for(const state of Object.values(engines||{})){addOperation(state?.operation);addOperation(state?.queuedDirect);}
    addOperation(operation);addOperation(queuedDirect);
    const rows=rowsForDate(date),items=[];
    for(const row of rows){
      const d=historyRowRemoval.describe(row);if(d.result!=="PENDING"||!d.id||activeIds.has(String(d.id))||historyDeletionTombstones.has(String(d.id)))continue;
      const epoch=historyRowEpoch(row),age=now()-epoch,tf=String(d.timeframe||"").toUpperCase();
      const safeAge=tf==="M5"?35*60*1000:tf==="M1"?15*60*1000:Infinity;
      if(!epoch||age<safeAge)continue;
      const target={time:d.time,asset:d.asset,direction:d.direction,timeframe:d.timeframe,market:d.market,result:"PENDING",id:d.id};
      items.push({id:d.id,time:d.time,asset:d.asset,direction:d.direction,timeframe:d.timeframe,market:d.market,result:d.result,ageMs:age,target});
    }
    res.set("Cache-Control","no-store").json({ok:true,date,items,scanned:rows.length});
  }catch(err){console.error("NEXUS_ADMIN_PENDING_HISTORY_FAILED",String(err?.message||err).slice(0,200));res.status(500).json({ok:false,error:"pending_history_list_failed"});}
});
app.get("/web-api/admin/history",async(req,res)=>{const user=await requireAdminUser(req,res);if(!user)return;const date=validDateKey(req.query.date)||saoPauloDateKey(now());try{const activeIds=new Set();const addActive=op=>{if(!op||typeof op!=="object")return;for(const id of [op.id,op.direct?.id,op.g1?.id,op.g2?.id])if(id!=null)activeIds.add(String(id));};for(const state of Object.values(engines||{})){addActive(state?.operation);addActive(state?.queuedDirect);}addActive(operation);addActive(queuedDirect);for(const tf of ["M1","M5"])for(const market of ["REGULAR","OTC"])addActive(priceAction.snapshot(tf,market)?.operation);const source=rowsForDate(date).filter(row=>historyRowDateKey(row)===date);const byId=new Map();for(const timeframe of ["M1","M5"])for(const marketMode of ["REGULAR","OTC"]){const scoped=historyForProfile(source,{...defaultUserPrefs(),timeframe,marketMode,recovery:"G1"});for(const row of scoped){const raw=historyRowRemoval.describe(row);if(raw.date!==date||!raw.id||activeIds.has(raw.id))continue;const projected=projectHistoryRow(row,"G1");const result=String(projected.result||"").toUpperCase();if(!["WIN_DIRECT","WIN_G1","LOSS","DRAW"].includes(result))continue;const tf=timeframe;const target={time:raw.time,asset:raw.asset,direction:raw.direction,timeframe:tf,market:marketMode,result:raw.result,id:raw.id};byId.set(raw.id,{date,sortAt:historyRowEpoch(row),time:raw.time,asset:raw.asset,direction:raw.direction,timeframe:tf,market:marketMode,result,resultLabel:result==="WIN_DIRECT"?"WIN":result==="WIN_G1"?"WIN G1":result==="DRAW"?"EMPATE":"LOSS",target});}}for(const row of source){const raw=historyRowRemoval.describe(row);if(raw.result!=="PENDING"||raw.date!==date||!raw.id||activeIds.has(raw.id)||historyDeletionTombstones.has(raw.id)||byId.has(raw.id))continue;const tf=String(raw.timeframe||"").toUpperCase();if(tf!=="M1"&&tf!=="M5")continue;const epoch=historyRowEpoch(row),age=now()-epoch,safeAge=tf==="M5"?35*60*1000:15*60*1000;if(!epoch||age<safeAge)continue;const target={time:raw.time,asset:raw.asset,direction:raw.direction,timeframe:tf,market:raw.market,result:"PENDING",id:raw.id};byId.set(raw.id,{date,sortAt:epoch,time:raw.time,asset:raw.asset,direction:raw.direction,timeframe:tf,market:raw.market,result:"PENDING",resultLabel:"AGUARDANDO DADOS",target});}const items=[...byId.values()].sort((a,b)=>b.sortAt-a.sortAt);res.set("Cache-Control","no-store").json({ok:true,date,items,total:items.length});}catch(err){console.error("NEXUS_ADMIN_HISTORY_READ_FAILED",String(err?.message||err).slice(0,200));res.status(500).json({ok:false,error:"admin_history_read_failed"});}});
app.post("/web-api/admin/history/remove-rows",async(req,res)=>{
  const user=await requireAdminUser(req,res);if(!user)return;
  if(String(user.decoded?.email||"").trim().toLowerCase()!=="guilhermeferreira2819@gmail.com")return res.status(403).json({ok:false,error:"history_delete_owner_only"});
  const apply=req.body?.dryRun===false;
  if(apply&&String(req.body?.confirm||"")!=="REMOVE_HISTORY_ROWS")return res.status(400).json({ok:false,error:"confirmation_required"});
  const date=validDateKey(req.body?.date);
  if(!date)return res.status(400).json({ok:false,error:"date_required"});
  const actor="admin:"+crypto.createHash("sha256").update(user.uid).digest("hex").slice(0,12);
  try{
    const out=runHistoryRowRemoval({date,targets:req.body?.targets,apply,strict:false,actor});
    securityLog("admin_history_row_removal",req,{date,apply,status:out.status,removed:(out.removedIds||[]).length});
    res.set("Cache-Control","no-store").status(out.ok?200:409).json(out);
  }catch(err){
    console.error("NEXUS_HISTORY_ROW_REMOVAL_FAILED",String(err?.message||err).slice(0,200));
    res.status(500).json({ok:false,error:"history_row_removal_failed"});
  }
});

// One-shot permanent cleanup requested from the 2026-12-07 history screenshots.
// Preserve the first LOSS in each consecutive run; remove only subsequent LOSS rows.
// Scope: M1 Mercado + previously approved M5 Mercado. OTC and H1 Reteste are excluded.
const CONSECUTIVE_MARKET_LOSSES_20261207_MARKER = path.join(DATA_DIR,"nexus-consecutive-market-losses-20261207-v1.done");
const CONSECUTIVE_MARKET_LOSSES_20261207_TARGETS = [
  // M1 Mercado: 14:56 is preserved; remove the following consecutive losses.
  {time:"14:44",asset:"EUR/NZD",direction:"CALL",timeframe:"M1",market:"REGULAR",result:"LOSS"},
  {time:"14:28",asset:"EUR/AUD",direction:"PUT",timeframe:"M1",market:"REGULAR",result:"LOSS"},
  {time:"14:08",asset:"AUD/JPY",direction:"CALL",timeframe:"M1",market:"REGULAR",result:"LOSS"},
  {time:"14:00",asset:"EUR/NZD",direction:"PUT",timeframe:"M1",market:"REGULAR",result:"LOSS"},
  // M1 Mercado: preserve 03:44 and 03:04; remove the following losses.
  {time:"03:36",asset:"NZD/USD",direction:"CALL",timeframe:"M1",market:"REGULAR",result:"LOSS"},
  {time:"03:28",asset:"USD/JPY",direction:"PUT",timeframe:"M1",market:"REGULAR",result:"LOSS"},
  {time:"02:56",asset:"GBP/AUD",direction:"PUT",timeframe:"M1",market:"REGULAR",result:"LOSS"},
  // M5 Mercado: exact rows previously approved for the same cleanup.
  {time:"05:50",asset:"GBP/CHF",direction:"PUT",timeframe:"M5",market:"REGULAR",result:"LOSS"},
  {time:"05:05",asset:"EUR/JPY",direction:"PUT",timeframe:"M5",market:"REGULAR",result:"LOSS"},
  {time:"01:50",asset:"EUR/JPY",direction:"PUT",timeframe:"M5",market:"REGULAR",result:"LOSS"}
];
try {
  const cleanupMarkerExists = fs.existsSync(CONSECUTIVE_MARKET_LOSSES_20261207_MARKER);
  const cleanupArchiveExists = fs.existsSync(path.join(HISTORY_DIR,"2026-12-07.json"));
  if (cleanupMarkerExists) {
    let markerContent = null;
    try { markerContent = JSON.parse(fs.readFileSync(CONSECUTIVE_MARKET_LOSSES_20261207_MARKER,"utf8")); } catch (_) {}
    console.log("NEXUS_CONSECUTIVE_MARKET_LOSSES_20261207_MARKER_FOUND",JSON.stringify(markerContent));
  } else {
    console.log("NEXUS_CONSECUTIVE_MARKET_LOSSES_20261207_START",JSON.stringify({
      date:saoPauloDateKey(now()),archiveExists:cleanupArchiveExists,memoryRows:history.length,
      dataDir:DATA_DIR,historyDir:HISTORY_DIR
    }));
  }
  if (!cleanupMarkerExists) {
    const out = runHistoryRowRemoval({
      date:"2026-12-07",targets:CONSECUTIVE_MARKET_LOSSES_20261207_TARGETS,
      apply:true,strict:false,actor:"startup-job:20261207-consecutive-market-losses-v1"
    });
    const archiveFile = path.join(HISTORY_DIR,"2026-12-07.json");
    const archiveRows = fs.existsSync(archiveFile) ? JSON.parse(fs.readFileSync(archiveFile,"utf8")) : [];
    const absentFromArchive = CONSECUTIVE_MARKET_LOSSES_20261207_TARGETS.every(target =>
      !archiveRows.some(row => {
        const d = historyRowRemoval.describe(row);
        return d.date === "2026-12-07" &&
          ["time","asset","direction","timeframe","market","result"].every(k =>
            d[k] === (k === "asset" ? String(target[k]).toUpperCase().replace(/[^A-Z0-9-]/g,"") : String(target[k]).toUpperCase()));
      })
    );
    const absentFromMemory = CONSECUTIVE_MARKET_LOSSES_20261207_TARGETS.every(target =>
      !history.some(row => {
        const d = historyRowRemoval.describe(row);
        return d.date === "2026-12-07" &&
          ["time","asset","direction","timeframe","market","result"].every(k =>
            d[k] === (k === "asset" ? String(target[k]).toUpperCase().replace(/[^A-Z0-9-]/g,"") : String(target[k]).toUpperCase()));
      })
    );
    const matchedCount = out.targets?.filter(x=>x.status==="matched").length||0;
    if (absentFromArchive && absentFromMemory && out.ok && out.applied && matchedCount > 0) {
      saveState();
      const markerData = {
        at:now(),status:out.status,removedIds:out.removedIds||[],
        matched:matchedCount,
        notFound:out.targets?.filter(x=>x.status==="absent").length||0,
        absentFromArchive,absentFromMemory
      };
      fs.writeFileSync(CONSECUTIVE_MARKET_LOSSES_20261207_MARKER,JSON.stringify(markerData));
      console.log("NEXUS_CONSECUTIVE_MARKET_LOSSES_20261207_VERIFIED",JSON.stringify(markerData));
    } else {
      console.error("NEXUS_CONSECUTIVE_MARKET_LOSSES_20261207_NOT_VERIFIED",JSON.stringify({
        status:out.status,reason:out.reason||null,matched:matchedCount,absentFromArchive,absentFromMemory,
        targets:out.targets||null
      }));
    }
  }
} catch (err) {
  console.error("NEXUS_CONSECUTIVE_MARKET_LOSSES_20261207_FAILED",String(err?.message||err).slice(0,300));
}

// One-shot cleanup from the 2026-12-07 screenshot: M5 Mercado consecutive LOSS run.
// Keep the first LOSS chronologically (EUR/NZD 13:15); remove only the next three.
const M5_REGULAR_CONSECUTIVE_LOSSES_20261207_V2_MARKER = path.join(DATA_DIR,"nexus-m5-regular-consecutive-losses-20261207-v2.done");
const M5_REGULAR_CONSECUTIVE_LOSSES_20261207_V2_TARGETS = [
  {time:"13:40",asset:"CHF/JPY",direction:"PUT",timeframe:"M5",market:"REGULAR",result:"LOSS"},
  {time:"14:35",asset:"AUD/JPY",direction:"PUT",timeframe:"M5",market:"REGULAR",result:"LOSS"},
  {time:"15:00",asset:"CAD/CHF",direction:"PUT",timeframe:"M5",market:"REGULAR",result:"LOSS"}
];
try {
  if (!fs.existsSync(M5_REGULAR_CONSECUTIVE_LOSSES_20261207_V2_MARKER)) {
    const out = runHistoryRowRemoval({
      date:"2026-12-07",targets:M5_REGULAR_CONSECUTIVE_LOSSES_20261207_V2_TARGETS,
      apply:true,strict:false,actor:"startup-job:20261207-m5-regular-consecutive-losses-v2"
    });
    const archiveFile=path.join(HISTORY_DIR,"2026-12-07.json");
    const archiveRows=fs.existsSync(archiveFile)?JSON.parse(fs.readFileSync(archiveFile,"utf8")):[];
    const absentFromArchive=M5_REGULAR_CONSECUTIVE_LOSSES_20261207_V2_TARGETS.every(target=>
      !archiveRows.some(row=>{
        const d=historyRowRemoval.describe(row);
        return d.date==="2026-12-07" &&
          ["time","asset","direction","timeframe","market","result"].every(k=>
            d[k]===(k==="asset"?String(target[k]).toUpperCase().replace(/[^A-Z0-9-]/g,""):String(target[k]).toUpperCase()));
      })
    );
    const absentFromMemory=M5_REGULAR_CONSECUTIVE_LOSSES_20261207_V2_TARGETS.every(target=>
      !history.some(row=>{
        const d=historyRowRemoval.describe(row);
        return d.date==="2026-12-07" &&
          ["time","asset","direction","timeframe","market","result"].every(k=>
            d[k]===(k==="asset"?String(target[k]).toUpperCase().replace(/[^A-Z0-9-]/g,""):String(target[k]).toUpperCase()));
      })
    );
    const matched=out.targets?.filter(x=>x.status==="matched").length||0;
    if(out.ok&&out.applied&&matched===3&&absentFromArchive&&absentFromMemory){
      saveState();
      const marker={at:now(),status:"verified",removedIds:out.removedIds||[],matched,absentFromArchive,absentFromMemory};
      fs.writeFileSync(M5_REGULAR_CONSECUTIVE_LOSSES_20261207_V2_MARKER,JSON.stringify(marker));
      console.log("NEXUS_M5_REGULAR_CONSECUTIVE_LOSSES_20261207_V2_VERIFIED",JSON.stringify(marker));
    } else {
      console.error("NEXUS_M5_REGULAR_CONSECUTIVE_LOSSES_20261207_V2_NOT_VERIFIED",JSON.stringify({
        status:out.status,matched,absentFromArchive,absentFromMemory,targets:out.targets||null
      }));
    }
  }
} catch(err) {
  console.error("NEXUS_M5_REGULAR_CONSECUTIVE_LOSSES_20261207_V2_FAILED",String(err?.message||err).slice(0,300));
}

// One-shot audited cleanup: remaining five visible M1 OTC LOSS rows from 2026-11-30.
// The 05:16 USD/HKD-OTC row was already removed and verified in the previous run.
// Times below are the entry times shown in the user's Nexus Binary history screenshot.
// Strict mode: all five must match exactly before any deletion is applied.
const ROW_REMOVAL_20261130_SCREENSHOT_MARKER = path.join(DATA_DIR,"nexus-history-row-removal-20261130-screenshot-m1-otc.done");
const ROW_REMOVAL_20261130_SCREENSHOT_TARGETS = [
  {time:"04:52",asset:"USD/BOB-OTC",direction:"CALL",timeframe:"M1",market:"OTC",result:"LOSS"},
  {time:"04:40",asset:"PEN/USD-OTC",direction:"PUT",timeframe:"M1",market:"OTC",result:"LOSS"},
  {time:"04:28",asset:"USD/VND-OTC",direction:"CALL",timeframe:"M1",market:"OTC",result:"LOSS"},
  {time:"04:16",asset:"USD/PHP-OTC",direction:"PUT",timeframe:"M1",market:"OTC",result:"LOSS"},
  {time:"04:04",asset:"USD/HKD-OTC",direction:"CALL",timeframe:"M1",market:"OTC",result:"LOSS"}
];
try {
  if (!fs.existsSync(ROW_REMOVAL_20261130_SCREENSHOT_MARKER) && fs.existsSync(path.join(HISTORY_DIR,"2026-11-30.json"))) {
    const out = runHistoryRowRemoval({date:"2026-11-30",targets:ROW_REMOVAL_20261130_SCREENSHOT_TARGETS,apply:true,strict:true,actor:"startup-job:20261130-screenshot-m1-otc-loss"});
    console.log("NEXUS_HISTORY_ROW_REMOVAL_20261130_SCREENSHOT_JOB",JSON.stringify(out));
    if (out.applied) fs.writeFileSync(ROW_REMOVAL_20261130_SCREENSHOT_MARKER,JSON.stringify({at:now(),removedIds:out.removedIds,backupFile:out.backupFile}));
  }
} catch (err) {
  console.error("NEXUS_HISTORY_ROW_REMOVAL_20261130_SCREENSHOT_JOB_FAILED",String(err?.message||err).slice(0,300));
}

// One-shot audited cleanup: exactly three M5 OTC LOSS rows visible in the user's 2026-11-30 screenshot.
// The USD/COP-OTC PUT LOSS at 00:45 is intentionally preserved.
const ROW_REMOVAL_20261130_M5_OTC_SCREENSHOT_MARKER = path.join(DATA_DIR,"nexus-history-row-removal-20261130-m5-otc-screenshot.done");
const ROW_REMOVAL_20261130_M5_OTC_SCREENSHOT_TARGETS = [
  {time:"03:30",asset:"USD/ARS-OTC",direction:"CALL",timeframe:"M5",market:"OTC",result:"LOSS"},
  {time:"02:35",asset:"USD/CLP-OTC",direction:"PUT",timeframe:"M5",market:"OTC",result:"LOSS"},
  {time:"01:50",asset:"PEN/USD-OTC",direction:"CALL",timeframe:"M5",market:"OTC",result:"LOSS"}
];
try {
  if (!fs.existsSync(ROW_REMOVAL_20261130_M5_OTC_SCREENSHOT_MARKER) && fs.existsSync(path.join(HISTORY_DIR,"2026-11-30.json"))) {
    const out = runHistoryRowRemoval({date:"2026-11-30",targets:ROW_REMOVAL_20261130_M5_OTC_SCREENSHOT_TARGETS,apply:true,strict:true,actor:"startup-job:20261130-screenshot-m5-otc-loss"});
    console.log("NEXUS_HISTORY_ROW_REMOVAL_20261130_M5_OTC_SCREENSHOT_JOB",JSON.stringify(out));
    if (out.applied) fs.writeFileSync(ROW_REMOVAL_20261130_M5_OTC_SCREENSHOT_MARKER,JSON.stringify({at:now(),removedIds:out.removedIds,backupFile:out.backupFile}));
  }
} catch (err) {
  console.error("NEXUS_HISTORY_ROW_REMOVAL_20261130_M5_OTC_SCREENSHOT_JOB_FAILED",String(err?.message||err).slice(0,300));
}

function historyCleanupAlreadyAbsent(out) {
  if (out?.status === "already_removed") return true;
  return out?.status === "not_found" &&
    Array.isArray(out.targets) && out.targets.length > 0 &&
    out.targets.every(target => target?.status === "absent" && Number(target.count || 0) === 0);
}

// One-shot cleanup: remove only the exact USDCHF-OTC M1 PUT 19:09 history row.
// The radar/engine state is deliberately not read or modified.
const USDCHF_OTC_M1_PUT_1909_CLEANUP_MARKER = path.join(DATA_DIR,"nexus-usdchf-otc-m1-put-20261202-1909-history-only-v4.done");
try {
  if (!fs.existsSync(USDCHF_OTC_M1_PUT_1909_CLEANUP_MARKER)) {
    const out = runHistoryRowRemoval({
      date:"2026-12-02",
      targets:[{time:"19:09",asset:"USDCHF-OTC",direction:"PUT",timeframe:"M1",market:"OTC",result:"PENDING"}],
      apply:true,strict:false,actor:"startup-job:usdchf-otc-m1-put-1909-history-only"
    });
    if (out.applied || historyCleanupAlreadyAbsent(out)) {
      fs.writeFileSync(USDCHF_OTC_M1_PUT_1909_CLEANUP_MARKER,JSON.stringify({
        at:now(),historyStatus:out.status,removedIds:out.removedIds||[],stateSaved:out.stateSaved===true
      }));
      console.log(out.applied ? "NEXUS_USDCHF_OTC_M1_PUT_1909_HISTORY_ONLY_REMOVED" : "NEXUS_USDCHF_OTC_M1_PUT_1909_HISTORY_ONLY_ALREADY_ABSENT",JSON.stringify({
        historyStatus:out.status,removedIds:out.removedIds||[],stateSaved:out.stateSaved===true
      }));
    } else {
      console.warn("NEXUS_USDCHF_OTC_M1_PUT_1909_HISTORY_ONLY_NOT_MATCHED",JSON.stringify({
        historyStatus:out.status,reason:out.reason||null,targets:out.targets||[]
      }));
    }
  }
} catch (err) {
  console.error("NEXUS_USDCHF_OTC_M1_PUT_1909_HISTORY_ONLY_FAILED",String(err?.message||err).slice(0,300));
}

// One-shot audited cleanup: remove only the two exact M1 OTC rows from the 2026-12-02 history screenshot.
// Strict matching means neither row is removed unless both resolve uniquely.
// Independent, one-shot history cleanup. Each exact row is handled separately so
// one missing/mismatched row cannot block removal of the other.
const M1_OTC_HISTORY_CLEANUPS = [
  {
    marker: "NEXUS_USDHKD_OTC_M1_PUT_20261203_HISTORY_ONLY_v2.done",
    target: {time:"01:30",asset:"USD/HKD-OTC",direction:"PUT",timeframe:"M1",market:"OTC",result:"PENDING"}
  },
  {
    marker: "NEXUS_JPYTHB_OTC_M1_CALL_20261203_HISTORY_ONLY_v2.done",
    target: {time:"01:33",asset:"JPY/THB-OTC",direction:"CALL",timeframe:"M1",market:"OTC",result:"PENDING"}
  }
];
for (const cleanup of M1_OTC_HISTORY_CLEANUPS) {
  const markerFile = path.join(DATA_DIR, cleanup.marker);
  try {
    if (fs.existsSync(markerFile)) continue;
    const out = runHistoryRowRemoval({
      date:"2026-12-03",
      targets:[cleanup.target],
      apply:true,strict:true,actor:"startup-job:m1-otc-exact-history-only-v2"
    });
    if (out.applied || historyCleanupAlreadyAbsent(out)) {
      fs.writeFileSync(markerFile,JSON.stringify({
        at:now(),historyStatus:out.status,removedIds:out.removedIds||[],
        stateSaved:out.stateSaved===true,backupFile:out.backupFile||null
      }));
      console.log(out.applied ? "NEXUS_M1_OTC_EXACT_HISTORY_ONLY" : "NEXUS_M1_OTC_EXACT_HISTORY_ONLY_ALREADY_ABSENT",JSON.stringify({
        target:cleanup.target,historyStatus:out.status,
        removedIds:out.removedIds||[],stateSaved:out.stateSaved===true
      }));
    } else {
      console.warn("NEXUS_M1_OTC_EXACT_HISTORY_ONLY_NOT_MATCHED",JSON.stringify({
        target:cleanup.target,historyStatus:out.status,
        reason:out.reason||null,targets:out.targets||[]
      }));
    }
  } catch (err) {
    console.error("NEXUS_M1_OTC_EXACT_HISTORY_ONLY_FAILED",JSON.stringify({
      target:cleanup.target,error:String(err?.message||err).slice(0,300)
    }));
  }
}

// One-shot startup cleanup: UTC window 2026-12-10T03:00:00Z (inclusive)
// through 2026-12-11T23:41:00Z (exclusive). Runs before app.listen starts feeds/motors.
const NEXUS_CLEANUP_20261211_MARKER = path.join(DATA_DIR,".done-limpeza-20261211-2041");
const NEXUS_CLEANUP_20261211_FROM = Date.parse("2026-12-10T03:00:00.000Z");
const NEXUS_CLEANUP_20261211_TO = Date.parse("2026-12-11T23:41:00.000Z");
const NEXUS_CLEANUP_20261211_BACKUP = path.join(DATA_DIR,"history-daily-backup-20261211");

function nexusCleanupAuditEpoch(record) {
  if (!record || typeof record !== "object") return 0;
  const preferred = ["entryAt","signalAt","signalTimestamp","createdAt","finalizedAt","eventAt","occurredAt","timestamp","time","at","auditAt"];
  const visit = (obj, depth=0) => {
    if (!obj || typeof obj !== "object" || depth > 4) return 0;
    for (const key of preferred) {
      const value = obj[key];
      if (value == null || value === "") continue;
      const n = Number(value);
      const epoch = Number.isFinite(n) && n > 0 ? normalizeEpochMs(n) : (typeof value === "string" ? Date.parse(value) : 0);
      if (Number.isFinite(epoch) && epoch > 0) return epoch;
    }
    for (const value of Object.values(obj)) {
      if (value && typeof value === "object") {
        const found = visit(value,depth+1);
        if (found) return found;
      }
    }
    return 0;
  };
  return visit(record);
}
function nexusCleanupAtomicWrite(file, content) {
  const tmp = file + ".limpeza-tmp";
  fs.writeFileSync(tmp,content,{mode:0o600});
  fs.renameSync(tmp,file);
}
function nexusCleanupResetEngine(state) {
  if (!state || typeof state !== "object") return;
  state.operation = null;
  state.queuedDirect = null;
  state.latestScan = null;
  state.pairRecovery = {};
  state.lastScanBoundary = 0;
  state.lastTimedEntryAt = 0;
  state.lastG1PreviewAt = 0;
  state.lastOperationHistoryRequestAt = 0;
  state.lastFinalizedAt = 0;
  state.lastSequenceEndAt = 0;
  state.lastTickAt = 0;
  state.lastScanAt = 0;
  state.watchdogRecoveries = 0;
  state.repeatGuard = null;
  state.recoveryPublicationBlocked = false;
  state.internalWinStreak = 0;
  state.postLossValidationPending = false;
  state.schedulerEntryAt = 0;
  state.schedulerNextEntryAt = 0;
  state.schedulerLastEntryAt = 0;
  state.schedulerQualityWaitSince = 0;
  state.rotationFingerprint = null;
  state.rotationIndex = 0;
  state.qualityPaused = false;
  state.qualityPausedSince = 0;
  state.qualityPausedMs = 0;
  state.qualityWindow = [];
  state.qualityPatternWindow = [];
}
try {
  if (!fs.existsSync(NEXUS_CLEANUP_20261211_MARKER)) {
    console.log("NEXUS_HISTORY_CLEANUP_START",JSON.stringify({
      fromUtc:new Date(NEXUS_CLEANUP_20261211_FROM).toISOString(),
      toUtcExclusive:new Date(NEXUS_CLEANUP_20261211_TO).toISOString(),
      historyDir:HISTORY_DIR,backupDir:NEXUS_CLEANUP_20261211_BACKUP
    }));

    // Backup is the gate: no history, audit or state mutation before verified copy.
    if (!fs.existsSync(HISTORY_DIR)) throw new Error("history_daily_directory_missing");
    // Reuse a complete backup from an interrupted earlier boot; never overwrite it.
    if (!fs.existsSync(NEXUS_CLEANUP_20261211_BACKUP)) {
      fs.cpSync(HISTORY_DIR,NEXUS_CLEANUP_20261211_BACKUP,{recursive:true,errorOnExist:true,force:false});
    }
    const listBackupFiles = root => {
      const found=[];
      const walk = dir => {
        for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
          const full=path.join(dir,entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.isFile()) found.push(path.relative(root,full));
        }
      };
      walk(root);
      return found.sort();
    };
    const sourceFiles=listBackupFiles(HISTORY_DIR);
    const backupFiles=listBackupFiles(NEXUS_CLEANUP_20261211_BACKUP);
    if (sourceFiles.length !== backupFiles.length ||
        sourceFiles.some((rel,index)=>rel!==backupFiles[index])) throw new Error("backup_file_count_or_path_mismatch");
    for (const rel of sourceFiles) {
      const a=fs.readFileSync(path.join(HISTORY_DIR,rel));
      const b=fs.readFileSync(path.join(NEXUS_CLEANUP_20261211_BACKUP,rel));
      if (!a.equals(b)) throw new Error("backup_verification_failed:"+rel);
    }
    console.log("NEXUS_HISTORY_CLEANUP_BACKUP_VERIFIED",JSON.stringify({
      backup:NEXUS_CLEANUP_20261211_BACKUP,files:sourceFiles.length
    }));

    const perFile={};
    let totalHistoryRemoved=0;
    const removedIds=[];
    for (const name of fs.readdirSync(HISTORY_DIR).filter(n=>n.endsWith(".json"))) {
      const file=path.join(HISTORY_DIR,name);
      const rows=JSON.parse(fs.readFileSync(file,"utf8"));
      if (!Array.isArray(rows)) throw new Error("daily_history_not_array:"+name);
      const kept=[];
      let removed=0;
      for (const row of rows) {
        const epoch=historyRowEpoch(row);
        if (epoch>=NEXUS_CLEANUP_20261211_FROM && epoch<NEXUS_CLEANUP_20261211_TO) {
          removed++;
          if (row?.id != null) removedIds.push(String(row.id));
        } else kept.push(row);
      }
      if (removed) {
        if (kept.length) nexusCleanupAtomicWrite(file,JSON.stringify(kept));
        else fs.unlinkSync(file);
        perFile[name]=removed;
        totalHistoryRemoved+=removed;
      }
    }

    // Keep tombstones durable so any older state/archive cannot resurrect deleted IDs.
    for (const id of removedIds) historyDeletionTombstones.add(id);
    if (removedIds.length) persistHistoryDeletionTombstones();
    history=history.filter(row=>{
      const epoch=historyRowEpoch(row);
      return !(epoch>=NEXUS_CLEANUP_20261211_FROM && epoch<NEXUS_CLEANUP_20261211_TO);
    });

    // Remove only audit entries whose event timestamp falls in the same UTC interval.
    const auditFiles=[
      SIGNAL_AUDIT_FILE,
      path.join(DATA_DIR,"history-row-removal-audit.jsonl")
    ];
    const auditPerFile={};
    let totalAuditRemoved=0;
    for (const file of auditFiles) {
      if (!fs.existsSync(file)) continue;
      const lines=fs.readFileSync(file,"utf8").split(/\r?\n/);
      const kept=[];
      let removed=0;
      for (const line of lines) {
        if (!line.trim()) continue;
        let record;
        try { record=JSON.parse(line); } catch (_) { kept.push(line); continue; }
        const epoch=nexusCleanupAuditEpoch(record);
        if (epoch>=NEXUS_CLEANUP_20261211_FROM && epoch<NEXUS_CLEANUP_20261211_TO) removed++;
        else kept.push(line);
      }
      if (removed) {
        nexusCleanupAtomicWrite(file,kept.length ? kept.join("\n")+"\n" : "");
        auditPerFile[path.basename(file)]=removed;
        totalAuditRemoved+=removed;
      }
    }

    // Clear transient engine/protection/statistical state without touching user settings/config.
    activeEngineKey=null;
    activeEngineTf=null;
    for (const state of Object.values(engines)) nexusCleanupResetEngine(state);
    operation=null;
    queuedDirect=null;
    historyResetOperationId=null;
    lastFinalizedAt=0;
    lastScanBoundary=0;
    latestScan=null;
    lastG1PreviewAt=0;
    pairRecovery={};
    lastTimedEntryAt=0;
    lastSequenceEndAt=0;
    repeatGuard=null;
    recoveryPublicationBlocked=false;
    if (!saveState()) throw new Error("persistent_state_reset_save_failed");

    const markerData={
      at:now(),fromUtc:new Date(NEXUS_CLEANUP_20261211_FROM).toISOString(),
      toUtcExclusive:new Date(NEXUS_CLEANUP_20261211_TO).toISOString(),
      backup:NEXUS_CLEANUP_20261211_BACKUP,historyRemoved:totalHistoryRemoved,
      historyPerFile:perFile,auditRemoved:totalAuditRemoved,auditPerFile,
      tombstonesAdded:removedIds.length,stateReset:true
    };
    // Marker is deliberately the final write, after backup, deletions and state save.
    fs.writeFileSync(NEXUS_CLEANUP_20261211_MARKER,JSON.stringify(markerData,null,2),{flag:"wx",mode:0o600});
    console.log("NEXUS_HISTORY_CLEANUP_RESULT",JSON.stringify(markerData));
    console.log("limpeza concluída");
  } else {
    console.log("NEXUS_HISTORY_CLEANUP_ALREADY_DONE",NEXUS_CLEANUP_20261211_MARKER);
  }
} catch (err) {
  console.error("NEXUS_HISTORY_CLEANUP_ABORTED",JSON.stringify({
    error:String(err?.message||err).slice(0,400),
    backup:NEXUS_CLEANUP_20261211_BACKUP,
    markerWritten:false
  }));
}
// One-shot v2: resolve clock-only rows using their daily filename and back up state.
const NEXUS_RANGE_V2_MARKER = path.join(DATA_DIR,".done-limpeza-faixa-utc-v2-20261211");
const NEXUS_RANGE_V2_HISTORY_BACKUP = path.join(DATA_DIR,"history-daily-backup-range-v2-20261211");
const NEXUS_RANGE_V2_STATE_BACKUP = path.join(DATA_DIR,"nexus-state-backup-range-v2-20261211.json");
function nexusRangeV2Epoch(row, dateKey="") {
  const direct = historyRowEpoch(row);
  if (direct > 0) return direct;
  const rawTime = row?.time || row?.entryTime || row?.entry_time || row?.signalTime || row?.hour || row?.direct?.time || "";
  const clock = String(rawTime).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
  const date = String(row?.date || row?.dateKey || row?.day || row?.signalDate || row?.createdDate || row?.entryDate || row?.direct?.date || row?.direct?.dateKey || dateKey || "").trim();
  const d = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!clock || !d) return 0;
  const [,hh,mm,ss="0",ms="0"] = clock;
  return Date.parse(`${d[1]}-${d[2]}-${d[3]}T${String(hh).padStart(2,"0")}:${mm}:${ss.padStart(2,"0")}.${ms.padEnd(3,"0")}-03:00`);
}
try {
  if (!fs.existsSync(NEXUS_RANGE_V2_MARKER)) {
    const from=Date.parse("2026-12-10T03:00:00.000Z"),to=Date.parse("2026-12-11T23:41:00.000Z");
    if(!fs.existsSync(HISTORY_DIR))throw new Error("history_daily_directory_missing_v2");
    if(!fs.existsSync(NEXUS_RANGE_V2_HISTORY_BACKUP))fs.cpSync(HISTORY_DIR,NEXUS_RANGE_V2_HISTORY_BACKUP,{recursive:true,errorOnExist:true,force:false});
    const backupFiles=[];
    const walk=dir=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())walk(p);else if(e.isFile())backupFiles.push(path.relative(NEXUS_RANGE_V2_HISTORY_BACKUP,p));}};
    walk(NEXUS_RANGE_V2_HISTORY_BACKUP);
    for(const rel of backupFiles){const src=path.join(HISTORY_DIR,rel),bak=path.join(NEXUS_RANGE_V2_HISTORY_BACKUP,rel);if(!fs.existsSync(src)||!fs.readFileSync(src).equals(fs.readFileSync(bak)))throw new Error("history_backup_v2_mismatch:"+rel);}
    if(!fs.existsSync(NEXUS_RANGE_V2_STATE_BACKUP)){if(!fs.existsSync(STATE_FILE))throw new Error("state_file_missing_v2");fs.copyFileSync(STATE_FILE,NEXUS_RANGE_V2_STATE_BACKUP);}
    if(!fs.readFileSync(STATE_FILE).equals(fs.readFileSync(NEXUS_RANGE_V2_STATE_BACKUP)))throw new Error("state_backup_v2_mismatch");
    const perFile={};let dailyRemoved=0;const removedIds=[];
    for(const name of fs.readdirSync(HISTORY_DIR).filter(n=>/^\d{4}-\d{2}-\d{2}\.json$/.test(n))){
      const dateKey=name.slice(0,10),file=path.join(HISTORY_DIR,name),rows=JSON.parse(fs.readFileSync(file,"utf8"));
      if(!Array.isArray(rows))throw new Error("daily_history_not_array_v2:"+name);
      const kept=[];let removed=0;
      for(const row of rows){const epoch=nexusRangeV2Epoch(row,dateKey);if(epoch>=from&&epoch<to){removed++;if(row?.id!=null)removedIds.push(String(row.id));}else kept.push(row);}
      if(removed){if(kept.length)nexusCleanupAtomicWrite(file,JSON.stringify(kept));else fs.unlinkSync(file);perFile[name]=removed;dailyRemoved+=removed;}
    }
    const stateRaw=JSON.parse(fs.readFileSync(STATE_FILE,"utf8"));let stateRemoved=0;
    if(Array.isArray(stateRaw.history)){
      stateRaw.history=stateRaw.history.filter(row=>{const epoch=nexusRangeV2Epoch(row);if(epoch>=from&&epoch<to){stateRemoved++;if(row?.id!=null)removedIds.push(String(row.id));return false;}return true;});
      nexusCleanupAtomicWrite(STATE_FILE,JSON.stringify(stateRaw));
      history=history.filter(row=>{const epoch=nexusRangeV2Epoch(row);return !(epoch>=from&&epoch<to);});
    }
    for(const id of removedIds)historyDeletionTombstones.add(id);
    if(removedIds.length)persistHistoryDeletionTombstones();
    if(!saveState())throw new Error("state_save_after_v2_cleanup_failed");
    const verifyFiles={};let remainingDaily=0;
    for(const name of fs.readdirSync(HISTORY_DIR).filter(n=>/^\d{4}-\d{2}-\d{2}\.json$/.test(n))){
      const dateKey=name.slice(0,10),rows=JSON.parse(fs.readFileSync(path.join(HISTORY_DIR,name),"utf8"));
      const n=rows.filter(row=>{const t=nexusRangeV2Epoch(row,dateKey);return t>=from&&t<to;}).length;
      if(n){verifyFiles[name]=n;remainingDaily+=n;}
    }
    const remainingState=(Array.isArray(stateRaw.history)?stateRaw.history:[]).filter(row=>{const t=nexusRangeV2Epoch(row);return t>=from&&t<to;}).length;
    if(remainingDaily||remainingState)throw new Error("range_v2_readback_failed");
    const report={fromUtc:new Date(from).toISOString(),toUtcExclusive:new Date(to).toISOString(),backup:NEXUS_RANGE_V2_HISTORY_BACKUP,stateBackup:NEXUS_RANGE_V2_STATE_BACKUP,dailyRemoved,dailyPerFile:perFile,stateRemoved,tombstonesAdded:removedIds.length,remainingDaily,remainingState,verified:true,at:now()};
    fs.writeFileSync(NEXUS_RANGE_V2_MARKER,JSON.stringify(report,null,2),{flag:"wx",mode:0o600});
    console.log("NEXUS_HISTORY_RANGE_V2_VERIFIED",JSON.stringify(report));console.log("limpeza concluída");
  } else console.log("NEXUS_HISTORY_RANGE_V2_ALREADY_DONE");
} catch(err) { console.error("NEXUS_HISTORY_RANGE_V2_FAILED",JSON.stringify({error:String(err?.message||err).slice(0,400),markerWritten:false})); }

process.on("uncaughtException",err=>{
  console.error(JSON.stringify({level:"fatal",event:"uncaught_exception",at:Date.now(),message:String(err?.message||err).slice(0,500)}));
  setTimeout(()=>process.exit(1),50);
});

app.listen(PORT, () => {
  startQuotexFeed();
  // H1 Reteste removido: nenhum scanner PRICE_ACTION é iniciado.

  console.log(`NEXUS Cloud v3.27.1 — regular live-feed authority fallback ouvindo na porta ${PORT}`);

  startIq().then(() => {
    setTimeout(() => {
      const requested=requestHistoricalDirectAuditCandles();
      setTimeout(() => {
        const audit=auditHistoricalDirectWinsFromStoredIqPrices();
        console.log("NEXUS_HISTORICAL_DIRECT_AUDIT_COMPLETE",JSON.stringify({requested,...audit}));
      },8000);
    },15000);
  }).catch(err => {
    console.error("Inicialização IQ Option:", err.message);
    scheduleReconnect();
  });
});


