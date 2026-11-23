// NEXUS auth bootstrap: run before app.js so Firebase restores the saved session
// before the access UI decides between NEXUS, plans or login.
(function(){
  try{
    const cfg=window.NEXUS_FIREBASE_CONFIG;
    if(!window.firebase||!cfg?.apiKey)return;
    if(!firebase.apps.length)firebase.initializeApp(cfg);
    const auth=firebase.auth();
    try{window.NEXUS_AUTH_PERSISTENCE_READY=auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(()=>{});}catch(e){}
    auth.onAuthStateChanged(user=>{
      const remember=()=>{const r=document.getElementById('accessRemember');if(r)r.checked=true};
      remember();
      if(!user)return;
      let n=0;
      const timer=setInterval(()=>{
        remember();
        const overlay=document.getElementById('subscriptionOverlay');
        // If the access layer has already authenticated/unlocked the account,
        // never leave the stale plans overlay covering the app after a restart.
        if(overlay&&!document.body.classList.contains('access-locked')){
          overlay.classList.remove('open');
          overlay.setAttribute('aria-hidden','true');
          document.body.classList.remove('subscription-open');
        }
        if(++n>=60)clearInterval(timer);
      },100);
    });
  }catch(e){}
})();

// History-only reconciliation. No operation, signal or notification mutations.
function mergeBackfillHistory(local, incoming, protectedIds, freshness) {
  // O backfill também precisa respeitar o filtro visual do histórico principal;
  // caso contrário ele reinsere no cache local as linhas antigas já ocultadas.
  const excluded = row => typeof window.isM5MarketHistoryRowInRemovalWindow === 'function' && window.isM5MarketHistoryRowInRemovalWindow(row);
  const map = new Map(local.filter(x=>x && x.id && !excluded(x)).map(x=>[String(x.id), x]));
  for (const row of incoming) {
    if (!row || !row.id || excluded(row) || protectedIds.has(String(row.id))) continue;
    if (!['WIN','WIN_DIRECT','WIN_G1','WIN_G2','LOSS','DRAW'].includes(String(row.result).toUpperCase())) continue;
    const id = String(row.id), old = map.get(id);
    if (!old || freshness(row) >= freshness(old)) map.set(id, row);
  }
  return [...map.values()].sort((a,b)=>Number(b.entryAt||b.createdAt||0)-Number(a.entryAt||a.createdAt||0));
}

let historyBackfillRunning=false, historyBackfillNeeded=true, historyBackfillRetryAt=0;
let historyBackfillSequence=0, historyNotificationCutoff=0;
let historyBackfillGeneration=0;
function fetchBackfillPage(offset,date){
  return new Promise((resolve,reject)=>{
    const name='NexusBackfillPage'+(++historyBackfillSequence);
    const timer=setTimeout(()=>{delete window[name];reject(new Error('timeout'));},25000);
    window[name]=raw=>{
      clearTimeout(timer);delete window[name];
      try{const p=typeof raw==='string'?JSON.parse(raw):raw;
        if(p?.error||!Array.isArray(p?.rows))throw new Error('history response');
        resolve(p);
      }catch(e){reject(e)}
    };
    try{NexusAndroid.requestHistoryBackfill(offset,date,name)}
    catch(e){clearTimeout(timer);delete window[name];reject(e)}
  });
}
async function runHistoryBackfill(){
  if(historyBackfillRunning||!historyBackfillNeeded||Date.now()<historyBackfillRetryAt)return;
  if(cloudHistoryPageLoading||!cloudHistoryPageLoadedOnce)return;
  if(!window.NexusAndroid||typeof NexusAndroid.requestHistoryBackfill!=='function')return;
  historyBackfillRunning=true;historyBackfillNeeded=false;
  const generation=historyBackfillGeneration;
  const started=serverNow();
  try{
    const saved=Number(localStorage.getItem('nexusHistoryBackfillAt')||0);
    const since=saved?saoPauloDateKey(saved):'';
    let dates=[''], discovered=false;
    while(dates.length){
      let date=dates.shift(),offset=0;
      do{
        const p=await fetchBackfillPage(offset,date);
        if(generation!==historyBackfillGeneration)return;
        if(!discovered){
          discovered=true;date=String(p.date||cloudTodayKey);
          dates=[...new Set((p.availableDays||[]).map(String))].filter(d=>d!==date&&(!since||d>=since)).sort().reverse();
        }
        const protectedIds=new Set([nexusOperation?.id,activeSignal?.id,activeSignal?.parentId,
          ...Object.values(lastCloudRawSnapshot?.operations||{}).filter(o=>o&&o.status!=='FINALIZED').map(o=>o.id)
        ].filter(Boolean).map(String));
        const merged=mergeBackfillHistory(getRealHistory(),p.rows.map(cloudHistoryRow),protectedIds,historyRowFreshness);
        const pinned=merged.filter(x=>protectedIds.has(String(x.id)));
        saveRealHistory([...pinned,...merged.filter(x=>!protectedIds.has(String(x.id))).slice(0,Math.max(0,1000-pinned.length))]);
        renderHistory();
        if(!p.hasMore)break;
        if(!p.rows.length)throw new Error('empty history page');
        offset=Number(p.nextOffset)||offset+p.rows.length;
      }while(true);
    }
    localStorage.setItem('nexusHistoryBackfillAt',String(started));
  }catch(e){historyBackfillNeeded=true;historyBackfillRetryAt=Date.now()+15000;}
  finally{historyBackfillRunning=false;}
}

// Painel administrativo carregado separadamente do motor e do histórico.
(function(){
  if(document.querySelector('script[data-nexus-admin-accounts]'))return;
  const s=document.createElement('script');
  s.src='admin-accounts.js?v=5';
  s.defer=true;
  s.dataset.nexusAdminAccounts='1';
  document.head.appendChild(s);
})();
