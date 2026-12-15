// Browser bridge for the original NEXUS APK interface.
(function(){
  if(window.NexusAndroid)return;
  // This script loads before app.js, so Firebase must exist before auth().
  if(window.firebase?.apps&&!firebase.apps.length&&window.NEXUS_FIREBASE_CONFIG){
    firebase.initializeApp(window.NEXUS_FIREBASE_CONFIG);
  }
  const CLOUD=location.origin;
  const WEB_VERSION='6.9.17';
  let running=false,timer=null,authToken='',polling=false,pollAgain=false,authRejected=false,failures=0,lastGoodSnapshot=null,marketMode=String(localStorage.getItem('nexusMarketMode')||'REGULAR').toUpperCase(),timeframe=String(localStorage.getItem('nexusStrategyTf')||'M1').toUpperCase(),recovery=(()=>{const r=String(localStorage.getItem('nexusRecoveryMode')||'NONE').toUpperCase();return r==='G2'?'G1':(['NONE','G1'].includes(r)?r:'NONE')})();
  let historySequence=0,historyController=null,configPromise=null,pendingConfig=null;
  let lastRescanAt=0,rescanBusy=false;
  let notifications=localStorage.getItem('nexusNotif')!=='0',messaging=null,webPushToken='';
  const token=async(forceRefresh=false)=>{const u=window.firebase?.auth?.().currentUser;if(!u)throw new Error('login_required');return u.getIdToken(Boolean(forceRefresh));};
  function stopOnAuthFailure(err){
    if(Number(err?.status)!==401)return false;
    authRejected=true;pause();
    window.NexusCloud?.onStatus?.({online:false,snapshotReady:!!lastGoodSnapshot,message:'Sessão expirada. Entre novamente.'});
    return true;
  }
  async function request(path,method='GET',body=null,signal=null,timeoutMs=12000){
    const controller=new AbortController();
    const abort=()=>controller.abort();
    if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
    let rejectDeadline;
    const deadline=new Promise((_,reject)=>{rejectDeadline=reject});
    const timeout=setTimeout(()=>{abort();rejectDeadline(new Error('request_timeout'))},Math.max(1000,Number(timeoutMs)||12000));
    try{
    let t=await Promise.race([token(),deadline]);
    const opt={method,signal:controller.signal,headers:{Authorization:'Bearer '+t,Accept:'application/json','X-Request-Id':crypto.randomUUID?.()||String(Date.now())},cache:'no-store'};
    if(body!==null){opt.headers['Content-Type']='application/json';opt.body=JSON.stringify(body)}
    let r=await Promise.race([fetch(CLOUD+path,opt),deadline]);
    // Um token vencido pode ser renovado sem derrubar a sessão. Tenta uma
    // única renovação forçada antes de classificar a sessão como inválida.
    if(r.status===401){
      try{
        const fresh=await Promise.race([token(true),deadline]);
        if(fresh&&fresh!==t){t=fresh;opt.headers.Authorization='Bearer '+fresh;r=await Promise.race([fetch(CLOUD+path,opt),deadline]);}
      }catch(_){}
    }
    let payload=null;try{payload=await Promise.race([r.json(),deadline])}catch(e){}
    if(!r.ok){const err=new Error(String(payload?.error||('HTTP '+r.status)));err.status=r.status;err.payload=payload||{ok:false,error:'http_'+r.status};throw err}
    return payload;
    }finally{clearTimeout(timeout);signal?.removeEventListener('abort',abort);}
  }
  async function maybeRescan(snapshot){
    const t=Date.now();
    if(rescanBusy||t-lastRescanAt<750)return;
    const tf=String(timeframe||'M1').toUpperCase();
    const op=(snapshot?.operations&&Object.prototype.hasOwnProperty.call(snapshot.operations,tf))?snapshot.operations[tf]:snapshot?.operation;
    const radar=(snapshot?.radars&&Object.prototype.hasOwnProperty.call(snapshot.radars,tf))?snapshot.radars[tf]:snapshot?.radar;
    const reason=String(radar?.signalRejectedReason||'').toLowerCase();
    const opportunities=Array.isArray(radar?.opportunities)?radar.opportunities:[];
    if(op)return;
    if(opportunities.length>0 && !['active_operation','slot_already_sent','no_analysis_candidate','no_executable_candidate_in_selected_market'].includes(reason))return;
    lastRescanAt=t;rescanBusy=true;
    try{await request('/web-api/rescan','POST',{});}catch(e){}finally{rescanBusy=false;}
  }
  function releaseStaleLiveOperation(snapshot){
    if(!snapshot||snapshot.nexus!=='online')return snapshot;
    const now=Number(snapshot.time)||Date.now();
    const limits={M1:15*60*1000,M5:30*60*1000};
    const isStale=(op,tf)=>{
      if(!op)return false;
      const status=String(op.status||'').toUpperCase();
      const stage=status==='MG2'?op.g2:status==='MG1'?op.g1:status==='WAIT_G2'?(op.g1||op.direct):status==='WAIT_G1'?op.direct:op.direct;
      const entryAt=Number(stage?.entryAt||op.entryAt||0);
      const fallbackTf=String(tf||stage?.timeframe||op.timeframe||'M1').toUpperCase();
      const expiryAt=Number(stage?.expiryAt||op.expiryAt||(entryAt?entryAt+(fallbackTf==='M5'?300000:60000):0));
      if(!Number.isFinite(expiryAt)||expiryAt<=0)return false;
      return now-expiryAt>(limits[fallbackTf]||limits.M1);
    };
    let changed=false;
    const out={...snapshot};
    if(snapshot.operations&&typeof snapshot.operations==='object'){
      out.operations={...snapshot.operations};
      for(const tf of ['M1','M5']){
        if(isStale(out.operations[tf],tf)){out.operations[tf]=null;changed=true;}
      }
    }
    if(snapshot.operation){
      const tf=String(snapshot.operation.timeframe||snapshot.config?.timeframe||timeframe||'M1').toUpperCase();
      if(isStale(snapshot.operation,tf)){out.operation=null;changed=true;}
    }
    if(changed){
      try{localStorage.removeItem('nexusActiveOperationV60');localStorage.removeItem('nexusActiveSignalId');}catch(e){}
    }
    return out;
  }
  async function poll(){
    if(!running||authRejected)return;if(polling){pollAgain=true;return;}polling=true;
    try{
      const requestStartedAt=Date.now();
      const requestedMode=marketMode,requestedTf=timeframe,requestedUser=window.firebase?.auth?.().currentUser?.uid;
      const source=String(localStorage.getItem('nexusSignalSource')||'IQ_OPTION').toUpperCase();
      const endpoint=source==='QUOTEX'?'/web-api/quotex-snapshot':'/web-api/live-snapshot';
      const query=source==='QUOTEX'
        ?('?timeframe='+encodeURIComponent(requestedTf)+'&marketMode='+encodeURIComponent(requestedMode))
        :('?t='+requestStartedAt+'&timeframe='+encodeURIComponent(requestedTf)+'&marketMode='+encodeURIComponent(requestedMode)+'&recovery='+encodeURIComponent(recovery));
      // O Cloud pode precisar consultar o Firebase/Firestore em uma retomada fria.
      // O servidor agora limita essas chamadas externas a 8s; aguarda até 12s
      // para não abortar o snapshot antes de o Cloud devolver a resposta.
      const raw=await request(endpoint+query,'GET',null,null,12000);
      if(!running||requestedUser!==window.firebase?.auth?.().currentUser?.uid||requestedMode!==marketMode||requestedTf!==timeframe)return;
      if(raw?.config?.marketMode!==marketMode){window.NexusCloud?.onSnapshotMismatch?.({requestedMode:marketMode,snapshotMode:String(raw?.config?.marketMode||'').toUpperCase()});return;}
      if(raw&&typeof raw==='object')raw.__requestStartedAt=requestStartedAt;
      // Abrir/navegar no site deve ser somente leitura. O Cloud já mantém os
      // engines M1/M5 vivos em background; um navegador não pode disparar scan
      // nem alterar a sequência operacional apenas por estar aberto.
      const p=releaseStaleLiveOperation(raw);failures=0;lastGoodSnapshot=p;try{const saved={uid:requestedUser,savedAt:Date.now(),snapshot:p};localStorage.setItem('nexusLastCloudSnapshotV1',JSON.stringify(saved));localStorage.setItem('nexusLastCloudSnapshotV1:'+requestedMode,JSON.stringify(saved))}catch(e){};
      window.NexusCloud?.onStatus?.({online:true,iq:source==='IQ_OPTION'&&!!p.connected,snapshotReady:true,http:200,message:source==='QUOTEX'?'Feed Quotex sincronizado':'NEXUS Cloud sincronizado'});
      window.NexusCloud?.onSnapshot?.(p);
    }catch(e){
      if(stopOnAuthFailure(e))return;
      if(e?.payload?.error==='access_required'){
        failures=0;pause();
        const a=e.payload.access||{};
        callbackJson('NexusSecureTrialStatus',{ok:true,active:false,accessAllowed:false,accessType:a.type||'NONE',consumed:Boolean(a.consumed),startedAt:Number(a.startedAt||0),endsAt:Number(a.endsAt||0)});
        return;
      }
      failures++;if(failures>=6)window.NexusCloud?.onStatus?.({online:false,snapshotReady:!!lastGoodSnapshot,message:'Cloud temporariamente indisponível'});
    }finally{polling=false;if(pollAgain&&running&&!authRejected){pollAgain=false;queueMicrotask(()=>void poll());}}
  }
  function start(){if(authRejected)return;if(running){void poll();return;}running=true;failures=0;try{const cached=JSON.parse(localStorage.getItem('nexusLastCloudSnapshotV1:'+marketMode)||localStorage.getItem('nexusLastCloudSnapshotV1')||'null');if(cached?.uid===window.firebase?.auth?.().currentUser?.uid&&cached?.snapshot?.config?.marketMode===marketMode&&String(cached?.snapshot?.source||'IQ_OPTION').toUpperCase()===String(localStorage.getItem('nexusSignalSource')||'IQ_OPTION').toUpperCase()&&Date.now()-Number(cached.savedAt||0)<7000){lastGoodSnapshot=cached.snapshot;window.NexusCloud?.onSnapshot?.(cached.snapshot);window.NexusCloud?.onStatus?.({online:true,iq:!!cached.snapshot.connected,snapshotReady:false,http:200,message:'NEXUS Cloud sincronizando'})}}catch(e){}poll();timer=setInterval(poll,2000)}
  // Timers are throttled/suspended by Android while the PWA is in background.
  // Force an immediate fresh snapshot when the user returns instead of waiting
  // for the old 500 ms interval to wake up on the browser's schedule.
  function refreshOnResume(){if(!running)return;void poll();}
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refreshOnResume();});
  window.addEventListener('pageshow',refreshOnResume);
  window.addEventListener('focus',refreshOnResume);
  function pause(){running=false;if(timer){clearInterval(timer);timer=null}}
  function syncConfig(){
    pendingConfig={marketMode,timeframe,recovery,notifications};
    if(configPromise)return configPromise;
    configPromise=(async()=>{
      while(pendingConfig){
        const config=pendingConfig;pendingConfig=null;
        try{await request('/web-api/config','POST',config);}catch(e){
          if(stopOnAuthFailure(e)){pendingConfig=null;break;}
          pendingConfig=pendingConfig||config;setTimeout(()=>{if(pendingConfig&&!authRejected)void syncConfig()},5000);break;
        }
      }
    })().finally(()=>{configPromise=null;});
    return configPromise;
  }

  async function ensureWebPush(requestPermission=false){
    try{
      if(!('serviceWorker'in navigator)||!window.firebase?.messaging)return false;
      messaging=messaging||firebase.messaging();
      // O evento visual do Radar deve funcionar mesmo sem permissão de push.
      if(!messaging.__nexusForegroundBound){
        messaging.__nexusForegroundBound=true;
        messaging.onMessage(payload=>{
          try{
            const n=payload?.notification||{},d=payload?.data||{};
            const title=String(n.title||d.title||'NEXUS');
            const body=String(n.body||d.body||'');
            if(String(d.kind||'').toUpperCase()==='RADAR_RESULT' && String(d.source||'')==='NEXUS_BINARY_RADAR'){
              window.dispatchEvent(new CustomEvent('nexus:radar-result',{detail:{title,body,data:d}}));
              // Push é o caminho imediato; a consulta de snapshot confirma e
              // atualiza os dados mesmo se o evento visual chegar antes do estado.
              void poll();
              return;
            }
            if(String(d.kind||'').toUpperCase()==='G1' && d.profileKey && d.entryAt){
              window.dispatchEvent(new CustomEvent('nexus:radar-g1',{detail:{title,body,data:d}}));
              // A transição LOSS -> G1 também exige snapshot imediato. Se já
              // houver uma consulta em andamento, pollAgain garante outra logo
              // após ela terminar, sem perder o evento.
              void poll();
              return;
            }
            // Broker execution results are not Binary Radar results and must
            // never trigger the Radar's floating in-app result notification.
            if(String(d.kind||'').toUpperCase()==='RESULT' || ['WIN','LOSS'].includes(String(d.result||'').toUpperCase()))return;
            if(Notification.permission==='granted')new Notification(title,{body});
          }catch(e){}
        });
      }
      if(!notifications||Notification.permission==='denied')return false;
      if(Notification.permission==='default'){
        if(!requestPermission)return false;
        const p=await Notification.requestPermission();
        if(p!=='granted')return false;
      }
      const cfg=await request('/web-api/push-config');
      if(!cfg?.enabled)return false;
      const reg=await navigator.serviceWorker.ready;
      messaging=messaging||firebase.messaging();
      const options={serviceWorkerRegistration:reg};
      if(cfg.vapidKey)options.vapidKey=String(cfg.vapidKey);
      const tokenValue=await messaging.getToken(options);
      if(!tokenValue)return false;
      webPushToken=String(tokenValue);
      await request('/web-api/push/register','POST',{token:webPushToken});
      return true;
    }catch(e){return false}
  }
  async function disableWebPush(){
    try{
      if(webPushToken)await request('/web-api/push/unregister','POST',{token:webPushToken});
      if(messaging&&webPushToken)try{await messaging.deleteToken(webPushToken)}catch(e){}
    }catch(e){}
    webPushToken='';
  }
  async function history(offset,limit,tf,rec,market,date,callback,engineModeOverride){
    const o=Math.max(0,Number(offset)||0),l=Math.min(500,Math.max(1,Number(limit)||250));
    const t=String(tf||timeframe||'M1').toUpperCase(),r=String(rec||recovery||'NONE').toUpperCase(),m=String(market||'ALL').toUpperCase();
    const engineMode=String(engineModeOverride||localStorage.getItem('nexusMarketMode')||marketMode||'REGULAR').toUpperCase();
    const priceActionMarket=String(localStorage.getItem('nexusPriceActionMarket')||'REGULAR').toUpperCase();
    // Deve espelhar historyViewKey() em app.js, inclusive a fonte ativa; sem IQ_OPTION a resposta era descartada e o loading ficava preso.
    const viewKey=['IQ_OPTION',String(date||''),t,r,m,engineMode,priceActionMarket].join('|');
    const sequence=callback?0:++historySequence;
    const userId=window.firebase?.auth?.().currentUser?.uid;
    let controller=null;
    if(!callback){historyController?.abort();historyController=controller=new AbortController();}
    try{
      let u='/web-api/history?limit='+l+'&offset='+o+'&timeframe='+encodeURIComponent(t)+'&recovery='+encodeURIComponent(r)+'&market='+encodeURIComponent(m)+'&engineMode='+encodeURIComponent(engineMode);
      if(date)u+='&date='+encodeURIComponent(date);
      const p=await request(u,'GET',null,controller?.signal);
      // A resposta pertence ao filtro que iniciou a requisição. Se o usuário já mudou
      // M1/M5 ou Sem Gale/G1/G2, não deixamos a resposta antiga repintar a tela atual.
      const currentTf=String(localStorage.getItem('nexusStrategyTf')||timeframe||'M1').toUpperCase();
      const currentRec=String(localStorage.getItem('nexusRecoveryMode')||recovery||'NONE').toUpperCase();
      const currentMode=String(localStorage.getItem('nexusMarketMode')||marketMode||'REGULAR').toUpperCase();
      if(userId!==window.firebase?.auth?.().currentUser?.uid)throw new Error('account_changed');
      if(!callback&&(sequence!==historySequence||t!==currentTf||r!==currentRec||engineMode!==currentMode))return;
      if(Array.isArray(p?.rows)){const byId=new Map();for(const row of p.rows){const id=String(row?.id||'');if(id&&!byId.has(id))byId.set(id,row)}p.rows=[...byId.values()]}
      if(callback){if(typeof window[callback]==='function')window[callback](p);}
      else window.NexusCloud?.onHistoryPage?.({...p,viewKey});
    }catch(e){
      if(callback){if(typeof window[callback]==='function')window[callback]({error:'network',rows:[]});}
      else if(sequence===historySequence&&userId===window.firebase?.auth?.().currentUser?.uid)window.NexusCloud?.onHistoryPage?.({error:'network',rows:[],viewKey});
    }
  }
  function restoreCachedMarketSnapshot(){
    try{
      const cached=JSON.parse(localStorage.getItem('nexusLastCloudSnapshotV1:'+marketMode)||'null');
      const uid=window.firebase?.auth?.().currentUser?.uid;
      const source=String(localStorage.getItem('nexusSignalSource')||'IQ_OPTION').toUpperCase();
      if(cached?.uid!==uid||cached?.snapshot?.config?.marketMode!==marketMode||String(cached?.snapshot?.source||'IQ_OPTION').toUpperCase()!==source||Date.now()-Number(cached.savedAt||0)>=7000)return false;
      lastGoodSnapshot=cached.snapshot;
      window.NexusCloud?.onSnapshot?.(cached.snapshot);
      window.NexusCloud?.onStatus?.({online:true,iq:source==='IQ_OPTION'&&!!cached.snapshot.connected,snapshotReady:false,http:200,message:'NEXUS Cloud sincronizando'});
      return true;
    }catch(e){return false}
  }
  function refreshExplicitMode(){const saved=String(localStorage.getItem('nexusMarketMode')||'').toUpperCase();if(saved==='BOTH'){marketMode='REGULAR';localStorage.setItem('nexusMarketMode','REGULAR');return;}if(['REGULAR','OTC','PRICE_ACTION'].includes(saved))marketMode=saved;}
  const DEVICE_ID_KEY='nexusWebDeviceIdV1';
  const SECURITY_DB='nexus-security-v1';
  const SECURITY_STORE='deviceKeys';
  function bytesToB64(buf){let s='';for(const b of new Uint8Array(buf))s+=String.fromCharCode(b);return btoa(s)}
  function openSecurityDb(){
    return new Promise((resolve,reject)=>{
      const req=indexedDB.open(SECURITY_DB,1);
      req.onupgradeneeded=()=>{const db=req.result;if(!db.objectStoreNames.contains(SECURITY_STORE))db.createObjectStore(SECURITY_STORE)};
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error||new Error('indexeddb_failed'));
    });
  }
  async function securityDbGet(key){
    const db=await openSecurityDb();
    return new Promise((resolve,reject)=>{const tx=db.transaction(SECURITY_STORE,'readonly'),q=tx.objectStore(SECURITY_STORE).get(key);q.onsuccess=()=>resolve(q.result||null);q.onerror=()=>reject(q.error);tx.oncomplete=()=>db.close()});
  }
  async function securityDbPut(key,value){
    const db=await openSecurityDb();
    return new Promise((resolve,reject)=>{const tx=db.transaction(SECURITY_STORE,'readwrite');tx.objectStore(SECURITY_STORE).put(value,key);tx.oncomplete=()=>{db.close();resolve(true)};tx.onerror=()=>{db.close();reject(tx.error)}});
  }
  async function ensureDeviceIdentity(){
    if(!window.crypto?.subtle||!window.indexedDB)throw new Error('secure_storage_unavailable');
    const saved=await securityDbGet('identity');
    // IndexedDB guarda a identidade criptográfica persistente. Se o WebView
    // limpar/recriar apenas o localStorage entre sessões, reutilize a identidade
    // existente em vez de gerar um novo dispositivo no próximo login.
    if(saved?.deviceId&&saved?.publicKey&&saved?.privateKey){
      try{localStorage.setItem(DEVICE_ID_KEY,String(saved.deviceId))}catch(_){}
      return saved;
    }
    let deviceId=String(localStorage.getItem(DEVICE_ID_KEY)||'');
    if(!deviceId){deviceId=crypto.randomUUID();localStorage.setItem(DEVICE_ID_KEY,deviceId)}
    const generated=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
    const publicKey=bytesToB64(await crypto.subtle.exportKey('spki',generated.publicKey));
    const privateJwk=await crypto.subtle.exportKey('jwk',generated.privateKey);
    const privateKey=await crypto.subtle.importKey('jwk',privateJwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
    const identity={deviceId,publicKey,privateKey,createdAt:Date.now()};
    await securityDbPut('identity',identity);
    return identity;
  }
  async function signDeviceChallenge(identity,challenge){
    const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},identity.privateKey,new TextEncoder().encode(String(challenge)));
    return bytesToB64(sig);
  }
  function callbackJson(name,payload){
    try{if(typeof window[name]==='function')window[name](JSON.stringify(payload||{ok:false,error:'unknown'}))}catch(e){}
  }
  window.NexusAndroid={
    setCloudAuthToken(v){authToken=String(v||'').trim();if(!authToken)pause();else authRejected=false},
    setCloudConfig(otc,mg1){refreshExplicitMode();const saved=String(localStorage.getItem('nexusRecoveryMode')||'').toUpperCase();recovery=saved==='G2'?'G1':(['NONE','G1'].includes(saved)?saved:(mg1?'G1':'NONE'));localStorage.setItem('nexusRecoveryMode',recovery);syncConfig()},
    setCloudStrategy(otc,tf,rec){refreshExplicitMode();timeframe=String(tf||timeframe).toUpperCase();recovery=String(rec||recovery).toUpperCase();recovery=recovery==='G2'?'G1':(['NONE','G1'].includes(recovery)?recovery:'NONE');localStorage.setItem('nexusRecoveryMode',recovery);return syncConfig()},
    setCloudStrategyMode(mode,tf,rec){const previousMode=marketMode,explicit=String(mode||'REGULAR').toUpperCase();marketMode=['REGULAR','OTC','PRICE_ACTION'].includes(explicit)?explicit:'REGULAR';localStorage.setItem('nexusMarketMode',marketMode);timeframe=String(tf||timeframe).toUpperCase();recovery=String(rec||recovery).toUpperCase();recovery=recovery==='G2'?'G1':(['NONE','G1'].includes(recovery)?recovery:'NONE');localStorage.setItem('nexusRecoveryMode',recovery);if(previousMode!==marketMode)restoreCachedMarketSnapshot();return syncConfig()},
    setPushEnabled(v,requestPermission=false){notifications=Boolean(v);syncConfig();if(notifications)void ensureWebPush(Boolean(requestPermission));else void disableWebPush()},startCloud:start,pauseCloud:pause,requestCloudSync:poll,
    notifySignal(title,body){try{if(Notification.permission==='granted')new Notification(title,{body})}catch(e){}},
    connectIqOption(){},forgetIqOptionSession(){},
    requestCloudHistoryPage(offset,limit,tf,rec,market,date,callback){return history(offset,limit,tf,rec,market,date,callback)},
    requestCloudHistoryPageForMode(offset,limit,tf,rec,market,date,engineMode,callback){return history(offset,limit,tf,rec,market,date,callback,engineMode)},
    requestHistoryBackfill(offset,date,callback){
      // Backfill must reconcile every timeframe/recovery combination, not only
      // whichever filter happens to be selected when the page boots.
      const tfs=['M1','M5'], recs=['NONE','G1','G2'];
      Promise.all(tfs.flatMap(tf=>recs.map(rec=>new Promise(resolve=>{
        const cb='NexusBackfillPart'+Math.random().toString(36).slice(2);
        window[cb]=p=>{delete window[cb];resolve(p)};
        history(offset,500,tf,rec,'ALL',date,cb);
      })))).then(parts=>{
        if(parts.some(p=>!p||p.error)){if(callback&&typeof window[callback]==='function')window[callback]({error:'network',rows:[]});return;}
        const rows=[], days=new Set(), hiddenIds=new Set(); let hasMore=false, resolvedDate=date||'';
        for(const p of parts){if(!p||p.error)continue;if(Array.isArray(p.rows))rows.push(...p.rows);if(Array.isArray(p.hiddenIds))p.hiddenIds.forEach(id=>hiddenIds.add(String(id)));if(Array.isArray(p.availableDays))p.availableDays.forEach(d=>days.add(String(d)));if(p.hasMore)hasMore=true;if(!resolvedDate&&p.date)resolvedDate=String(p.date)}
        const byId=new Map();for(const row of rows){const id=String(row?.id||'');if(id&&!byId.has(id))byId.set(id,row)}
        if(callback&&typeof window[callback]==='function')window[callback]({rows:[...byId.values()],hiddenIds:[...hiddenIds],availableDays:[...days],hasMore,date:resolvedDate,nextOffset:Math.max(0,Number(offset)||0)+500});
      }).catch(()=>{if(callback&&typeof window[callback]==='function')window[callback]({error:'network',rows:[]})});
    },
    async clearCloudHistoryDate(date){
      try{
        const tf=String(localStorage.getItem('nexusStrategyTf')||timeframe||'M1').toUpperCase();
        const mode=String(localStorage.getItem('nexusMarketMode')||marketMode||'REGULAR').toUpperCase();
        const p=await request('/web-api/history/clear','POST',{confirm:'CLEAR_HISTORY',date,timeframe:tf,marketMode:mode});
        window.NexusCloud?.onHistoryCleared?.(p);
      }catch(e){
        window.NexusCloud?.onHistoryCleared?.(e.payload||{ok:false,error:String(e.message||'history_clear_failed')});
      }
    },
    async getAdminOverview(){
      return request('/web-api/admin/overview');
    },
    async endCloudSession(){
      try{return await request('/web-api/session/end','POST',{})}
      catch(e){return e.payload||{ok:false,error:String(e.message||'session_end_failed')}}
    },
    async bindAccountSecure(){
      try{
        const id=await ensureDeviceIdentity();
        const r=await request('/web-api/account/device/bind','POST',{deviceId:id.deviceId,publicKey:id.publicKey});
        callbackJson('NexusAccountBindResult',r);
      }catch(e){callbackJson('NexusAccountBindResult',e.payload||{ok:false,error:String(e.message||'device_bind_failed')})}
    },
    async checkTrialSecure(){
      try{
        const id=await ensureDeviceIdentity();
        const r=await request('/web-api/access/status?deviceId='+encodeURIComponent(id.deviceId));
        callbackJson('NexusSecureTrialStatus',r);
      }catch(e){callbackJson('NexusSecureTrialStatus',e.payload||{ok:false,error:String(e.message||'trial_status_failed')})}
    },
    async activateTrialSecure(){
      try{
        const id=await ensureDeviceIdentity();
        const challenge=await request('/web-api/device/challenge','POST',{deviceId:id.deviceId,publicKey:id.publicKey});
        if(!challenge?.challenge)throw new Error('challenge_failed');
        const signature=await signDeviceChallenge(id,challenge.challenge);
        const r=await request('/web-api/access/trial/activate','POST',{deviceId:id.deviceId,publicKey:id.publicKey,challenge:challenge.challenge,signature});
        callbackJson('NexusSecureTrialResult',r);
      }catch(e){callbackJson('NexusSecureTrialResult',e.payload||{ok:false,error:String(e.message||'trial_activation_failed')})}
    }
  };
  if(window.firebase?.auth){firebase.auth().onAuthStateChanged(u=>{if(u){refreshExplicitMode();start();void syncConfig();void ensureWebPush(false)}else{authToken='';pause();lastGoodSnapshot=null}})}

  window.NEXUS_WEB_VERSION=WEB_VERSION;
  document.documentElement.dataset.nexusWebVersion=WEB_VERSION;
  console.info('NEXUS Web v'+WEB_VERSION);
  if('serviceWorker'in navigator){navigator.serviceWorker.register('/sw.js?v='+WEB_VERSION,{updateViaCache:'none'}).then(reg=>{reg.update().catch(()=>{});setInterval(()=>reg.update().catch(()=>{}),60000)}).catch(()=>{});navigator.serviceWorker.addEventListener('controllerchange',()=>{if(sessionStorage.getItem('nexusSwReloaded')==='1')return;sessionStorage.setItem('nexusSwReloaded','1');location.reload()})}
})();

// Auth bridge is independent of the native snapshot adapter above.
(function(){
  const BOT_ORIGIN='https://nexus-bot-production-6b40.up.railway.app';
  if(location.origin!=='https://nexusbinary.up.railway.app')return;
  const pending=new Set();
  window.addEventListener('message',async function(event){
    const frame=document.getElementById('nexusBotFrame'),data=event.data;
    if(event.origin!==BOT_ORIGIN||!frame||event.source!==frame.contentWindow)return;
    if(data?.type!=='NEXUS_BOT_AUTH_REQUEST'||typeof data.requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(data.requestId))return;
    if(pending.has(data.requestId))return;
    pending.add(data.requestId);
    const reply=payload=>event.source.postMessage({type:'NEXUS_BOT_AUTH_RESPONSE',requestId:data.requestId,...payload},BOT_ORIGIN);
    try{
      const user=window.firebase?.auth?.().currentUser;
      if(!user||typeof nexusCloudSessionAuthorized!=='function'||!nexusCloudSessionAuthorized())throw new Error('login_required');
      const token=await user.getIdToken();
      if(window.firebase?.auth?.().currentUser!==user||!nexusCloudSessionAuthorized()||document.getElementById('nexusBotFrame')?.contentWindow!==event.source)throw new Error('account_changed');
      if(data.cloudSession===true){
        const refreshToken=user.refreshToken;
        if(typeof refreshToken!=="string"||refreshToken.length<20)throw new Error("cloud_session_missing");
        reply({uid:user.uid,token,refreshToken});
      }else reply({uid:user.uid,token});
    }catch(_){reply({error:'login_required'});}
    finally{pending.delete(data.requestId);}
  });
})();

