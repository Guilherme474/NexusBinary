import http from "node:http";import fs from "node:fs";import path from "node:path";import {fileURLToPath} from "node:url";import {URL} from "node:url";import {parseScope} from "./scope.js";import {ok,fail,historyResponse} from "./contracts.js";
function json(res,status,body){res.writeHead(status,{"content-type":"application/json; charset=utf-8","cache-control":"no-store"});res.end(JSON.stringify(body));}
function bearer(req){return String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();}
export function createApiServer(runtime,{port=8080,verifyToken=async()=>({sub:"dev"}),requireAccess=async()=>true}={}){
 const server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,"http://localhost");
  if(req.method==="GET"&&(url.pathname==="/"||url.pathname.startsWith("/src/")||["/app.js","/style.css","/sw.js","/manifest.webmanifest"].includes(url.pathname))){const file=staticFile(url.pathname);if(file)return sendFile(res,file);}
  if(req.method==="GET"&&url.pathname==="/health")return json(res,200,ok({service:"nexus-v2",status:"online",time:Date.now()}));
  if(req.method==="GET"&&url.pathname==="/api/app-update")return json(res,200,ok(runtime.updates?.metadata?.()||{version:"2.0.0"}));
  if(url.pathname.startsWith("/api/v2/")){const user=await verifyToken(bearer(req));if(!user?.sub)return json(res,401,fail("unauthorized","Authentication required"));if(!await requireAccess(user))return json(res,403,fail("access_required","Commercial access required"));
   if(req.method==="GET"&&url.pathname==="/api/v2/snapshot"){const scope=parseScope(Object.fromEntries(url.searchParams));return json(res,200,ok(runtime.snapshots.snapshot({scope,date:url.searchParams.get("date")||null})));}
   if(req.method==="GET"&&url.pathname==="/api/v2/history"){const scope=parseScope(Object.fromEntries(url.searchParams));return json(res,200,historyResponse(runtime.historyStore.query({scope,date:url.searchParams.get("date")||null,offset:Number(url.searchParams.get("offset")||0),limit:Math.min(250,Number(url.searchParams.get("limit")||250))})));}
  }
  return json(res,404,fail("not_found","Route not found"));
 }catch(e){return json(res,e.statusCode||500,fail(e.message||"internal_error",e.statusCode?e.message:"Internal error"));}});
 return {server,start:()=>new Promise(resolve=>server.listen(port,resolve)),stop:()=>new Promise(resolve=>server.close(resolve))};
}
