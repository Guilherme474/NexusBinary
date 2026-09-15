// Browser bridge for the original NEXUS APK interface.
(function(){
  if(window.NexusAndroid)return;
  const CLOUD='https://nexusbinary-production.up.railway.app';
  let running=false,timer=null,authToken='',polling=false;
  const token=async()=>{if(authToken)return authToken;const u=window.firebase?.auth?.().currentUser;if(!u)throw new Error('login_required');return u.getIdToken();};
  async function get(path){const t=await token();const r=await fetch(CLOUD+path,{headers:{Authorization:'Bearer '+t,Accept:'application/json'},cache:'no-store'});if(!r.ok)throw new Error('HTTP '+r.status);return r.json();}
  async function poll(){if(!running||polling)return;polling=true;try{const p=await get('/web-api/snapshot?t='+Date.now());window.NexusCloud?.onStatus?.({online:true,iq:!!p.connected,snapshotReady:true,http:200,message:'NEXUS Cloud sincronizado'});window.NexusCloud?.onSnapshot?.(p)}catch(e){window.NexusCloud?.onStatus?.({online:false,snapshotReady:false,message:'Reconectando ao NEXUS Cloud'})}finally{polling=false}}
  function start(){if(running)return;running=true;poll();timer=setInterval(poll,500)}
  function pause(){running=false;if(timer){clearInterval(timer);timer=null}}
  async function history(offset,date,callback){try{let u='/web-api/history?limit=500&offset='+Math.max(0,Number(offset)||0);if(date)u+='&date='+encodeURIComponent(date);const p=await get(u);if(callback&&typeof window[callback]==='function')window[callback](p);else window.NexusCloud?.onHistoryPage?.(p)}catch(e){if(callback&&typeof window[callback]==='function')window[callback]({error:'network',rows:[]})}}
  window.NexusAndroid={
    setCloudAuthToken(v){authToken=String(v||'').trim();if(!authToken)pause()},
    setCloudConfig(){},setCloudStrategy(){},setCloudStrategyMode(){},setPushEnabled(){},
    startCloud:start,pauseCloud:pause,requestCloudSync:poll,
    notifySignal(title,body){try{if(Notification.permission==='granted')new Notification(title,{body})}catch(e){}},
    connectIqOption(){},forgetIqOptionSession(){},
    requestCloudHistoryPage(offset,date){history(offset,date)},
    requestHistoryBackfill(offset,date,callback){history(offset,date,callback)},
    clearCloudHistoryDate(){},activateTrialSecure(){},checkTrialSecure(){},bindAccountSecure(){}
  };
  if(window.firebase?.auth){firebase.auth().onAuthStateChanged(async u=>{if(u){authToken=await u.getIdToken();start()}else{authToken='';pause()}})}
  if('serviceWorker'in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
})();
