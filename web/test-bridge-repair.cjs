const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const values=new Map([['nexusMarketMode','REGULAR'],['nexusStrategyTf','M1']]);
const snapshots=[],requests=[],pending=[];
let currentToken='test-token';
const user={uid:'test-user',getIdToken:async force=>{if(force)currentToken='fresh-token';return currentToken}};
let initialized=false;
const auth=()=>{assert(initialized,'Firebase must initialize before auth');return {currentUser:user,onAuthStateChanged(){}}};
const firebaseSdk={auth,apps:[],initializeApp(){initialized=true;firebaseSdk.apps.push({})}};
const window={firebase:firebaseSdk,NEXUS_FIREBASE_CONFIG:{projectId:'test-project'},NexusCloud:{onSnapshot:s=>snapshots.push(s),onStatus(){}},addEventListener(){}};
const context={window,firebase:window.firebase,location:{origin:'https://nexus.test'},localStorage:{getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)},
  document:{documentElement:{dataset:{}},addEventListener(){},visibilityState:'visible'},navigator:{},sessionStorage:{getItem(){},setItem(){}},
  console,crypto:require('node:crypto').webcrypto,AbortController,setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},
  fetch:async(url,opt)=>{requests.push({url,body:opt.body,authorization:opt.headers.Authorization});if(url.includes('/snapshot')&&opt.headers.Authorization==='Bearer test-token')return {ok:false,status:401,json:async()=>({error:'invalid_firebase_token'})};if(url.includes('/snapshot'))return new Promise(resolve=>pending.push(resolve));return {ok:true,status:200,json:async()=>({ok:true})}}
};
vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'web-shim.js'),'utf8'),context);
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const answer=mode=>({ok:true,json:async()=>({nexus:'online',connected:true,time:Date.now(),config:{marketMode:mode,timeframe:'M1'},operations:{M1:null,M5:null}})});
(async()=>{
  window.NexusAndroid.startCloud();await flush();assert.equal(pending.length,1);
  await window.NexusAndroid.setCloudStrategyMode('OTC','M1','G1');
  pending.shift()(answer('REGULAR'));await flush();assert.equal(snapshots.length,0,'old market response discarded');
  window.NexusAndroid.requestCloudSync();await flush();pending.shift()(answer('OTC'));await flush();
  assert.equal(snapshots.length,1);assert.equal(snapshots[0].config.marketMode,'OTC');
  assert.equal(JSON.parse(values.get('nexusLastCloudSnapshotV1')).uid,user.uid);
  const config=JSON.parse(requests.find(x=>x.url.endsWith('/config')).body);
  assert.equal(config.marketMode,'OTC');assert.equal(config.recovery,'G1');
  assert(!requests.some(x=>x.url.endsWith('/rescan')),'opening UI never starts another signal');
  assert(requests.some(x=>x.url.includes('/snapshot')&&x.authorization==='Bearer fresh-token'),'expired token is force-refreshed once');
  // A revoked/invalid token must stop the 1.5s poll instead of hammering Cloud.
  currentToken='revoked-token';
  const beforeRejected=requests.length;
  const originalFetch=context.fetch;
  context.fetch=async(url,opt)=>{requests.push({url,body:opt.body,authorization:opt.headers.Authorization});if(url.includes('/snapshot'))return {ok:false,status:401,json:async()=>({error:'session_revoked'})};return originalFetch(url,opt)};
  window.NexusAndroid.requestCloudSync();await flush();
  const afterRejected=requests.length;
  window.NexusAndroid.requestCloudSync();await flush();
  assert.equal(requests.length,afterRejected,'invalid session pauses further snapshot requests');
  window.NexusAndroid.setCloudAuthToken('new-session-token');
  window.NexusAndroid.pauseCloud();
  values.set('nexusLastCloudSnapshotV1',JSON.stringify({uid:'another-user',savedAt:Date.now(),snapshot:{config:{marketMode:'OTC'}}}));
  window.NexusAndroid.startCloud();await flush();assert.equal(snapshots.length,1,'other account cache never shown');
  window.NexusAndroid.pauseCloud();pending.shift()(answer('OTC'));await flush();assert.equal(snapshots.length,1,'paused response discarded');
  console.log('PASS: market-change race, correct config, account-scoped cache, passive UI and pause');
})().catch(e=>{console.error(e);process.exitCode=1});
