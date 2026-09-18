(function(){
  const CLOUD=location.origin;
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt=t=>{const n=Number(t||0);return n?new Date(n).toLocaleDateString('pt-BR'):'—'};
  const parsePayload=v=>{if(v&&typeof v==='object')return v;if(typeof v==='string'){try{return JSON.parse(v)}catch(e){return null}}return null};
  let panel=null,list=null,summary=null,busy=false,lastLoad=0,lastSuccess=0,persistenceConfigured=false;
  const bootAt=Date.now();
  let adminBootReconciled=false,nativeHooksInstalled=false;

  function forceRemember(){const r=document.getElementById('accessRemember');if(r)r.checked=true}
  async function ensurePersistentLogin(){
    forceRemember();
    if(persistenceConfigured)return;
    try{
      const auth=window.firebase?.auth?.();
      const mode=window.firebase?.auth?.Auth?.Persistence?.LOCAL;
      if(auth&&mode){await auth.setPersistence(mode);persistenceConfigured=true}
    }catch(e){}
  }
  document.addEventListener('pointerdown',forceRemember,true);
  document.addEventListener('click',forceRemember,true);

  function installNativeHooks(){
    if(nativeHooksInstalled||!window.NexusNative||!window.NexusAndroid)return;
    nativeHooksInstalled=true;
    try{
      const oldSetPush=typeof NexusAndroid.setPushEnabled==='function'?NexusAndroid.setPushEnabled.bind(NexusAndroid):null;
      NexusAndroid.setPushEnabled=(enabled,requestPermission=false)=>{
        try{NexusNative.setPushEnabled(Boolean(enabled))}catch(e){}
        return oldSetPush?oldSetPush(enabled,requestPermission):undefined;
      };
      const oldNotify=typeof NexusAndroid.notifySignal==='function'?NexusAndroid.notifySignal.bind(NexusAndroid):null;
      NexusAndroid.notifySignal=(title,body)=>{
        try{NexusNative.notifySignal(String(title||'NEXUS'),String(body||''));return}catch(e){}
        if(oldNotify)return oldNotify(title,body);
      };
      try{NexusNative.setPushEnabled(localStorage.getItem('nexusNotif')!=='0')}catch(e){}
    }catch(e){}
  }

  function reconcileAdminBoot(){
    if(adminBootReconciled||Date.now()-bootAt>30000||window.NEXUS_IS_ADMIN!==true)return;
    const overlay=document.getElementById('subscriptionOverlay');
    if(overlay?.classList.contains('open')){
      try{
        if(typeof window.closeSubscriptionScreen==='function')window.closeSubscriptionScreen();
        else{overlay.classList.remove('open');overlay.setAttribute('aria-hidden','true');document.body.classList.remove('subscription-open')}
      }catch(e){}
    }
    adminBootReconciled=true;
    setTimeout(()=>{try{window.NexusAndroid?.requestCloudSync?.()}catch(e){}},100);
  }

  function style(){if(document.getElementById('nexusAdminAccountsStyle'))return;const s=document.createElement('style');s.id='nexusAdminAccountsStyle';s.textContent=`
  .nexus-admin-users{margin-top:10px;border-top:1px solid rgba(255,255,255,.08);padding-top:10px}.nexus-admin-users[hidden]{display:none!important}.nexus-admin-users-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:7px}.nexus-admin-users-head b{font-size:12px}.nexus-admin-refresh{appearance:none;border:1px solid rgba(0,229,255,.75);background:rgba(0,229,255,.08);color:#25e6ff;border-radius:999px;padding:4px 8px;font-size:10px;font-weight:800;line-height:1.2;letter-spacing:.02em;box-shadow:0 0 10px rgba(0,229,255,.18),inset 0 0 10px rgba(0,229,255,.04);min-width:0;min-height:0;cursor:pointer}.nexus-admin-refresh:active{transform:scale(.97)}.nexus-admin-refresh:disabled{opacity:.55;cursor:default}.nexus-admin-summary{font-size:10px;opacity:.72;margin-bottom:8px}.nexus-admin-list{display:grid;gap:6px;max-height:300px;overflow:auto}.nexus-admin-user{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 9px;min-height:46px;border-radius:10px;background:linear-gradient(180deg,rgba(0,229,255,.055),rgba(0,229,255,.018));border:1px solid rgba(0,229,255,.42);box-shadow:0 0 10px rgba(0,229,255,.14),inset 0 0 9px rgba(0,229,255,.035)}.nexus-admin-user-copy{min-width:0;display:grid;gap:1px}.nexus-admin-user-copy b,.nexus-admin-user-copy small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.nexus-admin-user-copy b{font-size:12px;line-height:1.15}.nexus-admin-user-copy small{font-size:9.5px;line-height:1.2;opacity:.62}.nexus-admin-tag{flex:0 0 auto;font-size:9px;font-weight:800;padding:4px 6px;border-radius:999px;border:1px solid rgba(0,229,255,.35);background:rgba(0,229,255,.055);box-shadow:0 0 7px rgba(0,229,255,.10)}.nexus-admin-tag.PLAN_ACTIVE{color:#78f3ab}.nexus-admin-tag.TRIAL_ACTIVE{color:#7cc7ff}.nexus-admin-tag.TRIAL_COMPLETED,.nexus-admin-tag.PLAN_EXPIRED{opacity:.72}`;document.head.appendChild(s)}
  function ensure(){void ensurePersistentLogin();installNativeHooks();reconcileAdminBoot();const row=document.getElementById('nexusAdminAccountsRow');if(!row)return;if(panel&&!panel.isConnected){panel=null;list=null;summary=null}if(panel)return;style();document.querySelectorAll('.nexus-admin-users').forEach(el=>el.remove());panel=document.createElement('div');panel.className='nexus-admin-users';panel.hidden=true;panel.innerHTML=`<div class="nexus-admin-users-head"><b>Acessos comerciais</b><button type="button" class="nexus-admin-refresh">Atualizar</button></div><div class="nexus-admin-summary">Carregando…</div><div class="nexus-admin-list"></div>`;row.insertAdjacentElement('afterend',panel);summary=panel.querySelector('.nexus-admin-summary');list=panel.querySelector('.nexus-admin-list');panel.querySelector('button').onclick=()=>load(true);const obs=new MutationObserver(sync);obs.observe(row,{attributes:true,attributeFilter:['hidden']});sync()}
  function sync(){const row=document.getElementById('nexusAdminAccountsRow');if(!row||!panel)return;const admin=window.NEXUS_IS_ADMIN===true; if(row.hidden===admin)row.hidden=!admin;panel.hidden=!admin;if(!row.hidden&&Date.now()-lastLoad>30000)load()}
  async function currentUserReady(){
    const auth=window.firebase?.auth?.();if(!auth)throw Error('auth_unavailable');
    if(auth.currentUser)return auth.currentUser;
    return await new Promise((resolve,reject)=>{
      let done=false,off=null;
      const timer=setTimeout(()=>{if(done)return;done=true;try{off?.()}catch(e){};reject(Error('login_timeout'))},10000);
      off=auth.onAuthStateChanged(u=>{if(done||!u)return;done=true;clearTimeout(timer);try{off?.()}catch(e){};resolve(u)},e=>{if(done)return;done=true;clearTimeout(timer);reject(e)});
    });
  }
  async function directAdminAccounts(){
    const u=await currentUserReady();
    const t=await u.getIdToken();
    const ctl=new AbortController();const timer=setTimeout(()=>ctl.abort(),15000);let r;
    try{r=await fetch(CLOUD+'/web-api/admin/accounts',{headers:{Authorization:'Bearer '+t,'X-Request-Id':crypto.randomUUID?.()||String(Date.now())},cache:'no-store',signal:ctl.signal})}finally{clearTimeout(timer)}
    let p=null;try{p=await r.json()}catch(e){throw Error('invalid_response')}
    if(!r.ok)throw Error(p?.error||('http_'+r.status));return p;
  }
  async function load(force=false){
    if(busy||!panel||panel.hidden)return;if(!force&&Date.now()-lastLoad<30000)return;
    busy=true;lastLoad=Date.now();const btn=panel.querySelector('.nexus-admin-refresh');if(btn)btn.disabled=true;if(!lastSuccess)summary.textContent='Carregando acessos…';
    try{
      let p=null;
      if(location.protocol==='https:')p=await directAdminAccounts();
      else if(window.NexusAndroid&&typeof NexusAndroid.getAdminAccounts==='function')p=parsePayload(await NexusAndroid.getAdminAccounts());
      else p=await directAdminAccounts();
      if(!p?.ok)throw Error(p?.error||'request_failed');
      lastLoad=Date.now();lastSuccess=lastLoad;
      const registered=Number(p.registeredTotal),total=document.getElementById('nexusAdminAccountsTotal');
      if(total&&Number.isFinite(registered)&&registered>=0)total.textContent=String(registered);
      const c=p.counts||{};
      summary.textContent=`${c.total||0} contas • ${c.trialActive||0} teste ativo • ${c.trialCompleted||0} teste concluído • ${c.planActive||0} plano ativo`;
      list.innerHTML=(p.accounts||[]).map(a=>{const date=a.status==='PLAN_ACTIVE'||a.status==='PLAN_EXPIRED'?a.planEndsAt:a.trialEndsAt;return `<div class="nexus-admin-user"><div class="nexus-admin-user-copy"><b>${esc(a.name||a.email||'Conta NEXUS')}</b><small>${esc(a.email||'')} • ${date?'até '+fmt(date):'sem vencimento'}</small></div><span class="nexus-admin-tag ${esc(a.status)}">${esc(a.label)}</span></div>`}).join('')||'<div class="nexus-admin-summary">Nenhuma conta com teste ou plano.</div>';
    }catch(e){console.warn('[NEXUS Admin Accounts]',e);lastLoad=0;if(!lastSuccess){summary.textContent='Falha ao carregar • tentando novamente…';list.innerHTML='';setTimeout(()=>load(true),2500)}}
    finally{busy=false;if(btn)btn.disabled=false}
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ensure);else ensure();
  setInterval(()=>{ensure();void ensurePersistentLogin();installNativeHooks();reconcileAdminBoot();sync();if(panel&&!panel.hidden&&!busy&&!lastSuccess&&Date.now()-lastLoad>2500)void load(true)},1000);
})();
