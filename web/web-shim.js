// Browser bridge for the original NEXUS APK interface.
(function(){
  if(window.NexusAndroid)return;
  const CLOUD='https://nexusbinary-production.up.railway.app';
  let running=false,timer=null,authToken='',polling=false,marketMode=String(localStorage.getItem('nexusMarketMode')||'BOTH').toUpperCase(),timeframe=String(localStorage.getItem('nexusStrategyTf')||'M1').toUpperCase(),recovery=String(localStorage.getItem('nexusRecoveryMode')||'NONE').toUpperCase();
  const token=async()=>{if(authToken)return authToken;const u=window.firebase?.auth?.().currentUser;if(!u)throw new Error('login_required');return u.getIdToken();};
  async function request(path,method='GET',body=null){const t=await token();const opt={method,headers:{Authorization:'Bearer '+t,Accept:'application/json'},cache:'no-store'};if(body!==null){opt.headers['Content-Type']='application/json';opt.body=JSON.stringify(body)}const r=await fetch(CLOUD+path,opt);if(!r.ok)throw new Error('HTTP '+r.status);return r.json();}
  async function poll(){if(!running||polling)return;polling=true;try{const p=await request('/web-api/snapshot?t='+Date.now());window.NexusCloud?.onStatus?.({online:true,iq:!!p.connected,snapshotReady:true,http:200,message:'NEXUS Cloud sincronizado'});window.NexusCloud?.onSnapshot?.(p)}catch(e){window.NexusCloud?.onStatus?.({online:false,snapshotReady:false,message:'Reconectando ao NEXUS Cloud'})}finally{polling=false}}
  function start(){if(running)return;running=true;poll();timer=setInterval(poll,500)}
  function pause(){running=false;if(timer){clearInterval(timer);timer=null}}
  async function syncConfig(){try{await request('/web-api/config','POST',{marketMode,timeframe,recovery});await poll()}catch(e){}}
  async function history(offset,limit,tf,rec,market,date,callback){try{const o=Math.max(0,Number(offset)||0),l=Math.min(500,Math.max(1,Number(limit)||250));const t=String(tf||timeframe||'M1').toUpperCase(),r=String(rec||recovery||'NONE').toUpperCase(),m=String(market||'ALL').toUpperCase();let u='/web-api/history?limit='+l+'&offset='+o+'&timeframe='+encodeURIComponent(t)+'&recovery='+encodeURIComponent(r)+'&market='+encodeURIComponent(m);if(date)u+='&date='+encodeURIComponent(date);const p=await request(u);if(callback&&typeof window[callback]==='function')window[callback](p);else window.NexusCloud?.onHistoryPage?.(p)}catch(e){if(callback&&typeof window[callback]==='function')window[callback]({error:'network',rows:[]});else window.NexusCloud?.onHistoryPage?.({error:'network',rows:[],offset:Number(offset)||0,total:0,hasMore:false})}}
  function refreshExplicitMode(){const saved=String(localStorage.getItem('nexusMarketMode')||'').toUpperCase();if(['REGULAR','OTC','BOTH'].includes(saved))marketMode=saved;}
  window.NexusAndroid={
    setCloudAuthToken(v){authToken=String(v||'').trim();if(!authToken)pause()},
    setCloudConfig(otc,mg1){refreshExplicitMode();recovery=mg1?'G1':'NONE';syncConfig()},
    setCloudStrategy(otc,tf,rec){refreshExplicitMode();timeframe=String(tf||timeframe).toUpperCase();recovery=String(rec||recovery).toUpperCase();syncConfig()},
    setCloudStrategyMode(mode,tf,rec){const explicit=String(mode||'BOTH').toUpperCase();marketMode=['REGULAR','OTC','BOTH'].includes(explicit)?explicit:'BOTH';localStorage.setItem('nexusMarketMode',marketMode);timeframe=String(tf||timeframe).toUpperCase();recovery=String(rec||recovery).toUpperCase();syncConfig()},
    setPushEnabled(){},startCloud:start,pauseCloud:pause,requestCloudSync:poll,
    notifySignal(title,body){try{if(Notification.permission==='granted')new Notification(title,{body})}catch(e){}},
    connectIqOption(){},forgetIqOptionSession(){},
    requestCloudHistoryPage(offset,limit,tf,rec,market,date){history(offset,limit,tf,rec,market,date)},
    requestHistoryBackfill(offset,date,callback){history(offset,500,timeframe,recovery,'ALL',date,callback)},
    clearCloudHistoryDate(){},activateTrialSecure(){},checkTrialSecure(){},bindAccountSecure(){}
  };
  if(window.firebase?.auth){firebase.auth().onAuthStateChanged(async u=>{if(u){authToken=await u.getIdToken();refreshExplicitMode();await syncConfig();start()}else{authToken='';pause()}})}

  // Web UX: when changing the history date, keep the previous cards/list painted
  // during the short Cloud request instead of flashing a false 0 x 0 state.
  // The real selected date still changes immediately; the new payload replaces
  // the preserved view as soon as NexusCloud.onHistoryPage renders it.
  setTimeout(()=>{
    try{
      if(typeof window.selectHistoryDate!=='function'||typeof window.requestMoreHistory!=='function')return;
      const original=window.selectHistoryDate;
      window.selectHistoryDate=function(date,load=true){
        const ids=['histRate','histWinDirect','histWinG1','histWinG2','histLoss','histRateVisible','histWin','histLossVisible','histScore','todaySignals','todayWins','accuracy','avgScore','historyList','historyLoadMeta'];
        const saved=new Map();
        for(const id of ids){const el=document.getElementById(id);if(el)saved.set(id,{html:el.innerHTML,hidden:el.hidden});}
        original(date,false);
        for(const [id,state] of saved){const el=document.getElementById(id);if(el){el.innerHTML=state.html;el.hidden=state.hidden;}}
        if(load)window.requestMoreHistory();
      };
    }catch(e){}
  },0);

  if('serviceWorker'in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
})();
