const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const {test} = require('node:test');
const path = require('node:path');
const shim = fs.readFileSync(path.join(__dirname, 'reference/web-shim.js'), 'utf8');
const adapter = fs.readFileSync(path.join(__dirname, '../app/src/main/assets/native-adapter.js'), 'utf8');
const origin = 'https://nexusbinary.up.railway.app';
const settle = () => new Promise(resolve => setImmediate(resolve));

function environment(native) {
  const values = new Map(), requests = [], callbacks = [], nativeCalls = [], responses = [];
  const storage = {getItem:k => values.get(k) ?? null, setItem:(k,v) => values.set(k,String(v)), removeItem:k => values.delete(k)};
  const idb = new Map();
  const database = {objectStoreNames:{contains:()=>true}, close(){}, transaction() {
    const tx = {objectStore:()=>({get(key) {const q={};queueMicrotask(()=>{q.result=idb.get(key);q.onsuccess();tx.oncomplete?.();});return q;},
      put(value,key){idb.set(key,value);queueMicrotask(()=>tx.oncomplete?.());}})};return tx;
  }};
  const transport = {postMessage(raw) {const m=JSON.parse(raw);nativeCalls.push(m);queueMicrotask(()=>transport.onmessage({data:JSON.stringify({id:m.id,ok:true,value:m.method==='identity'?{deviceId:'android-id-existing',publicKey:'android-public-key-existing'}:m.method==='sign'?'android-signature':true})}));}};
  const ctx = {URL,Request,Response,Headers,AbortController,TextEncoder,Uint8Array,crypto:webcrypto,btoa:s=>Buffer.from(s,'binary').toString('base64'),
    console:{info(){}},location:{origin,href:origin+'/',reload(){}},localStorage:storage,sessionStorage:storage,
    navigator:{},document:{documentElement:{dataset:{}},getElementById:()=>null,addEventListener(){}},addEventListener(){},
    indexedDB:{open(){const q={};queueMicrotask(()=>{q.result=database;q.onsuccess()});return q;}},
    setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},
    firebase:{auth:()=>({currentUser:{uid:'fixture-user',getIdToken:async()=> 'fixture-token'},onAuthStateChanged(){}})},
    NexusCloud:{onStatus(){},onSnapshot:p=>callbacks.push({snapshot:p}),onHistoryPage:p=>callbacks.push({history:p})},
    fetch:async(input,init)=>{const r=new Request(input,init),body=r.method==='POST'?JSON.parse(await r.clone().text()):null;
      const u=new URL(r.url);requests.push({path:u.pathname,query:[...u.searchParams].filter(([k])=>k!=='t'),method:r.method,body,auth:r.headers.get('Authorization')});
      const custom=responses.shift();if(custom)return custom(r);
      return new Response(JSON.stringify({ok:true,nexus:'online',rows:[{id:'fixture-history'}],availableDays:[]}),{status:200,headers:{'Content-Type':'application/json'}});}
  };
  ctx.window=ctx;ctx.top=ctx;
  if(native)ctx.NexusNativeTransport=transport;
  vm.createContext(ctx);
  if(native)vm.runInContext(adapter,ctx);
  assert.equal(ctx.NexusAndroid,undefined,'native adapter must allow official shim to initialize');
  vm.runInContext(shim,ctx);
  return {ctx,storage,requests,callbacks,nativeCalls,responses};
}

test('all 36 market/timeframe/recovery/history-filter combinations preserve exact web requests and responses',async()=>{
  const web=environment(false),apk=environment(true);
  for(const market of ['REGULAR','OTC'])for(const tf of ['M1','M5'])for(const rec of ['NONE','G1','G2'])for(const filter of ['ALL','REGULAR','OTC']){
    for(const e of [web,apk]){
      e.storage.setItem('nexusStrategyTf',tf);e.storage.setItem('nexusRecoveryMode',rec);e.storage.setItem('nexusMarketMode',market);
      await e.ctx.NexusAndroid.setCloudStrategyMode(market,tf,rec);
      e.ctx.NexusAndroid.requestCloudHistoryPage(0,250,tf,rec,filter,'2026-09-18');
    }
    await settle();await settle();
    assert.deepEqual(apk.requests,web.requests);assert.equal(JSON.stringify(apk.callbacks),JSON.stringify(web.callbacks));
  }
  assert.equal(apk.callbacks.filter(x=>x.history).length,36);
});

test('old history responses cannot repaint a newer M5/OTC/G2 selection',async()=>{
  for(const native of [false,true]){
    const e=environment(native);let release;
    e.responses.push(()=>new Promise(resolve=>{release=resolve}));
    e.ctx.NexusAndroid.requestCloudHistoryPage(0,250,'M1','NONE','ALL','2026-09-18');await settle();
    e.storage.setItem('nexusStrategyTf','M5');e.storage.setItem('nexusRecoveryMode','G2');
    await e.ctx.NexusAndroid.setCloudStrategyMode('OTC','M5','G2');
    release(new Response(JSON.stringify({rows:[{id:'stale-M1-REGULAR'}]}),{status:200}));await settle();await settle();
    assert.equal(e.callbacks.filter(x=>x.history).length,0);
  }
});

test('native identity replaces only device transport fields; server errors reach unchanged site callbacks',async()=>{
  const e=environment(true);
  e.ctx.NexusAccountBindResult=raw=>e.callbacks.push(JSON.parse(raw));
  e.responses.push(()=>new Response(JSON.stringify({ok:false,error:'device_key_changed'}),{status:409}));
  await e.ctx.NexusAndroid.bindAccountSecure();await settle();
  assert.deepEqual(e.requests[0].body,{deviceId:'android-id-existing',publicKey:'android-public-key-existing'});
  assert.deepEqual(e.callbacks[0],{ok:false,error:'device_key_changed'});
  assert.equal(e.requests[0].auth,'Bearer fixture-token');
  await e.ctx.NexusAndroid.checkTrialSecure();
  assert.deepEqual(e.requests[1].query,[['deviceId','android-id-existing']]);
});

test('bridge preserves promises and native notification preferences without adding data polling',async()=>{
  const e=environment(true);
  e.storage.setItem('nexusStrategyTf','M5');e.storage.setItem('nexusRecoveryMode','G1');
  const result=e.ctx.NexusAndroid.setCloudStrategyMode('OTC','M5','G1');
  assert.equal(typeof result.then,'function');await result;await settle();
  assert.equal(e.requests.length,1);
  assert.equal(e.requests[0].path,'/web-api/config');
  const p=e.nativeCalls.filter(x=>x.method==='preferences').at(-1).args;
  assert.deepEqual(p,{enabled:true,timeframe:'M5',recovery:'G1',marketMode:'OTC'});
});

test('non-device fetch options, response bodies and foreign origins pass through untouched',async()=>{
  const e=environment(true);
  const r=await e.ctx.fetch(origin+'/web-api/snapshot',{headers:{Authorization:'Bearer fixture-token'},cache:'no-store'});
  assert.equal((await r.json()).nexus,'online');
  await e.ctx.fetch('https://example.com/web-api/account/device/bind',{method:'POST',body:JSON.stringify({deviceId:'foreign',publicKey:'foreign'})});
  assert.deepEqual(e.requests[1].body,{deviceId:'foreign',publicKey:'foreign'});
  assert.equal(e.nativeCalls.filter(x=>x.method==='identity').length,0);
});


// Check the current deployed web transport rather than an obsolete embedded UI.
test('all four live profiles and direct/G1/G2 stages preserve official snapshots without rescanning',async()=>{
  for(const market of ['REGULAR','OTC'])for(const tf of ['M1','M5'])for(const stage of ['DIRECT','MG1','MG2']) {
    for(const native of [false,true]) {
      const e=environment(native);
      await e.ctx.NexusAndroid.setCloudStrategyMode(market,tf,'G2');
      const signal={asset:market==='OTC'?'TEST-OTC':'TEST',entryAt:Date.now()+60000,expiryAt:Date.now()+360000,timeframe:tf};
      const op={id:'official-operation',asset:signal.asset,status:stage,timeframe:tf,direct:signal,g1:signal,g2:signal};
      const payload={nexus:'online',connected:true,time:Date.now(),config:{marketMode:market,timeframe:tf,recovery:'G2'},operations:{[tf]:op},history:[{id:'official-history',result:'WIN_G2'}],stats:{winG2:1},radars:{[tf]:{timeframe:tf,marketMode:market,monitored:46}}};
      e.responses.push(()=>new Response(JSON.stringify(payload),{status:200}));
      e.ctx.NexusAndroid.startCloud();await settle();await settle();
      const painted=e.callbacks.find(x=>x.snapshot)?.snapshot;
      assert(painted,'current official snapshot reaches the interface');
      delete painted.__requestStartedAt;
      assert.equal(JSON.stringify(painted),JSON.stringify(payload));
      assert(!e.requests.some(x=>x.path.endsWith('/rescan')),'opening APK does not trigger another signal');
      e.ctx.NexusAndroid.pauseCloud();
    }
  }
});
