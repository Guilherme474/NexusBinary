(function(){
'use strict';
const API='/web-api/admin',esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=v=>{const n=Number(v||0);return n?new Date(n).toLocaleString('pt-BR'):'—'};
const day=v=>{const n=Number(v||0);return n?new Date(n).toLocaleDateString('en-CA'):''};
let authUser=null,verified=false,root=null,active='overview',data=null,notices=[];
async function request(path,method='GET',body){if(!authUser)throw Error('Faça login novamente.');const t=await authUser.getIdToken(),r=await fetch(API+path,{method,headers:{Authorization:'Bearer '+t,'Content-Type':'application/json','X-Request-Id':crypto.randomUUID?crypto.randomUUID():String(Date.now())},body:body?JSON.stringify(body):undefined,cache:'no-store'});let p={};try{p=await r.json()}catch(_){}if(!r.ok)throw Error(p.error||('HTTP '+r.status));return p;}
function styles(){
  if(document.getElementById('nxAdminStyle'))return;
  const s=document.createElement('style');
  s.id='nxAdminStyle';
  s.textContent=`
    .nx-admin-launch{margin:8px 0}
    .nx-admin-launch button,.nx-admin-btn{border:1px solid var(--line);background:var(--panel2);color:var(--text);border-radius:12px;padding:9px 11px;font-weight:800;cursor:pointer;transition:border-color .18s,background .18s,color .18s}
    .nx-admin-launch button{width:100%;min-height:64px;text-align:left;display:flex;justify-content:space-between;align-items:center;gap:8px;border-color:rgba(0,230,118,.35);background:linear-gradient(135deg,var(--panel),var(--panel2))}
    .nx-admin-launch button span{font-size:14px;line-height:1.25}
    .nx-admin-launch button small{font-size:10px;line-height:1.25}
    .nx-admin-launch button b{color:var(--green);font-size:14px;white-space:nowrap}
    .nx-admin-overlay{position:fixed;inset:0;z-index:99999;background:var(--bg);color:var(--text);display:none;overflow:auto;padding:env(safe-area-inset-top) 12px calc(20px + env(safe-area-inset-bottom));font:14px system-ui,sans-serif;color-scheme:inherit}
    .nx-admin-overlay.open{display:block}
    .nx-admin-shell{max-width:1100px;margin:0 auto}
    .nx-admin-top{position:sticky;top:0;z-index:2;background:var(--bg);background:color-mix(in srgb,var(--bg) 94%,transparent);backdrop-filter:blur(12px);padding:14px 0;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;align-items:center;gap:10px}
    .nx-admin-top h2{font-size:18px;margin:0;color:var(--text)}
    .nx-admin-muted{color:var(--muted);font-size:12px}
    .nx-admin-close{border:1px solid var(--line);background:var(--panel2);color:var(--text);border-radius:10px;padding:9px 12px;cursor:pointer}
    .nx-admin-tabs{display:flex;gap:7px;overflow:auto;padding:12px 0}
    .nx-admin-tabs button{white-space:nowrap;border:1px solid var(--line);background:var(--panel);color:var(--muted);border-radius:10px;padding:9px 12px;cursor:pointer}
    .nx-admin-tabs button.active{color:var(--green);border-color:var(--green);background:var(--panel2);box-shadow:0 0 0 1px color-mix(in srgb,var(--green) 16%,transparent)}
    .nx-admin-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;margin:10px 0 16px}
    .nx-admin-card,.nx-admin-panel{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:14px;margin-bottom:12px;color:var(--text)}
    .nx-admin-card span{display:block;color:var(--muted);font-size:11px}
    .nx-admin-card b{display:block;font-size:24px;margin-top:6px;color:var(--text)}
    .nx-admin-panel h3{font-size:15px;margin:0 0 12px;color:var(--text)}
    .nx-admin-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;border-top:1px solid var(--line)}
    .nx-admin-row:first-of-type{border-top:0}
    .nx-admin-actions{display:flex;gap:6px;flex-wrap:wrap}
    .nx-admin-btn{font-size:11px;padding:8px 10px}
    .nx-admin-btn:hover,.nx-admin-close:hover{border-color:var(--green)}
    .nx-admin-btn.danger{border-color:rgba(255,77,125,.42);background:color-mix(in srgb,var(--red) 12%,var(--panel));color:var(--red)}
    .nx-admin-btn.good{border-color:color-mix(in srgb,var(--green) 48%,var(--line));background:color-mix(in srgb,var(--green) 12%,var(--panel));color:var(--green)}
    .nx-admin-field{display:grid;gap:5px;margin:9px 0;color:var(--muted);font-size:11px}
    .nx-admin-field input,.nx-admin-field select,.nx-admin-search{width:100%;box-sizing:border-box;background:var(--panel2);border:1px solid var(--line);color:var(--text);border-radius:9px;padding:10px;font:13px system-ui}
    .nx-admin-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px}
    .nx-admin-search{margin:8px 0 12px}
    .nx-admin-status{font-size:10px;border-radius:20px;padding:5px 8px;background:var(--panel2);color:var(--muted);white-space:nowrap;border:1px solid var(--line)}
    .nx-admin-status.ACTIVE,.nx-admin-status.PLAN_ACTIVE{color:#f2c14e;border-color:rgba(242,193,78,.38);background:rgba(242,193,78,.09);font-weight:700}\n    .nx-admin-status.TRIAL{color:#fff;border-color:rgba(255,255,255,.22);background:rgba(255,255,255,.045)}
    .nx-admin-status.EXPIRED,.nx-admin-status.PLAN_EXPIRED{color:var(--red)}
    .nx-admin-empty{padding:18px;text-align:center;color:var(--muted)}
    .nx-admin-error{color:var(--red);padding:10px 0;font-size:12px}
    .nx-admin-ok{color:var(--green);padding:10px 0;font-size:12px}
    .nx-admin-table-wrap{overflow:auto}
    .nx-admin-table{width:100%;border-collapse:collapse;min-width:620px;font-size:12px;color:var(--text)}
    .nx-admin-table th,.nx-admin-table td{text-align:left;padding:9px;border-bottom:1px solid var(--line);vertical-align:middle}
    .nx-admin-table th{color:var(--muted);font-size:10px}
    .nx-admin-table td small{display:block;color:var(--muted);margin-top:3px}
    .nx-admin-note{font-size:11px;color:var(--muted);line-height:1.5}
    .nx-admin-overlay [hidden]{display:none!important}
    html[data-theme="light"] .nx-admin-overlay{color-scheme:light}
    html:not([data-theme="light"]) .nx-admin-overlay{color-scheme:dark}
    .nx-admin-subscriptions{padding:16px}
    .nx-admin-sub-title{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
    .nx-admin-sub-title h3{margin:0 0 5px;font-size:18px}
    .nx-admin-sub-total{font-size:11px;color:var(--green);border:1px solid color-mix(in srgb,var(--green) 35%,var(--line));background:color-mix(in srgb,var(--green) 8%,var(--panel));border-radius:99px;padding:6px 10px;white-space:nowrap}
    .nx-admin-sub-summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:16px 0}
    .nx-admin-sub-summary>div{padding:11px;border:1px solid var(--line);border-radius:11px;background:var(--panel2)}
    .nx-admin-sub-summary b,.nx-admin-sub-summary span{display:block}
    .nx-admin-sub-summary b{font-size:21px;color:var(--text)}
    .nx-admin-sub-summary span{font-size:10px;color:var(--muted);margin-top:2px}
    .nx-admin-sub-grant{padding:13px;border:1px solid rgba(0,230,118,.24);border-radius:12px;background:color-mix(in srgb,var(--green) 5%,var(--panel));margin-bottom:12px}
    .nx-admin-sub-grant b{font-size:13px;color:var(--text)}
    .nx-admin-sub-grant p{font-size:11px;color:var(--muted);line-height:1.45;margin:5px 0 0}
    .nx-admin-sub-list{display:grid;gap:10px;margin-top:12px}
    .nx-admin-sub-user{border:1px solid var(--line);border-radius:13px;padding:13px;background:var(--panel2);min-width:0}
    .nx-admin-sub-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
    .nx-admin-sub-identity{min-width:0;display:grid;gap:4px}
    .nx-admin-sub-identity b{font-size:13px;color:var(--text);overflow-wrap:anywhere}
    .nx-admin-sub-identity span{font-size:12px;color:var(--green);overflow-wrap:anywhere}
    .nx-admin-sub-identity small{font-size:10px;color:#fff;opacity:.9;overflow-wrap:anywhere}
    .nx-admin-sub-meta{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0}
    .nx-admin-sub-meta>div{padding:9px;border-radius:9px;background:var(--panel);border:1px solid var(--line);min-width:0}
    .nx-admin-sub-meta small,.nx-admin-sub-meta b{display:block}
    .nx-admin-sub-meta small{font-size:9px;letter-spacing:.5px;color:var(--muted);margin-bottom:4px}
    .nx-admin-sub-meta b{font-size:11px;color:var(--text);overflow-wrap:anywhere}
    .nx-admin-sub-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
    .nx-admin-sub-actions .nx-admin-btn{min-height:39px;font-size:11px;white-space:normal}
    .nx-admin-sub-actions .nx-admin-btn[data-days="365"],.nx-admin-sub-actions .nx-admin-btn[data-sub],.nx-admin-sub-actions .nx-admin-btn[data-suspend]{grid-column:1/-1}
    .nx-admin-sub-actions .nx-admin-btn[data-days="365"]{grid-column:auto}
    .nx-admin-sub-actions .nx-admin-btn[data-sub]{min-height:43px}
    @media(max-width:560px){.nx-admin-subscriptions{padding:12px}.nx-admin-sub-title h3{font-size:16px}.nx-admin-sub-user{padding:11px}.nx-admin-sub-actions{grid-template-columns:repeat(2,minmax(0,1fr))}.nx-admin-sub-actions .nx-admin-btn{padding:9px 6px}}
    .nx-admin-user-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}\n    .nx-admin-user-actions .nx-admin-btn{min-height:40px;white-space:normal}\n    .nx-admin-revoke{width:100%;min-height:42px}\n    @media(max-width:560px){.nx-admin-top h2{font-size:16px}.nx-admin-tabs button{padding:9px 10px}.nx-admin-card,.nx-admin-panel{padding:12px}}
  `;
  document.head.appendChild(s);
}
function mount(){
  styles();
  const launch=document.getElementById('nxAdminLaunch');
  if(launch){
    const button=launch.querySelector('button');
    if(button){button.type='button';button.onclick=function(event){if(event){event.preventDefault();event.stopPropagation();}return window.NEXUS_ADMIN_OPEN();};}
  }
  if(!root||!document.getElementById('nxAdminOverlay')){
    root=document.createElement('div');
    root.className='nx-admin-overlay';
    root.id='nxAdminOverlay';
    root.innerHTML='<div class="nx-admin-shell"><header class="nx-admin-top"><div><h2>NEXUS • ADMIN</h2><div class="nx-admin-muted" id="nxAdminSubtitle">Verificando permissões…</div></div><button class="nx-admin-close" id="nxAdminClose">FECHAR ✕</button></header><nav class="nx-admin-tabs" id="nxAdminTabs"><button data-tab="overview" class="active">Visão geral</button><button data-tab="users">Usuários</button><button data-tab="subscriptions">Assinaturas</button><button data-tab="devices">Dispositivos</button><button data-tab="monitoring">Monitoramento</button><button data-tab="notifications">Comunicados</button><button data-tab="audit">Auditoria</button></nav><main id="nxAdminContent"></main></div>';
    document.body.appendChild(root);
    root.querySelector('#nxAdminClose').onclick=close;
    root.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>show(b.dataset.tab));
  }
}
function close(){if(root){root.classList.remove('open');root.style.display='none';}}
function hide(){verified=false;const l=document.getElementById('nxAdminLaunch');if(l)l.hidden=true;close();}
async function verify(){try{await request('/overview');verified=true;mount();const launch=document.getElementById('nxAdminLaunch');if(launch)launch.hidden=false;if(root?.querySelector('#nxAdminSubtitle'))root.querySelector('#nxAdminSubtitle').textContent='Acesso administrativo autorizado';return true;}catch(e){verified=false;const launch=document.getElementById('nxAdminLaunch');if(launch&&String(authUser?.email||'').trim().toLowerCase()==='guilhermeferreira2819@gmail.com')launch.hidden=false;if(root?.querySelector('#nxAdminSubtitle'))root.querySelector('#nxAdminSubtitle').textContent='Falha ao validar o Cloud: '+String(e.message||e);return false;}}
window.NEXUS_ADMIN_SYNC_USER=function(u){
  authUser=u||null;
  if(!u){hide();return;}
  if(String(u.email||'').trim().toLowerCase()!=='guilhermeferreira2819@gmail.com'){hide();return;}
  let attempts=0;
  const ensureLaunch=()=>{
    attempts++;
    mount();
    const launch=document.getElementById('nxAdminLaunch');
    if(launch){launch.hidden=false;return;}
    if(attempts<40)setTimeout(ensureLaunch,250);
  };
  ensureLaunch();
  void verify();
};
window.NEXUS_ADMIN_OPEN=function(){return open();};
// A abertura é acionada exclusivamente pelo botão, sem interceptador global em capture.

async function open(){
  if(!authUser){try{authUser=window.firebase?.auth?.()?.currentUser||null;}catch(_){}}
  mount();
  if(!root)return;
  root.hidden=false;
  root.style.display='block';
  root.classList.add('open');
  const subtitle=root.querySelector('#nxAdminSubtitle');
  const content=root.querySelector('#nxAdminContent');
  if(content)content.innerHTML='<div class="nx-admin-empty">Validando acesso administrativo no Cloud…</div>';
  if(subtitle)subtitle.textContent='Validando permissões…';
  const ok=verified||await verify();
  if(ok&&subtitle)subtitle.textContent='Acesso administrativo autorizado';
  if(!ok){
    const message=subtitle?.textContent||'Não foi possível validar o acesso administrativo.';
    if(content)content.innerHTML='<section class="nx-admin-panel"><h3>Não foi possível abrir o painel</h3><div class="nx-admin-error">'+esc(message)+'</div><p class="nx-admin-note">A tela foi aberta, mas o servidor não confirmou a autorização. Nenhum dado administrativo foi carregado.</p><button class="nx-admin-btn good" id="nxAdminRetry">TENTAR NOVAMENTE</button></section>';
    content?.querySelector('#nxAdminRetry')?.addEventListener('click',()=>{verified=false;void open();});
    return;
  }
  await show('overview');
}
async function show(tab){active=tab;root.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));const el=root.querySelector('#nxAdminContent');el.innerHTML='<div class="nx-admin-empty">Carregando dados seguros…</div>';try{if(tab==='overview'){const a=await Promise.all([request('/dashboard'),request('/monitoring')]);data=a[0];el.innerHTML=overview(data,a[1]);}else if(tab==='users'||tab==='subscriptions'||tab==='devices'){data=data||await request('/dashboard');el.innerHTML=tab==='users'?usersView(data):tab==='subscriptions'?subsView(data):devicesView(data);}else if(tab==='monitoring'){el.innerHTML=monitorView(await request('/monitoring'));}else if(tab==='audit'){el.innerHTML=auditView(await request('/audit?limit=100'));}else{notices=(await request('/notifications')).items||[];el.innerHTML=noticeView();}bind(el);}catch(e){el.innerHTML='<section class="nx-admin-panel"><div class="nx-admin-error">'+esc(e.message)+'</div><button class="nx-admin-btn" data-reload>TENTAR NOVAMENTE</button></section>';el.querySelector('[data-reload]').onclick=()=>show(tab);}}
function card(a,b){return '<div class="nx-admin-card"><span>'+esc(a)+'</span><b>'+esc(b)+'</b></div>';}
function overview(d,m){const c=d.counts||{};return '<div class="nx-admin-grid">'+card('Contas cadastradas',c.total||0)+card('Planos ativos',c.active||0)+card('Testes ativos',c.trial||0)+card('Expirados',c.expired||0)+card('Bloqueados',c.blocked||0)+card('Dispositivos',(d.devices||[]).length)+'</div><section class="nx-admin-panel"><h3>Estado do ecossistema</h3><div class="nx-admin-row"><span>NEXUS Cloud</span><b class="nx-admin-status">'+(m.cloud?'ONLINE':'INDISPONÍVEL')+'</b></div><div class="nx-admin-row"><span>Uptime</span><b>'+esc(Math.floor(m.uptime||0))+' s</b></div><div class="nx-admin-row"><span>Verificado em</span><b>'+date(m.checkedAt)+'</b></div><p class="nx-admin-note">Consulta somente o Cloud e o Firebase. Não altera motores, radar ou histórico.</p></section>';}
function usersView(d){const rows=d.users||[],active=rows.filter(u=>u.status==='ACTIVE'&&!u.disabled).length,trial=rows.filter(u=>u.status==='TRIAL'&&!u.disabled).length,blocked=rows.filter(u=>u.disabled).length;const cards=rows.map(u=>'<article class="nx-admin-sub-user nx-admin-user-card" data-search="'+esc((u.email+' '+u.name+' '+u.uid+' '+u.plan).toLowerCase())+'"><div class="nx-admin-sub-head"><div class="nx-admin-sub-identity"><b>'+esc(u.name||'Conta sem nome')+'</b><span>'+esc(u.email||'E-mail não informado')+'</span><small>UID: '+esc(u.uid)+'</small></div><span class="nx-admin-status '+esc(u.status)+'">'+esc(u.disabled?'BLOQUEADO':u.status||'—')+'</span></div><div class="nx-admin-sub-meta"><div><small>PLANO</small><b>'+esc(u.plan||'Sem plano')+'</b></div><div><small>VALIDADE</small><b>'+date(u.endsAt)+'</b></div><div><small>ÚLTIMO ACESSO</small><b>'+date(u.lastLoginAt)+'</b></div></div><div class="nx-admin-user-actions"><button class="nx-admin-btn" data-edit="'+esc(u.uid)+'">EDITAR NOME</button><button class="nx-admin-btn" data-reset="'+esc(u.uid)+'">RECUPERAR SENHA</button><button class="nx-admin-btn '+(u.disabled?'good':'danger')+'" data-toggle="'+esc(u.uid)+'" data-disabled="'+(!u.disabled)+'">'+(u.disabled?'DESBLOQUEAR':'BLOQUEAR')+'</button><button class="nx-admin-btn danger" data-delete="'+esc(u.uid)+'">EXCLUIR CONTA</button></div></article>').join('');return '<section class="nx-admin-panel"><h3>Criar usuário</h3><form id="nxCreate" class="nx-admin-form"><label class="nx-admin-field">Nome<input name="name" maxlength="100" required></label><label class="nx-admin-field">E-mail<input name="email" type="email" required></label><label class="nx-admin-field">Senha inicial<input name="password" type="password" minlength="6" required></label><div style="align-self:end"><button class="nx-admin-btn good">CRIAR CONTA</button></div></form></section><section class="nx-admin-panel nx-admin-subscriptions"><div class="nx-admin-sub-title"><div><h3>Usuários cadastrados</h3><p class="nx-admin-note">Gerencie as contas, consulte o acesso e controle os usuários do NEXUS.</p></div><span class="nx-admin-sub-total">'+rows.length+' contas</span></div><div class="nx-admin-sub-summary"><div><b>'+active+'</b><span>Ativos</span></div><div><b>'+trial+'</b><span>Em teste</span></div><div><b>'+blocked+'</b><span>Bloqueados</span></div></div><input class="nx-admin-search" id="nxSearch" placeholder="Buscar por nome, e-mail ou UID"><div class="nx-admin-sub-list">'+(cards||'<div class="nx-admin-empty">Nenhuma conta cadastrada.</div>')+'</div></section><div id="nxMsg"></div>';}
function subsView(d){
  const rows=d.users||[];
  const active=rows.filter(u=>u.status==='ACTIVE').length;
  const trial=rows.filter(u=>u.status==='TRIAL').length;
  const cards=rows.map(u=>{
    const status=String(u.status||'UNKNOWN').toUpperCase();
    const label=status==='ACTIVE'?'ATIVO':status==='TRIAL'?'TESTE':status==='EXPIRED'?'EXPIRADO':status;
    return '<article class="nx-admin-sub-user" data-search="'+esc((u.email+' '+u.name+' '+u.uid+' '+u.plan).toLowerCase())+'">'+
      '<div class="nx-admin-sub-head"><div class="nx-admin-sub-identity"><b>'+esc(u.name||u.email||'Conta sem nome')+'</b><span>'+esc(u.email||'E-mail não informado')+'</span><small>UID: '+esc(u.uid)+'</small></div><span class="nx-admin-status '+esc(status)+'">'+label+'</span></div>'+
      '<div class="nx-admin-sub-meta"><div><small>PLANO</small><b>'+esc(u.plan||'Sem plano')+'</b></div><div><small>VALIDADE</small><b>'+date(u.endsAt)+'</b></div></div>'+
      '<div class="nx-admin-sub-actions"><button class="nx-admin-btn good" data-grant="'+esc(u.uid)+'" data-days="30">30 DIAS</button><button class="nx-admin-btn good" data-grant="'+esc(u.uid)+'" data-days="90">90 DIAS</button><button class="nx-admin-btn good" data-grant="'+esc(u.uid)+'" data-days="365">365 DIAS</button><button class="nx-admin-btn" data-sub="'+esc(u.uid)+'" data-end="'+Number(u.endsAt||0)+'">DATA PERSONALIZADA</button>'+(status==='ACTIVE'?'<button class="nx-admin-btn danger" data-suspend="'+esc(u.uid)+'" data-plan="'+esc(u.plan||'PREMIUM')+'" data-end="'+Number(u.endsAt||0)+'">SUSPENDER ACESSO</button>':'')+'</div></article>';
  }).join('');
  return '<section class="nx-admin-panel nx-admin-subscriptions"><div class="nx-admin-sub-title"><div><h3>Gestão de assinaturas</h3><p class="nx-admin-note">Gerencie a validade e o acesso de cada conta.</p></div><span class="nx-admin-sub-total">'+rows.length+' contas</span></div>'+
    '<div class="nx-admin-sub-summary"><div><b>'+active+'</b><span>Ativas</span></div><div><b>'+trial+'</b><span>Em teste</span></div><div><b>'+Math.max(0,rows.length-active-trial)+'</b><span>Outras</span></div></div>'+
    '<div class="nx-admin-sub-grant"><b>Conceder novo período</b><p>Pesquise a conta abaixo e escolha a duração do acesso. A validade começa após a confirmação.</p></div>'+
    '<input class="nx-admin-search" id="nxSubSearch" placeholder="Buscar por e-mail, nome ou UID">'+
    '<div class="nx-admin-sub-list">'+(cards||'<div class="nx-admin-empty">Nenhuma conta encontrada.</div>')+'</div></section><div id="nxMsg"></div>';
}
function auditView(p){const rows=p.items||[];return '<section class="nx-admin-panel"><h3>Registro de ações administrativas</h3><p class="nx-admin-note">Histórico das alterações realizadas pelo painel, com horário, ação, conta afetada e detalhes.</p><div class="nx-admin-table-wrap"><table class="nx-admin-table"><thead><tr><th>Data</th><th>Ação</th><th>Conta / alvo</th><th>Detalhes</th></tr></thead><tbody>'+rows.map(x=>'<tr><td>'+date(x.at)+'</td><td>'+esc(x.action)+'</td><td>'+esc(x.target)+'</td><td>'+esc(JSON.stringify(x.detail||{}))+'</td></tr>').join('')+'</tbody></table></div>'+(rows.length?'':'<div class="nx-admin-empty">Nenhuma ação registrada.</div>')+'</section>';}
function devicesView(d){const rows=(d.devices||[]).slice().sort((a,b)=>Number(b.lastSeenAt||0)-Number(a.lastSeenAt||0)),users=new Map((d.users||[]).map(u=>[String(u.uid),u]));const cards=rows.map(x=>{const u=users.get(String(x.uid))||{};return '<article class="nx-admin-sub-user nx-admin-device-card"><div class="nx-admin-sub-head"><div class="nx-admin-sub-identity"><b>'+esc(u.name||'Conta NEXUS')+'</b><span>'+esc(u.email||'E-mail não localizado para esta conta')+'</span></div><span class="nx-admin-status">VINCULADO</span></div><div class="nx-admin-sub-meta"><div><small>PRIMEIRO VÍNCULO</small><b>'+date(x.firstBoundAt)+'</b></div><div><small>ÚLTIMA ATIVIDADE</small><b>'+date(x.lastSeenAt)+'</b></div><div><small>ÚLTIMO LOGIN DA CONTA</small><b>'+date(u.lastLoginAt)+'</b></div></div><button class="nx-admin-btn danger nx-admin-revoke" data-revoke="'+esc(x.uid)+'" data-fp="'+esc(x.fingerprint)+'">REVOGAR ESTE DISPOSITIVO</button></article>';}).join('');return '<section class="nx-admin-panel nx-admin-subscriptions"><div class="nx-admin-sub-title"><div><h3>Dispositivos vinculados</h3><p class="nx-admin-note">Cada cartão identifica o aparelho pelo e-mail da conta vinculada. Revogar remove somente aquele vínculo.</p></div><span class="nx-admin-sub-total">'+rows.length+' dispositivos</span></div><input class="nx-admin-search" id="nxDeviceSearch" placeholder="Buscar por nome ou e-mail"><div class="nx-admin-sub-list">'+(cards||'<div class="nx-admin-empty">Nenhum dispositivo vinculado.</div>')+'</div></section><div id="nxMsg"></div>';}
function monitorView(m){const o=m.overview||{},h=m.health||{},eng=h.engines||{},rows=Object.entries(eng).map(([key,v])=>'<tr><td>'+esc(key.replace(':',' • '))+'</td><td><span class="nx-admin-status">'+esc(v.state||'—')+'</span></td><td>'+esc(v.monitored??'—')+'</td><td>'+esc(v.candidates??'—')+'</td><td>'+date(v.lastScanAt)+'</td></tr>').join('');return '<div class="nx-admin-grid">'+card('Cloud',m.cloud?'ONLINE':'OFFLINE')+card('IQ Option',h.iq?'CONECTADO':'DESCONECTADO')+card('Uptime',Math.floor(m.uptime||0)+' s')+card('Versão Cloud',h.version||'—')+card('Contas vinculadas',o.boundAccounts??'—')+card('Limite por conta',o.maxDevicesPerAccount??'—')+'</div><section class="nx-admin-panel"><h3>Motores e mercados</h3><div class="nx-admin-table-wrap"><table class="nx-admin-table"><thead><tr><th>Motor / Mercado</th><th>Estado</th><th>Ativos monitorados</th><th>Candidatos</th><th>Última leitura</th></tr></thead><tbody>'+(rows||'<tr><td colspan="5">Sem dados de motores.</td></tr>')+'</tbody></table></div><p class="nx-admin-note">Leitura em tempo real do endpoint de saúde do Cloud. Não altera operações.</p></section><section class="nx-admin-panel"><h3>Diagnóstico</h3><div class="nx-admin-row"><span>Resposta do Cloud</span><b>'+esc(m.cloud?'OK':'Falha')+'</b></div><div class="nx-admin-row"><span>Verificado em</span><b>'+date(m.checkedAt)+'</b></div><button class="nx-admin-btn" data-refresh>ATUALIZAR</button></section>';}
function noticeView(){return '<section class="nx-admin-panel"><h3>Publicar comunicado</h3><p class="nx-admin-note">O aviso ficará disponível pela API de notificações do aplicativo.</p><form id="nxNotice"><label class="nx-admin-field">Título<input name="title" maxlength="100" required></label><label class="nx-admin-field">Mensagem<input name="message" maxlength="1000" required></label><label class="nx-admin-field">Tipo<select name="kind"><option value="info">Informação</option><option value="success">Atualização</option><option value="warning">Atenção</option></select></label><button class="nx-admin-btn good">PUBLICAR</button></form></section><section class="nx-admin-panel"><h3>Comunicados publicados</h3>'+(notices.length?notices.map(n=>'<div class="nx-admin-row"><div><b>'+esc(n.title)+'</b><div class="nx-admin-muted">'+esc(n.message)+' • '+date(n.createdAt)+'</div></div><button class="nx-admin-btn danger" data-archive="'+esc(n.id)+'">ARQUIVAR</button></div>').join(''):'<div class="nx-admin-empty">Nenhum comunicado publicado.</div>')+'</section><div id="nxMsg"></div>';}
function msg(t,ok){const el=root.querySelector('#nxMsg');if(el){el.className=ok?'nx-admin-ok':'nx-admin-error';el.textContent=t;}}
function bind(el){
el.querySelectorAll('[data-edit]').forEach(b=>b.onclick=async()=>{const u=(data.users||[]).find(x=>x.uid===b.dataset.edit);const name=prompt('Nome da conta:',u?.name||'');if(name===null)return;try{await request('/users/'+encodeURIComponent(u.uid),'PATCH',{name});await reloadTab();}catch(e){msg(e.message)}});
el.querySelectorAll('[data-reset]').forEach(b=>b.onclick=async()=>{const u=(data.users||[]).find(x=>x.uid===b.dataset.reset);if(!confirm('Enviar e-mail de recuperação de senha para '+(u?.email||'esta conta')+'?'))return;try{const r=await request('/users/'+encodeURIComponent(b.dataset.reset)+'/password-reset','POST',{});msg('E-mail de recuperação enviado para '+r.email+'.',true);}catch(e){msg(e.message)}});
el.querySelectorAll('[data-toggle]').forEach(b=>b.onclick=async()=>{if(!confirm((b.dataset.disabled==='true'?'Bloquear':'Desbloquear')+' esta conta?'))return;try{await request('/users/'+encodeURIComponent(b.dataset.toggle),'PATCH',{disabled:b.dataset.disabled==='true'});await reloadTab();}catch(e){msg(e.message)}});
el.querySelectorAll('[data-delete]').forEach(b=>b.onclick=async()=>{if(!confirm('Excluir permanentemente esta conta Firebase? Não é possível desfazer.'))return;try{await request('/users/'+encodeURIComponent(b.dataset.delete),'DELETE');await reloadTab();}catch(e){msg(e.message)}});
el.querySelector('#nxCreate')?.addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.currentTarget);try{await request('/users','POST',{name:f.get('name'),email:f.get('email'),password:f.get('password')});msg('Conta criada.',true);await reloadTab();}catch(x){msg(x.message)}});
el.querySelector('#nxSearch')?.addEventListener('input',e=>el.querySelectorAll('.nx-admin-user-card').forEach(r=>r.hidden=!r.dataset.search.includes(e.target.value.toLowerCase())));
el.querySelector('#nxDeviceSearch')?.addEventListener('input',e=>el.querySelectorAll('.nx-admin-device-card').forEach(r=>r.hidden=!(r.textContent||'').toLowerCase().includes(e.target.value.toLowerCase())));
el.querySelector('#nxSubSearch')?.addEventListener('input',e=>el.querySelectorAll('.nx-admin-sub-user').forEach(r=>r.hidden=!r.dataset.search.includes(e.target.value.toLowerCase())));
el.querySelectorAll('[data-grant]').forEach(b=>b.onclick=async()=>{const days=Number(b.dataset.days),uid=b.dataset.grant;const u=(data.users||[]).find(x=>x.uid===uid);if(![30,90,365].includes(days))return;if(!confirm('Conceder '+days+' dias de acesso Premium para '+(u?.email||uid)+'?'))return;try{await request('/subscriptions/'+encodeURIComponent(uid),'POST',{active:true,plan:'PREMIUM_'+days+'D',days});msg('Acesso de '+days+' dias concedido.',true);await reloadTab();}catch(e){msg(e.message)}});
el.querySelectorAll('[data-sub]').forEach(b=>b.onclick=async()=>{const raw=prompt('Nova validade (AAAA-MM-DD):',b.dataset.end?day(b.dataset.end):day(Date.now()+30*86400000));if(raw===null)return;const dt=new Date(raw+'T23:59:59');if(!Number.isFinite(dt.getTime()))return msg('Data inválida.');const plan=prompt('Nome do plano:','PREMIUM');if(plan===null)return;try{await request('/subscriptions/'+encodeURIComponent(b.dataset.sub),'POST',{active:true,plan,endsAt:dt.getTime()});await reloadTab();}catch(e){msg(e.message)}});
el.querySelectorAll('[data-suspend]').forEach(b=>b.onclick=async()=>{if(!confirm('Suspender o acesso desta conta agora?'))return;try{await request('/subscriptions/'+encodeURIComponent(b.dataset.suspend),'POST',{active:false,plan:b.dataset.plan,endsAt:Number(b.dataset.end||0)});await reloadTab();}catch(e){msg(e.message)}});
el.querySelectorAll('[data-revoke]').forEach(b=>b.onclick=async()=>{if(!confirm('Revogar este dispositivo?'))return;try{await request('/devices/reset','POST',{uid:b.dataset.revoke,fingerprint:b.dataset.fp});await reloadTab();}catch(e){msg(e.message)}});
el.querySelector('#nxNotice')?.addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.currentTarget);try{await request('/notifications','POST',{title:f.get('title'),message:f.get('message'),kind:f.get('kind')});await show('notifications');}catch(x){msg(x.message)}});
el.querySelectorAll('[data-archive]').forEach(b=>b.onclick=async()=>{if(!confirm('Arquivar comunicado?'))return;try{await request('/notifications/'+encodeURIComponent(b.dataset.archive),'DELETE');await show('notifications');}catch(e){msg(e.message)}});
el.querySelector('[data-refresh]')?.addEventListener('click',()=>show('monitoring'));
}
async function reloadTab(){data=await request('/dashboard');await show(active);}
function startAuth(){try{if(!window.firebase?.auth)return false;const auth=window.firebase.auth();if(!auth||typeof auth.onAuthStateChanged!=='function')return false;auth.onAuthStateChanged(async u=>{authUser=u||null;if(!u){hide();return;}if(String(u.email||'').trim().toLowerCase()==='guilhermeferreira2819@gmail.com'){mount();const launch=document.getElementById('nxAdminLaunch');if(launch)launch.hidden=false;}await verify();});return true;}catch(e){return false;}}
if(!startAuth()){const timer=setInterval(()=>{if(startAuth())clearInterval(timer);},500);}
document.addEventListener('keydown',e=>{if(e.key==='Escape')close();});
})();