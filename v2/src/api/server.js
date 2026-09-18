import http from "node:http";import fs from "node:fs";import path from "node:path";import {fileURLToPath} from "node:url";import {URL} from "node:url";import {parseScope} from "./scope.js";import {ok,fail,historyResponse} from "./contracts.js";
function json(res,status,body){res.writeHead(status,{"content-type":"application/json; charset=utf-8","cache-control":"no-store"});res.end(JSON.stringify(body));}
async function bodyJson(req){let raw="";for await(const x of req){raw+=x;if(raw.length>1048576)throw Object.assign(Error("body_too_large"),{statusCode:413});}if(!raw)return {};try{return JSON.parse(raw);}catch{throw Object.assign(Error("invalid_json"),{statusCode:400});}}
function bearer(req){return String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();}
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../.."),WEB=path.join(ROOT,"web"),SRC=path.join(ROOT,"src");
function staticFile(urlPath){let base=WEB,rel=urlPath==="/"?"index.html":urlPath.slice(1);if(urlPath.startsWith("/src/")){base=SRC;rel=urlPath.slice(5);}const file=path.resolve(base,rel);if(file!==base&&!file.startsWith(base+path.sep))return null;try{return fs.statSync(file).isFile()?file:null;}catch{return null;}}
function sendFile(res,file){const ext=path.extname(file),type=ext===".html"?"text/html; charset=utf-8":ext===".js"?"text/javascript; charset=utf-8":ext===".css"?"text/css; charset=utf-8":ext===".webmanifest"?"application/manifest+json":"application/octet-stream";res.writeHead(200,{"content-type":type,"cache-control":ext===".html"?"no-store":"public, max-age=300"});fs.createReadStream(file).pipe(res);}
export function createApiServer(runtime,{port=8080,verifyToken=async()=>({sub:"dev"}),requireAccess=async()=>true}={}){
 const server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,"http://localhost");
  if(req.method==="GET"&&(url.pathname==="/"||url.pathname.startsWith("/src/")||["/app.js","/style.css","/sw.js","/manifest.webmanifest"].includes(url.pathname))){const file=staticFile(url.pathname);if(file)return sendFile(res,file);}
  if(req.method==="GET"&&url.pathname==="/health")return json(res,200,ok({service:"nexus-v2",status:"online",time:Date.now()}));
  if(req.method==="GET"&&url.pathname==="/api/firebase-config")return json(res,200,ok({apiKey:process.env.FIREBASE_WEB_API_KEY||"",authDomain:process.env.FIREBASE_AUTH_DOMAIN||"nexus-binary.firebaseapp.com",projectId:process.env.FIREBASE_PROJECT_ID||"nexus-binary",appId:process.env.FIREBASE_WEB_APP_ID||""}));
  if(req.method==="GET"&&url.pathname==="/api/app-update")return json(res,200,ok(runtime.updates?.metadata?.()||{version:"2.0.0"}));
  if(url.pathname.startsWith("/api/v2/")){const user=await verifyToken(bearer(req));if(!user?.sub)return json(res,401,fail("unauthorized","Authentication required"));
   if(req.method==="POST"&&url.pathname==="/api/v2/device/challenge"){const x=await bodyJson(req);return json(res,200,ok(runtime.deviceProof.challenge(user.sub,x.deviceId,x.publicKey)));}
   if(req.method==="POST"&&url.pathname==="/api/v2/device/activate"){const x=await bodyJson(req);return json(res,200,ok(runtime.deviceProof.activate(user.sub,x.deviceId,x.publicKey,x.challenge,x.signature)));}
   if(req.method==="GET"&&url.pathname==="/api/v2/access")return json(res,200,ok(runtime.firebaseAccess?await runtime.firebaseAccess.state(user):runtime.access?.state(user.sub)||{allowed:await requireAccess(user)}));
   if(req.method==="POST"&&url.pathname==="/api/v2/trial/activate"){const x=await bodyJson(req);if(!runtime.access)return json(res,501,fail("trial_unavailable","Trial unavailable"));return json(res,200,ok(runtime.access.activateTrial({uid:user.sub,deviceId:x.deviceId,keyFingerprint:x.keyFingerprint})));}
   if(!await requireAccess(user))return json(res,403,fail("access_required","Commercial access required"));
   if(req.method==="GET"&&url.pathname==="/api/v2/config")return json(res,200,ok(runtime.preferences.get(user.sub)));
   if(req.method==="POST"&&url.pathname==="/api/v2/config")return json(res,200,ok(runtime.preferences.set(user.sub,await bodyJson(req))));
   if(req.method==="POST"&&url.pathname==="/api/v2/push/register"){const x=await bodyJson(req);runtime.pushRegistry.register(user.sub,x.token);return json(res,200,ok({registered:true}));}
   if(req.method==="DELETE"&&url.pathname==="/api/v2/push/register"){const x=await bodyJson(req);runtime.pushRegistry.unregister(user.sub,x.token);return json(res,200,ok({registered:false}));}
   if(req.method==="GET"&&url.pathname==="/api/v2/admin/overview"){const access=runtime.firebaseAccess?await runtime.firebaseAccess.state(user):null,account=runtime.accountStore.get(user.sub);if(access?.status!=="ADMIN"&&account?.role!=="ADMIN")return json(res,403,fail("forbidden","Admin required"));const local=runtime.admin.overview();if(!runtime.firebaseAdmin?.configured())return json(res,200,ok(local));const users=await runtime.firebaseAdmin.listUsers();return json(res,200,ok({...local,registeredTotal:users.length,accounts:users.map(x=>({uid:x.localId,email:x.email||"",disabled:Boolean(x.disabled),createdAt:Number(x.createdAt||0)}))}));}
   if(req.method==="GET"&&url.pathname==="/api/v2/diagnostics"){const scope=parseScope(Object.fromEntries(url.searchParams));return json(res,200,ok(runtime.diagnostics.snapshot(scope)));}
   if(req.method==="GET"&&url.pathname==="/api/v2/snapshot"){const scope=parseScope(Object.fromEntries(url.searchParams));return json(res,200,ok(runtime.snapshots.snapshot({scope,date:url.searchParams.get("date")||null})));}
   if(req.method==="GET"&&url.pathname==="/api/v2/history"){const scope=parseScope(Object.fromEntries(url.searchParams));return json(res,200,historyResponse(runtime.historyStore.query({scope,date:url.searchParams.get("date")||null,offset:Number(url.searchParams.get("offset")||0),limit:Math.min(250,Number(url.searchParams.get("limit")||250))})));}
  }
  return json(res,404,fail("not_found","Route not found"));
 }catch(e){return json(res,e.statusCode||500,fail(e.message||"internal_error",e.statusCode?e.message:"Internal error"));}});
 return {server,start:()=>new Promise(resolve=>server.listen(port,resolve)),stop:()=>new Promise(resolve=>server.close(resolve))};
}
