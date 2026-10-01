(function(){
  // Use a mesma origem do site/PWA. O server.cjs encaminha /web-api/* ao Cloud,
  // evitando CORS/origem cruzada e mantendo a autenticação no mesmo domínio.
  const CLOUD='';
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt=t=>{const n=Number(t||0);return n?new Date(n).toLocaleDateString('pt-BR'):'—'};
  const parsePayload=v=>{if(v&&typeof v==='object')return v;if(typeof v==='string'){try{return JSON.parse(v)}catch(e){return null}}return null};
  let panel=null,row=null,list=null,summary=null,busy=false,lastLoad=0;

  function isAdmin(){
    return window.NEXUS_IS_ADMIN===true || localStorage.getItem('nexusAdminV1')==='1';
  }

  function style(){
    if(document.getElementById('nexusAdminAccountsStyle'))return;
    const s=document.createElement('style');
    s.id='nexusAdminAccountsStyle';
    s.textContent=`
      .nexus-admin-users{margin-top:10px;border-top:1px solid rgba(255,255,255,.08);padding-top:10px}
      .nexus-admin-users[hidden]{display:none!important}
      .nexus-admin-users-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:7px}
      .nexus-admin-users-head b{font-size:12px}
      .nexus-admin-refresh{appearance:none;border:1px solid rgba(0,229,255,.75);background:rgba(0,229,255,.08);color:#25e6ff;border-radius:999px;padding:4px 8px;font-size:10px;font-weight:800;line-height:1.2;letter-spacing:.02em;box-shadow:0 0 10px rgba(0,229,255,.18),inset 0 0 10px rgba(0,229,255,.04);min-width:0;min-height:0;cursor:pointer}
      .nexus-admin-refresh:active{transform:scale(.97)}
      .nexus-admin-refresh:disabled{opacity:.55;cursor:default}
      .nexus-admin-summary{font-size:10px;opacity:.72;margin-bottom:8px}
      .nexus-admin-list{display:grid;gap:6px;max-height:300px;overflow:auto}
      .nexus-admin-user{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 9px;min-height:46px;border-radius:10px;background:linear-gradient(180deg,rgba(0,229,255,.055),rgba(0,229,255,.018));border:1px solid rgba(0,229,255,.42);box-shadow:0 0 10px rgba(0,229,255,.14),inset 0 0 9px rgba(0,229,255,.035)}
      .nexus-admin-user-copy{min-width:0;display:grid;gap:1px}
      .nexus-admin-user-copy b,.nexus-admin-user-copy small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .nexus-admin-user-copy b{font-size:12px;line-height:1.15}
      .nexus-admin-user-copy small{font-size:9.5px;line-height:1.2;opacity:.62}
      .nexus-admin-tag{flex:0 0 auto;font-size:9px;font-weight:800;padding:4px 6px;border-radius:999px;border:1px solid rgba(0,229,255,.35);background:rgba(0,229,255,.055);box-shadow:0 0 7px rgba(0,229,255,.10)}
      .nexus-admin-tag.PLAN_ACTIVE{color:#78f3ab}
      .nexus-admin-tag.TRIAL_ACTIVE{color:#7cc7ff}
      .nexus-admin-tag.TRIAL_COMPLETED,.nexus-admin-tag.PLAN_EXPIRED{opacity:.72}
    `;
    document.head.appendChild(s);
  }

  function ensure(){
    const card=document.querySelector('.nexus-account-card');
    if(!card)return;
    style();

    row=document.getElementById('nexusAdminAccountsRow');
    if(!row){
      row=document.createElement('div');
      row.className='account-row';
      row.id='nexusAdminAccountsRow';
      row.hidden=true;
      row.innerHTML='<span>Contas cadastradas</span><b id="nexusAdminAccountsTotal">—</b>';
      const manage=document.getElementById('manageSubscriptionBtn');
      if(manage&&manage.parentElement===card)card.insertBefore(row,manage);
      else card.appendChild(row);
    }

    if(panel&&!panel.isConnected)panel=null;
    const existing=[...document.querySelectorAll('.nexus-admin-users')];
    if(existing.length){panel=existing[0];existing.slice(1).forEach(el=>el.remove());summary=panel.querySelector('.nexus-admin-summary');list=panel.querySelector('.nexus-admin-list');}
    if(!panel){
      panel=document.createElement('div');
      panel.className='nexus-admin-users';
      panel.hidden=true;
      panel.innerHTML='<div class="nexus-admin-users-head"><b>Acessos comerciais</b><button type="button" class="nexus-admin-refresh">Atualizar</button></div><div class="nexus-admin-summary">Carregando…</div><div class="nexus-admin-list"></div>';
      row.insertAdjacentElement('afterend',panel);
      summary=panel.querySelector('.nexus-admin-summary');
      list=panel.querySelector('.nexus-admin-list');
      panel.querySelector('button').onclick=()=>load(true);
    }
    sync();
  }

  function sync(){
    if(!row||!panel)return;
    const admin=isAdmin();
    row.hidden=!admin;
    panel.hidden=!admin;
    if(admin&&Date.now()-lastLoad>30000)void load(false);
  }

  async function directAdminAccounts(){
    const u=window.firebase?.auth?.().currentUser;
    if(!u)throw Error('login_required');
    const token=await u.getIdToken();
    const r=await fetch(CLOUD+'/web-api/admin/accounts',{
      headers:{Authorization:'Bearer '+token,'X-Request-Id':crypto.randomUUID?.()||String(Date.now())},
      cache:'no-store'
    });
    const p=await r.json();
    if(!r.ok)throw Error(p?.error||('http_'+r.status));
    return p;
  }

  async function requestAdminAccounts(){
    if(location.protocol!=='https:'&&window.NexusAndroid&&typeof NexusAndroid.getAdminAccounts==='function'){
      return parsePayload(await NexusAndroid.getAdminAccounts());
    }
    return directAdminAccounts();
  }

  async function load(force=false){
    if(busy||!panel||panel.hidden)return;
    if(!force&&Date.now()-lastLoad<30000)return;
    busy=true;
    lastLoad=Date.now();
    const btn=panel.querySelector('.nexus-admin-refresh');
    if(btn)btn.disabled=true;
    summary.textContent='Atualizando acessos…';
    try{
      const p=await requestAdminAccounts();
      if(!p?.ok)throw Error(p?.error||'request_failed');
      lastLoad=Date.now();
      const registered=Number(p.registeredTotal);
      const total=document.getElementById('nexusAdminAccountsTotal');
      if(total&&Number.isFinite(registered)&&registered>=0)total.textContent=String(registered);
      const c=p.counts||{};
      summary.textContent=`${c.total||0} contas • ${c.trialActive||0} teste ativo • ${c.trialCompleted||0} teste concluído • ${c.planActive||0} plano ativo`;
      list.innerHTML=(p.accounts||[]).map(a=>{
        const date=a.status==='PLAN_ACTIVE'||a.status==='PLAN_EXPIRED'?a.planEndsAt:a.trialEndsAt;
        return `<div class="nexus-admin-user"><div class="nexus-admin-user-copy"><b>${esc(a.name||a.email||'Conta NEXUS')}</b><small>${esc(a.email||'')} • ${date?'até '+fmt(date):'sem vencimento'}</small></div><span class="nexus-admin-tag ${esc(a.status)}">${esc(a.label)}</span></div>`;
      }).join('')||'<div class="nexus-admin-summary">Nenhuma conta com teste ou plano.</div>';
    }catch(e){
      console.warn('[NEXUS Admin Accounts]',e);
      summary.textContent='Não foi possível carregar os acessos';
      list.innerHTML='';
    }finally{
      busy=false;
      if(btn)btn.disabled=false;
    }
  }

  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ensure);
  else ensure();
  setInterval(()=>{ensure();sync()},800);
})();
