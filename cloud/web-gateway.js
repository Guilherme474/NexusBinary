"use strict";
const https=require("https");
const crypto=require("crypto");
const express=require("express");
const path=require("path");
let certCache=null,certAt=0;
function getJson(url){return new Promise((resolve,reject)=>{https.get(url,r=>{let d="";r.on("data",c=>d+=c);r.on("end",()=>{try{resolve(JSON.parse(d))}catch(e){reject(e)}})}).on("error",reject)})}
async function verifyFirebase(token){
  if(!token)throw new Error("token_required");
  const p=token.split(".");if(p.length!==3)throw new Error("bad_token");
  const head=JSON.parse(Buffer.from(p[0],"base64url").toString());
  const body=JSON.parse(Buffer.from(p[1],"base64url").toString());
  if(!certCache||Date.now()-certAt>3600000){certCache=await getJson("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com");certAt=Date.now()}
  const cert=certCache[head.kid];if(!cert)throw new Error("bad_kid");
  const v=crypto.createVerify("RSA-SHA256");v.update(p[0]+"."+p[1]);v.end();if(!v.verify(cert,Buffer.from(p[2],"base64url")))throw new Error("bad_signature");
  const project="nexus-binary",now=Math.floor(Date.now()/1000);
  if(body.aud!==project||body.iss!==`https://securetoken.google.com/${project}`||Number(body.exp||0)<=now||!body.sub)throw new Error("bad_claims");
  return body;
}
function internal(pathname,method,bearer,body){return new Promise((resolve,reject)=>{
  const port=Number(process.env.PORT||3000),data=body?JSON.stringify(body):null;
  const headers={"X-NEXUS-Key":String(process.env.NEXUS_API_KEY||""),Authorization:`Bearer ${bearer}`};
  if(data){headers["Content-Type"]="application/json";headers["Content-Length"]=Buffer.byteLength(data)}
  const req=require("http").request({hostname:"127.0.0.1",port,path:pathname,method,headers},r=>{let d="";r.on("data",c=>d+=c);r.on("end",()=>resolve({status:r.statusCode,type:r.headers["content-type"],body:d}))});req.on("error",reject);if(data)req.write(data);req.end();
})}
const originalListen=express.application.listen;
express.application.listen=function(){
  const app=this;
  app.use("/web",express.static(path.join(__dirname,"../web"),{index:"index.html",etag:false,maxAge:0}));
  app.get("/web-api/admin/accounts",async(req,res)=>{try{const bearer=String(req.headers.authorization||"").replace(/^Bearer\\s+/i,"").trim();await verifyFirebase(bearer);const out=await internal("/api/admin/accounts","GET",bearer);res.status(out.status).type(out.type||"application/json").send(out.body)}catch(e){res.status(401).json({ok:false,error:"unauthorized"})}});\n  app.get("/web-api/access/status",async(req,res)=>{try{const bearer=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();await verifyFirebase(bearer);const q=new URLSearchParams(req.query||{});const out=await internal("/api/access/status?"+q.toString(),"GET",bearer);res.status(out.status).type(out.type||"application/json").send(out.body)}catch(e){res.status(401).json({ok:false,error:"unauthorized"})}});
  app.post("/web-api/device/challenge",async(req,res)=>{try{const bearer=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();await verifyFirebase(bearer);const out=await internal("/api/device/challenge","POST",bearer,req.body||{});res.status(out.status).type(out.type||"application/json").send(out.body)}catch(e){res.status(401).json({ok:false,error:"unauthorized"})}});
  app.post("/web-api/access/trial/activate",async(req,res)=>{try{const bearer=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();await verifyFirebase(bearer);const out=await internal("/api/access/trial/activate","POST",bearer,req.body||{});res.status(out.status).type(out.type||"application/json").send(out.body)}catch(e){res.status(401).json({ok:false,error:"unauthorized"})}});
  app.get("/web-api/:resource",async(req,res)=>{
    try{const bearer=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();await verifyFirebase(bearer);
      const map={snapshot:"/api/user-snapshot",history:"/api/history",config:"/api/user-config","admin/accounts":"/api/admin/accounts"};let target=map[req.params.resource];if(!target)return res.status(404).json({error:"not_found"});
      if(req.params.resource==="history"){const q=new URLSearchParams(req.query||{});if(!q.has("limit"))q.set("limit","500");target+="?"+q.toString()}
      const out=await internal(target,"GET",bearer);res.status(out.status).type(out.type||"application/json").send(out.body);
    }catch(e){res.status(401).json({ok:false,error:"unauthorized"})}
  });
  app.post("/web-api/config",async(req,res)=>{try{const bearer=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();await verifyFirebase(bearer);const out=await internal("/api/user-config","POST",bearer,req.body||{});res.status(out.status).type(out.type||"application/json").send(out.body)}catch(e){res.status(401).json({ok:false,error:"unauthorized"})}});
  app.post("/web-api/history/clear",async(req,res)=>{try{const bearer=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();await verifyFirebase(bearer);const out=await internal("/api/history/clear","POST",bearer,req.body||{});res.status(out.status).type(out.type||"application/json").send(out.body)}catch(e){res.status(401).json({ok:false,error:"unauthorized"})}});
  return originalListen.apply(app,arguments);
};
