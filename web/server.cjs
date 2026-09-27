'use strict';
const http=require('node:http'),https=require('node:https'),fs=require('node:fs'),path=require('node:path');
// Keep the existing Cloud and its persistent data; expose it through the official site.
const upstream=new URL('https://nexusbinary-production.up.railway.app');
const assets=new Set(['index.html','styles.css','app.js','web-shim.js','history-backfill.js','admin-accounts.js','firebase-config.js','manifest.webmanifest','icon.svg','sw.js']);
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'};
function handler(req,res){
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/health'||/^\/(web-api|mobile-api|api)\//.test(url.pathname)){
    const headers={...req.headers,host:upstream.host};
    delete headers.connection;
    const proxy=https.request({hostname:upstream.hostname,port:443,path:req.url,method:req.method,headers},response=>{
      const out={...response.headers,'cache-control':'no-store'};
      delete out.connection;res.writeHead(response.statusCode,out);response.pipe(res);
    });
    proxy.setTimeout(30000,()=>proxy.destroy(new Error('upstream_timeout')));
    proxy.on('error',()=>{if(!res.headersSent)res.writeHead(502,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({ok:false,error:'cloud_unavailable'}));});
    req.on('aborted',()=>proxy.destroy());req.pipe(proxy);return;
  }
  if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);res.end();return;}
  if(url.pathname==='/ready'){res.writeHead(200,{'content-type':'application/json'});res.end('{"ok":true}');return;}
  const name=url.pathname==='/'?'index.html':url.pathname.slice(1);
  if(!assets.has(name)){res.writeHead(404);res.end();return;}
  fs.readFile(path.join(__dirname,name),(error,data)=>{
    if(error){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'content-type':mime[path.extname(name)]||'application/octet-stream','cache-control':'no-cache','x-content-type-options':'nosniff','content-security-policy':"frame-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});
    res.end(req.method==='HEAD'?undefined:data);
  });
}
if(require.main===module)http.createServer(handler).listen(Number(process.env.PORT||8080),'0.0.0.0');
module.exports={handler};
