'use strict';
const http=require('node:http'),https=require('node:https'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const staticCache=new Map();
// Keep the persistent Cloud service as the single API authority.
const upstream=new URL('https://nexus-binary-cloud-production-33faccff.up.railway.app');
const assets=new Set(['index.html','styles.css','app.js','trading-manager.js','web-shim.js','history-backfill.js','admin-accounts.js','admin-dashboard.js','notice-center.js','firebase-config.js','manifest.webmanifest','icon.svg','sw.js']);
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
  const file=path.join(__dirname,name);
  fs.stat(file,(statError,stat)=>{
    if(statError||!stat.isFile()){res.writeHead(404);res.end();return;}
    const cached=staticCache.get(name);
    const send=data=>{
      const etag=data.etag,lastModified=stat.mtime.toUTCString(),baseHeaders={'content-type':mime[path.extname(name)]||'application/octet-stream','cache-control':'no-cache','x-content-type-options':'nosniff','etag':etag,'last-modified':lastModified,'vary':'Accept-Encoding'};
      if(req.headers['if-none-match']&&req.headers['if-none-match'].split(/,\s*/).includes(etag)){res.writeHead(304,baseHeaders);res.end();return;}
      const accept=String(req.headers['accept-encoding']||'');
      let body=data.raw,encoding='';
      if(data.raw.length>=512&&/\bbr\b/.test(accept)){body=data.br;encoding='br';}
      else if(data.raw.length>=512&&/\bgzip\b/.test(accept)){body=data.gzip;encoding='gzip';}
      const headers={...baseHeaders,'content-length':body.length};
      if(encoding)headers['content-encoding']=encoding;
      res.writeHead(200,headers);res.end(req.method==='HEAD'?undefined:body);
    };
    if(cached&&cached.mtimeMs===stat.mtimeMs&&cached.size===stat.size){send(cached);return;}
    fs.readFile(file,(error,data)=>{
      if(error){res.writeHead(404);res.end();return;}
      const etag='W/"'+crypto.createHash('sha1').update(data).digest('hex')+'"';
      const item={raw:data,gzip:zlib.gzipSync(data,{level:6}),br:zlib.brotliCompressSync(data,{params:{[zlib.constants.BROTLI_PARAM_QUALITY]:4}}),etag,mtimeMs:stat.mtimeMs,size:stat.size};
      staticCache.set(name,item);send(item);
    });
  });
}
if(require.main===module)http.createServer(handler).listen(Number(process.env.PORT||8080),'0.0.0.0');
module.exports={handler};
