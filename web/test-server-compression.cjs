const assert=require('node:assert/strict');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const {handler}=require('./server.cjs');
const server=http.createServer(handler);
function request(port,method,url,acceptEncoding){
  return new Promise((resolve,reject)=>{
    const headers={};if(acceptEncoding!==undefined)headers['accept-encoding']=acceptEncoding;
    const req=http.request({host:'127.0.0.1',port,method,path:url,headers,agent:false},res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
    });req.on('error',reject);req.end();
  });
}
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const port=server.address().port;
 try{
  for(const name of ['app.js','styles.css','index.html','manifest.webmanifest','icon.svg']){
    const result=await request(port,'GET','/'+name,'gzip');
    assert.equal(result.status,200,name+' status');
    assert.equal(result.headers['content-encoding'],'gzip',name+' gzip');
    assert.match(result.headers.vary,/Accept-Encoding/i,name+' vary');
    assert.deepEqual(zlib.gunzipSync(result.body),fs.readFileSync(path.join(__dirname,name)),name+' round trip');
    assert.equal(Number(result.headers['content-length']),result.body.length,name+' compressed length');
  }
  const css=await request(port,'GET','/styles.css');
  assert.equal(css.headers['content-type'],'text/css; charset=utf-8');
  assert.equal(css.headers['content-encoding'],undefined);
  assert.deepEqual(css.body,fs.readFileSync(path.join(__dirname,'styles.css')));
  assert.match(css.headers.vary,/Accept-Encoding/i);
  const disabled=await request(port,'GET','/app.js','gzip;q=0, *;q=1');
  assert.equal(disabled.headers['content-encoding'],undefined,'explicit gzip q=0 is respected');
  const compressed=await request(port,'GET','/app.js','gzip');
  const head=await request(port,'HEAD','/app.js','gzip');
  assert.equal(head.status,200);assert.equal(head.headers['content-encoding'],'gzip');
  assert.equal(head.headers['content-length'],compressed.headers['content-length']);
  assert.equal(head.body.length,0,'HEAD never returns a body');
  const missing=await request(port,'GET','/not-an-asset.js','gzip');
  assert.equal(missing.status,404);
  console.log('PASS: gzip assets, MIME types, Vary, q=0, HEAD semantics and uncompressed fallback');
 }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
})().catch(error=>{console.error(error);process.exitCode=1;});
