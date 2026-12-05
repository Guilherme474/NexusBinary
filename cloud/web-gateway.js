"use strict";
const https=require("https");
const http=require("http");
const crypto=require("crypto");
const express=require("express");
const path=require("path");
const CERT_URL="https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const CERT_TTL_MS=3600000,CERT_RETRY_MS=60000,CERT_TIMEOUT_MS=10000,INTERNAL_TIMEOUT_MS=15000;
let certCache=null,certAt=0;
function getJson(url){return new Promise((resolve,reject)=>{
  const req=https.get(url,r=>{let d="";r.on("data",c=>d+=c);r.on("end",()=>{
    if(r.statusCode<200||r.statusCode>=300)return reject(new Error("cert_http_"+r.statusCode));
    try{resolve(JSON.parse(d))}catch(e){reject(e)}
  })});
  req.setTimeout(CERT_TIMEOUT_MS,()=>req.destroy(new Error("cert_timeout")));
  req.on("error",reject);
})}
async function loadCerts(){
  if(certCache&&Date.now()-certAt<=CERT_TTL_MS)return certCache;
  try{certCache=await getJson(CERT_URL);certAt=Date.now();}
  catch(e){
    // Sem cache: não há como validar o token agora. Com cache antigo: continua usando e tenta de novo em 1 min.
    if(!certCache){const err=new Error("auth_unavailable");err.unavailable=true;err.cause=e;throw err;}
    certAt=Date.now()-CERT_TTL_MS+CERT_RETRY_MS;
  }
  return certCache;
}
async function verifyFirebase(token){
  if(!token)throw new Error("token_required");
  const p=token.split(".");if(p.length!==3)throw new Error("bad_token");
  const head=JSON.parse(Buffer.from(p[0],"base64url").toString());
  const body=JSON.parse(Buffer.from(p[1],"base64url").toString());
  const certs=await loadCerts();
  const cert=certs[head.kid];if(!cert)throw new Error("bad_kid");
  const v=crypto.createVerify("RSA-SHA256");v.update(p[0]+"."+p[1]);v.end();if(!v.verify(cert,Buffer.from(p[2],"base64url")))throw new Error("bad_signature");
  const project="nexus-binary",now=Math.floor(Date.now()/1000);
  if(body.aud!==project||body.iss!==`https://securetoken.google.com/${project}`||Number(body.exp||0)<=now||!body.sub)throw new Error("bad_claims");
  return body;
}
function internal(pathname,method,bearer,body){return new Promise((resolve,reject)=>{
  const port=Number(process.env.PORT||3000),data=body?JSON.stringify(body):null;
  const headers={"X-NEXUS-Key":String(process.env.NEXUS_API_KEY||""),Authorization:`Bearer ${bearer}`};
  if(data){headers["Content-Type"]="application/json";headers["Content-Length"]=Buffer.byteLength(data)}
  const req=http.request({hostname:"127.0.0.1",port,path:pathname,method,headers},r=>{let d="";r.on("data",c=>d+=c);r.on("end",()=>resolve({status:r.statusCode,type:r.headers["content-type"],body:d}))});
  req.setTimeout(INTERNAL_TIMEOUT_MS,()=>req.destroy(new Error("internal_timeout")));
  req.on("error",reject);if(data)req.write(data);req.end();
})}
function bearerOf(req){return String(req.headers.authorization||"").replace(/^Bearer\\s+/i,"").trim()}
// Token inválido => 401. Falha ao validar (certificados do Google fora do ar) => 503.
// Falha do servidor interno => 502 (antes tudo virava 401 e escondia o erro real).
async function forward(req,res,target,method,body){
  const bearer=bearerOf(req);
  try{await verifyFirebase(bearer)}
  catch(e){
    if(e&&e.unavailable){console.error("NEXUS_GATEWAY_AUTH_UNAVAILABLE",e.cause&&e.cause.message||e.message);return res.status(503).json({ok:false,error:"auth_unavailable"})}
    return res.status(401).json({ok:false,error:"unauthorized"});
  }
  if(!target)return res.status(404).json({error:"not_found"});
  try{const out=await internal(target,method,bearer,body);res.status(out.status).type(out.type||"application/json").send(out.body)}
  catch(e){console.error("NEXUS_GATEWAY_INTERNAL_ERROR",method,String(target).split("?")[0],e&&e.message);res.status(502).json({ok:false,error:"gateway_error"})}
}
const originalListen=express.application.listen;
express.application.listen=function(){
  const app=this;
  app.use("/web",express.static(path.join(__dirname,"../web"),{index:"index.html",etag:false,maxAge:0}));
  // "admin/accounts" saiu deste mapa: já é atendido por cloud/admin-accounts.js (e :resource não aceita "/").
  const map={snapshot:"/api/user-snapshot",history:"/api/history",config:"/api/user-config"};
  app.get("/web-api/:resource",(req,res)=>{
    let target=map[req.params.resource];
    if(target&&req.params.resource==="history"){const q=new URLSearchParams(req.query||{});if(!q.has("limit"))q.set("limit","500");target+="?"+q.toString()}
    return forward(req,res,target,"GET");
  });
  app.post("/web-api/config",(req,res)=>forward(req,res,"/api/user-config","POST",req.body||{}));
  app.post("/web-api/history/clear",(req,res)=>forward(req,res,"/api/history/clear","POST",req.body||{}));
  return originalListen.apply(app,arguments);
};
