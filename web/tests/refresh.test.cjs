const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function storage(){const m=new Map([['nexusStrategyTf','M1'],['nexusRecoveryMode','NONE'],['nexusMarketMode','REGULAR']]);return {getItem:k=>m.get(k)||null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}}
function bridge(){
  const requests=[],pages=[],user={uid:'test-user',getIdToken:async()=>'test-token'};
  const auth={currentUser:user,onAuthStateChanged(){}};
  const ctx={localStorage:storage(),location:{origin:'https://example.test'},firebase:{auth:()=>auth},
    navigator:{},document:{documentElement:{dataset:{}}},crypto:{randomUUID:()=>''},console:{info(){}},
    setTimeout,clearTimeout,setInterval,clearInterval,AbortController,
    NexusCloud:{onHistoryPage:p=>pages.push(p)},
    fetch:(url,options)=>{const d=deferred();requests.push({url,options,...d});return d.promise;}};
  ctx.window=ctx;vm.createContext(ctx);vm.runInContext(read('web-shim.js'),ctx);
  return {ctx,requests,pages,reply:(i,p)=>requests[i].resolve({ok:true,json:async()=>p})};
}
test('only the latest history request paints, even when cancellation arrives too late',async()=>{
  const b=bridge(),n=b.ctx.NexusAndroid;
  const first=n.requestCloudHistoryPage(0,250,'M1','NONE','ALL','2026-09-24');
  const second=n.requestCloudHistoryPage(0,250,'M1','NONE','OTC','2026-09-23');
  await flush();b.reply(1,{rows:[{id:'new'}],date:'2026-09-23'});await second;
  b.reply(0,{rows:[{id:'old'}],date:'2026-09-24'});await first;
  assert.equal(b.pages.length,1);assert.equal(b.pages[0].rows[0].id,'new');
  assert.equal(b.pages[0].viewKey,'2026-09-23|M1|NONE|OTC|REGULAR|CURRENT');
});
test('backfill completes for both timeframes and all recoveries',async()=>{
  const b=bridge(),done=deferred();b.ctx.finished=done.resolve;
  b.ctx.NexusAndroid.requestHistoryBackfill(0,'2026-09-24','finished');
  await flush();assert.equal(b.requests.length,6);
  b.requests.forEach((_,i)=>b.reply(i,{rows:[{id:String(i)}],hasMore:i===5,date:'2026-09-24'}));
  const result=await done.promise;
  assert.equal(result.rows.length,6);assert.equal(result.nextOffset,500);assert.equal(result.hasMore,true);
});
test('failed backfill is retried instead of marking a partial history as complete',async()=>{
  const b=bridge(),done=deferred();b.ctx.finished=done.resolve;
  b.ctx.NexusAndroid.requestHistoryBackfill(0,'2026-09-24','finished');await flush();
  b.requests.forEach((r,i)=>i===2?r.reject(new Error('offline')):b.reply(i,{rows:[]}));
  assert.equal((await done.promise).error,'network');
});
test('rapid configuration changes serialize writes and keep the latest choice',async()=>{
  const b=bridge(),n=b.ctx.NexusAndroid;
  const pending=n.setCloudStrategyMode('REGULAR','M1','NONE');
  n.setCloudStrategyMode('OTC','M5','G1');n.setCloudStrategyMode('OTC','M1','G2');
  await flush();assert.equal(b.requests.length,1);
  b.reply(0,{ok:true});await flush();assert.equal(b.requests.length,2);
  assert.deepEqual(JSON.parse(b.requests[1].options.body),{marketMode:'OTC',engineSource:'CURRENT',timeframe:'M1',recovery:'G2',notifications:true});
  b.reply(1,{ok:true});await pending;
});
test('history from a previous login is never delivered to the new account',async()=>{
  const b=bridge(),pending=b.ctx.NexusAndroid.requestCloudHistoryPage(0,250,'M1','NONE','ALL','2026-09-24');
  await flush();b.ctx.firebase.auth().currentUser={uid:'another-user'};
  b.reply(0,{rows:[{id:'private'}]});await pending;assert.equal(b.pages.length,0);
});
test('switching engines discards in-flight history from the other source',async()=>{
  const b=bridge(),n=b.ctx.NexusAndroid;
  const nativeSelections=[];
  b.ctx.NexusNative={setWebStrategyMode:(...args)=>nativeSelections.push(args)};
  const old=n.requestCloudHistoryPage(0,250,'M1','NONE','ALL','2026-09-24');
  await flush();
  const config=n.setCloudEngineSource('QUOTEX');
  const current=n.requestCloudHistoryPage(0,250,'M1','NONE','ALL','2026-09-24');
  await flush();
  assert.match(b.requests[0].url,/engineSource=CURRENT/);
  assert.match(b.requests[2].url,/engineSource=QUOTEX/);
  assert.deepEqual([...nativeSelections.at(-1)],['QUOTEX','OTC','M1','NONE']);
  b.reply(2,{rows:[{id:'quotex'}],engineSource:'QUOTEX'});await current;
  b.reply(0,{rows:[{id:'current'}],engineSource:'CURRENT'});await old;
  assert.equal(b.pages.length,1);
  assert.equal(b.pages[0].rows[0].id,'quotex');
  b.reply(1,{ok:true});await config;
});

function historyApp(){
  const source=read('app.js'),requests=[],elements=new Map();
  const ctx={localStorage:storage(),console,Date,Intl,Map,Set,Promise,setTimeout,
    selectedTimeframe:'M1',selectedRecovery:'NONE',demoMode:false,lastCloudRawSnapshot:null,
    $:id=>{if(!elements.has(id))elements.set(id,{});return elements.get(id)},qsa:()=>[],
    marketMode:()=>ctx.localStorage.getItem('nexusMarketMode'),engineSource:()=>ctx.localStorage.getItem('nexusEngineSource')||'CURRENT',saoPauloDateKey:()=> '2026-09-24',
    renderHistory(){},refreshStrategyLabels(){},syncHistoryDateUi(){},toast(){},resetLiveVisualForTimeframe(){},paintIdleCard(){},
    syncCloudStrategy:()=>new Promise(()=>{}),cloudHistoryRow:x=>x,isRemovedHistoryRow:()=>false,
    NexusAndroid:{requestCloudHistoryPage:(...args)=>requests.push(args)}};
  ctx.window=ctx;vm.createContext(ctx);
  const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
  vm.runInContext([
    section('let historyMarketFilter=', 'let nexusOperation='),
    section('function currentCloudStats()', 'function mergedRealHistory()'),
    section('function historyMatchesEngineProfile(', 'function refreshStrategyLabels('),
    section('function historyRowFreshness(', 'function updateHistoryLoadUi('),
    section('function setStrategyTf(', 'function syncCloudStrategy('),
    section('function selectHistoryDate(', 'function historyMatchesStrategy('),
    'window.NexusCloud={'+section('  onHistoryPage(payload){','  onStatus(payload){')+'};',
    "cloudTodayKey=historySelectedDate='2026-09-24';"
  ].join('\n'),ctx);
  return {ctx,requests,run:s=>vm.runInContext(s,ctx)};
}
test('timeframe changes request history immediately without waiting for config',()=>{
  const a=historyApp();a.ctx.setStrategyTf('M5');
  assert.equal(a.requests.length,1);assert.equal(a.requests[0][2],'M5');assert.equal(a.requests[0][0],0);
});
test('cached view restores its own score and refreshes the first page',()=>{
  const a=historyApp();
  a.run("cloudPagedHistory=[{id:'m1'}];cloudHistoryPageOffset=500;cloudHistoryPageLoadedOnce=true;cloudHistoryStats={wins:123};");
  a.ctx.setStrategyTf('M5');
  a.run("cloudPagedHistory=[{id:'m5'}];cloudHistoryPageLoadedOnce=true;cloudHistoryPageLoading=false;cloudHistoryStats={wins:456};");
  a.ctx.setStrategyTf('M1');
  assert.equal(a.run('cloudPagedHistory[0].id'),'m1');assert.equal(a.run('currentCloudStats().wins'),123);
  assert.equal(a.requests.at(-1)[0],0);
});
test('recovery, date and engine market caches cannot overwrite each other',()=>{
  const a=historyApp();a.run("cloudPagedHistory=[{id:'none'}];cloudHistoryPageLoadedOnce=true;cloudHistoryStats={wins:3};");
  a.ctx.setRecoveryMode('G1');assert.equal(a.run('cloudPagedHistory.length'),0);
  a.run("cloudPagedHistory=[{id:'g1'}];cloudHistoryPageLoadedOnce=true;cloudHistoryStats={wins:9};");
  a.ctx.setRecoveryMode('NONE');assert.equal(a.run('currentCloudStats().wins'),3);
  a.ctx.selectHistoryDate('2026-09-23');assert.equal(a.run('cloudPagedHistory.length'),0);
  a.ctx.selectHistoryDate('2026-09-24');assert.equal(a.run('cloudPagedHistory[0].id'),'none');
  a.run("saveHistoryViewCache();localStorage.setItem('nexusMarketMode','OTC');switchHistoryViewInstant();");
  assert.equal(a.run('cloudPagedHistory.length'),0);assert.equal(a.run('currentCloudStats()'),null);
});
test('Quotex history and score never appear in the current OTC view',()=>{
  const a=historyApp();a.run("localStorage.setItem('nexusMarketMode','OTC');cloudStatsScope={timeframe:'M1',market:'OTC',source:'CURRENT',date:cloudTodayKey};cloudStatsMatrix={M1:{NONE:{ALL:{wins:3}}}};");
  const current={timeframe:'M1',profileKey:'M1:OTC',engineSource:'CURRENT',market:'OTC'};
  const quotex={timeframe:'M1',profileKey:'QUOTEX:M1:OTC',engineSource:'QUOTEX',market:'OTC'};
  a.ctx.row=current;a.ctx.quotexRow=quotex;
  assert.equal(a.run('historyMatchesEngineProfile(row)'),true);
  assert.equal(a.run('historyMatchesEngineProfile(quotexRow)'),false);
  assert.equal(a.run('currentCloudStats().wins'),3);
  a.run("saveHistoryViewCache();localStorage.setItem('nexusEngineSource','QUOTEX');switchHistoryViewInstant(false)");
  assert.equal(a.run('historyMatchesEngineProfile(row)'),false);
  assert.equal(a.run('historyMatchesEngineProfile(quotexRow)'),true);
  assert.equal(a.run('currentCloudStats()'),null);
  assert.equal(a.run('cloudPagedHistory.length'),0);
});

test('Quotex login challenge is shown without claiming the IQ feed is connected',()=>{
  const source=read('app.js');
  const start=source.indexOf('function paintQuotexAuthState(');
  const end=source.indexOf('function paintCloudDisconnected(',start);
  assert(start>=0&&end>start);
  const elements=new Map();
  const ctx={engineSource:()=> 'QUOTEX',$:id=>{
    if(!elements.has(id))elements.set(id,{});
    return elements.get(id);
  }};
  vm.createContext(ctx);vm.runInContext(source.slice(start,end),ctx);
  ctx.paintQuotexAuthState({connected:false,quotex:{state:'LOGIN_CHALLENGE'}});
  assert.equal(elements.get('iqStatus').textContent,'QUOTEX EXIGE VERIFICAÇÃO NO SITE');
  assert.equal(elements.get('feedHealth').textContent,'QUOTEX OFFLINE');
  ctx.paintQuotexAuthState({connected:false,quotex:{state:'WAITING_DATA'}});
  assert.equal(elements.get('iqStatus').textContent,'AGUARDANDO COTAÇÕES DA QUOTEX');
  ctx.paintQuotexAuthState({connected:false,quotex:{state:'FEED_STALE'}});
  assert.equal(elements.get('iqStatus').textContent,'COTAÇÕES DA QUOTEX INTERROMPIDAS');
  ctx.engineSource=()=> 'CURRENT';
  ctx.paintQuotexAuthState({connected:false,quotex:{state:'AUTH_FAILED'}});
  assert.equal(elements.get('iqStatus').textContent,'COTAÇÕES DA QUOTEX INTERROMPIDAS');
});
test('old snapshots cannot supply a zero score for another timeframe',()=>{
  const a=historyApp();a.run("cloudStatsScope={timeframe:'M1',market:'REGULAR',source:'CURRENT',date:cloudTodayKey};cloudStatsMatrix={M1:{NONE:{ALL:{wins:4}}},M5:{NONE:{ALL:{wins:0}}}};");
  assert.equal(a.run('currentCloudStats().wins'),4);a.ctx.setStrategyTf('M5');assert.equal(a.run('currentCloudStats()'),null);
});
test('stale pages and failed refreshes preserve the selected score and paging',()=>{
  const a=historyApp();a.run("cloudHistoryStats={wins:7};cloudHistoryPageOffset=250;cloudHistoryPageLoadedOnce=true;cloudHistoryPageLoading=true;");
  a.ctx.NexusCloud.onHistoryPage({viewKey:'2026-09-24|M5|NONE|ALL|REGULAR|CURRENT',rows:[],stats:{wins:0}});
  assert.equal(a.run('cloudHistoryPageLoading'),true);assert.equal(a.run('currentCloudStats().wins'),7);
  a.ctx.NexusCloud.onHistoryPage({viewKey:a.run('historyViewKey()'),error:'network',rows:[]});
  assert.equal(a.run('cloudHistoryPageLoading'),false);assert.equal(a.run('cloudHistoryPageOffset'),250);
  assert.equal(a.run('currentCloudStats().wins'),7);
});
