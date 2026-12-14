(function(){
'use strict';
const API='/web-api/admin',OWNERS=['guilhermeferreira2819@gmail.com','eguedesdelatorre@gmail.com'];
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=v=>{const n=Number(v||0);return n?new Date(n).toLocaleString('pt-BR'):'—'};
let authUser=null,root=null,active='overview',cache=null,notices=[],adminReady=false,authValidation=null,renderVersion=0;
const adminData={dashboard:null,audit:null,notifications:null,health:null};
async function req(path,method='GET',body){
 if(!authUser)throw Error('Faça login novamente.');
 const token=await authUser.getIdToken();
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
 try{
  const r=await fetch(API+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Request-Id':(crypto.randomUUID&&crypto.randomUUID())||String(Date.now())},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:controller.signal});
  let p={};try{p=await r.json()}catch(_){}
  if(!r.ok)throw Error(p.error||('HTTP '+r.status));return p;
 }catch(e){if(e.name==='AbortError')throw Error('A Cloud demorou para responder. Tente novamente.');throw e}
 finally{clearTimeout(timer)}
}
async function healthRequest(){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
 try{const r=await fetch('/health',{cache:'no-store',signal:controller.signal});let data={};try{data=await r.json()}catch(_){}if(!r.ok)throw Error('Falha ao consultar Cloud');return data}
 catch(e){if(e.name==='AbortError')throw Error('Tempo limite ao consultar a Cloud.');throw e}
 finally{clearTimeout(timer)}
}
function renderTab(tab,data){
 const el=root?.querySelector('#nxAdminContent');if(!el)return;
 if(tab==='overview')el.innerHTML=overview(data);
 else if(tab==='users')el.innerHTML=users(data);
 else if(tab==='subscriptions')el.innerHTML=subscriptions(data);
 else if(tab==='devices')el.innerHTML=devices(data);
 else if(tab==='monitoring')el.innerHTML=monitor(data);
 else if(tab==='notifications'){notices=data.items||[];el.innerHTML=noticeView()}
 else if(tab==='audit')el.innerHTML=audit(data.items||[]);
 bind(el);
}
async function preload(){
 if(!adminReady||!authUser)return;
 const tasks=[
  req('/dashboard').then(v=>{adminData.dashboard=cache=v}),
  req('/audit?limit=100').then(v=>{adminData.audit=v}),
  req('/notifications').then(v=>{adminData.notifications=v;notices=v.items||[]}),
  healthRequest().then(v=>{adminData.health=v})
 ];
 await Promise.allSettled(tasks);
 if(root?.classList.contains('open')){const tab=active,data=tab==='monitoring'?adminData.health:tab==='notifications'?adminData.notifications:tab==='audit'?adminData.audit:adminData.dashboard;if(data)renderTab(tab,data)}
}
function style(){
 if(document.getElementById('nxAdminStyle'))return;
 const s=document.createElement('style');s.id='nxAdminStyle';
 s.textContent='.nx-admin-overlay{position:fixed;inset:0;z-index:100000;background:var(--bg);color:var(--text);display:none;overflow:auto;padding:env(safe-area-inset-top) 12px calc(24px + env(safe-area-inset-bottom));font:14px system-ui,sans-serif}.nx-admin-overlay.open{display:block}.nx-admin-shell{max-width:1100px;margin:auto}.nx-admin-top{position:sticky;top:0;z-index:3;background:var(--bg);padding:14px 0;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;align-items:center;gap:10px}.nx-admin-top h2{font-size:18px;margin:0}.nx-admin-muted,.nx-admin-note{color:var(--muted);font-size:11px;line-height:1.5}.nx-admin-close,.nx-admin-btn{touch-action:manipulation;pointer-events:auto;position:relative;z-index:5;border:1px solid var(--line);background:var(--panel2);color:var(--text);border-radius:10px;padding:9px 11px;font-weight:800;cursor:pointer}.nx-admin-tabs{display:flex;gap:7px;overflow:auto;padding:12px 0}.nx-admin-tabs button{white-space:nowrap;border:1px solid var(--line);background:var(--panel);color:var(--muted);border-radius:10px;padding:9px 12px}.nx-admin-tabs button.active{color:var(--green);border-color:var(--green)}.nx-admin-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:9px;margin:10px 0 15px}.nx-admin-card,.nx-admin-panel,.nx-admin-user{background:var(--panel);border:1px solid var(--line);border-radius:13px;padding:13px;margin-bottom:10px;min-width:0}.nx-admin-card span{display:block;color:var(--muted);font-size:11px}.nx-admin-card b{display:block;font-size:23px;margin-top:5px}.nx-admin-panel h3{font-size:15px;margin:0 0 10px}.nx-admin-row{display:flex;justify-content:space-between;gap:10px;padding:10px 0;border-top:1px solid var(--line);align-items:center}.nx-admin-row:first-of-type{border-top:0}.nx-admin-status{font-size:10px;border:1px solid var(--line);border-radius:30px;padding:5px 8px;color:var(--muted);white-space:nowrap}.nx-admin-status.ACTIVE{color:var(--green);border-color:var(--green)}.nx-admin-status.EXPIRED,.nx-admin-status.BLOCKED{color:var(--red)}.nx-admin-btn.good{color:var(--green);border-color:var(--green)}.nx-admin-btn.danger{color:var(--red)}.nx-admin-search{box-sizing:border-box;width:100%;padding:10px;border:1px solid var(--line);border-radius:9px;background:var(--panel2);color:var(--text);font:13px system-ui;margin:8px 0 12px}.nx-admin-list{display:grid;gap:8px}.nx-admin-user-head{display:flex;justify-content:space-between;gap:8px;align-items:flex-start}.nx-admin-user b{overflow-wrap:anywhere}.nx-admin-user small{display:block;color:var(--muted);font-size:10px;margin-top:3px;overflow-wrap:anywhere}.nx-admin-actions{display:flex;flex-wrap:wrap;gap:7px;margin-top:10px}.nx-admin-field{display:grid;gap:5px;margin:9px 0;color:var(--muted);font-size:11px}.nx-admin-field input,.nx-admin-field select,.nx-admin-field textarea{box-sizing:border-box;width:100%;padding:10px;border:1px solid var(--line);border-radius:9px;background:var(--panel2);color:var(--text);font:13px system-ui}.nx-admin-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px}.nx-admin-empty{padding:20px;text-align:center;color:var(--muted)}.nx-admin-table-wrap{overflow:auto}.nx-admin-table{width:100%;border-collapse:collapse;min-width:540px;font-size:11px}.nx-admin-table th,.nx-admin-table td{text-align:left;padding:9px;border-bottom:1px solid var(--line)}.nx-admin-table th{color:var(--muted)}.nx-admin-error{color:var(--red);padding:10px 0}.nx-admin-ok{color:var(--green);padding:10px 0}@media(max-width:560px){.nx-admin-tabs button{padding:9px}.nx-admin-card,.nx-admin-panel{padding:11px}}';
 document.head.appendChild(s);
}
function mount(){
 style();let launch=document.getElementById('nxAdminLaunch');
 if(!launch){const cardEl=document.querySelector('.nexus-account-card');if(!cardEl)return;launch=document.createElement('button');launch.id='nxAdminLaunch';launch.type='button';launch.hidden=true;launch.style.cssText='width:100%;min-height:56px;text-align:left;display:flex;justify-content:space-between;align-items:center;border:1px solid rgba(0,230,118,.4);border-radius:13px;padding:12px;background:var(--panel2);color:var(--text);font-weight:800;margin:10px 0';launch.innerHTML='<span>PAINEL ADMINISTRATIVO<small style="display:block;color:var(--muted);font-weight:400">Usuários, assinaturas, dispositivos e avisos</small></span><b style="color:var(--green)">ABRIR →</b>';const logout=cardEl.querySelector('#nexusLogoutBtn');if(logout)cardEl.insertBefore(launch,logout);else cardEl.appendChild(launch);}launch.onclick=open;
 if(!root){root=document.createElement('div');root.id='nxAdminOverlay';root.className='nx-admin-overlay';root.setAttribute('aria-hidden','true');root.innerHTML='<div class="nx-admin-shell"><header class="nx-admin-top"><div><h2>NEXUS • ADMIN</h2><div class="nx-admin-muted" id="nxAdminSubtitle">Verificando acesso…</div></div><button class="nx-admin-close" id="nxAdminClose">FECHAR ✕</button></header><nav class="nx-admin-tabs"><button data-tab="overview">Visão geral</button><button data-tab="users">Usuários</button><button data-tab="subscriptions">Assinaturas</button><button data-tab="devices">Dispositivos</button><button data-tab="monitoring">Monitoramento</button><button data-tab="notifications">Comunicados</button><button data-tab="audit">Auditoria</button></nav><main id="nxAdminContent"></main></div>';document.body.appendChild(root);root.querySelector('#nxAdminClose').addEventListener('click',e=>{e.preventDefault();e.stopPropagation();close()});root.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>show(b.dataset.tab));}
}
function close(){renderVersion++;if(root){root.classList.remove('open');root.setAttribute('aria-hidden','true')}}
function hide(){const l=document.getElementById('nxAdminLaunch');if(l)l.hidden=true;close()}
async function validateAdmin(){
 if(adminReady)return true;
 if(authValidation)return authValidation;
 authValidation=(async()=>{
  if(!authUser)throw Error('Sessão Firebase ainda não está pronta.');
  if(!OWNERS.includes(String(authUser.email||'').trim().toLowerCase()))throw Error('Acesso restrito à conta administradora.');
  await req('/overview');adminReady=true;
  if(root)root.querySelector('#nxAdminSubtitle').textContent='Acesso administrativo autorizado';
  void preload();return true;
 })();
 try{return await authValidation}
 finally{authValidation=null}
}
async function sync(u){
 const current=u||window.firebase?.auth?.()?.currentUser||null;
 const cached=(()=>{try{return JSON.parse(localStorage.getItem('nexusAccessFirebaseAccountV1')||'null')}catch(_){return null}})();
 authUser=current;adminReady=false;authValidation=null;
 Object.keys(adminData).forEach(k=>adminData[k]=null);cache=null;notices=[];
 mount();const l=document.getElementById('nxAdminLaunch');
 const email=String(current?.email||cached?.email||'').trim().toLowerCase();
 if(!OWNERS.includes(email)){hide();return}
 if(l)l.hidden=false;
 if(!current){if(root)root.querySelector('#nxAdminSubtitle').textContent='Aguardando sessão segura…';return}
 try{await validateAdmin()}catch(e){if(root)root.querySelector('#nxAdminSubtitle').textContent='Reconectando ao Cloud…'}
}
async function open(){
 const current=window.firebase?.auth?.()?.currentUser||authUser||null;if(current)authUser=current;
 mount();if(!root)return;
 root.classList.add('open');root.setAttribute('aria-hidden','false');
 if(adminReady){const d=adminData.dashboard;if(d)renderTab('overview',d);else root.querySelector('#nxAdminContent').innerHTML='<div class="nx-admin-empty">Preparando painel administrativo…</div>';if(!d)void show('overview');else void show('overview',true);return}
 root.querySelector('#nxAdminContent').innerHTML='<div class="nx-admin-empty">Conectando ao serviço administrativo…</div>';
 try{await validateAdmin();if(root?.classList.contains('open'))await show('overview')}
 catch(e){if(!root?.classList.contains('open'))return;root.querySelector('#nxAdminSubtitle').textContent='Falha temporária de conexão';root.querySelector('#nxAdminContent').innerHTML='<section class="nx-admin-panel"><h3>Painel temporariamente indisponível</h3><div class="nx-admin-error">'+esc(e.message)+'</div><button class="nx-admin-btn" id="nxAdminRetryOpen">TENTAR NOVAMENTE</button></section>';root.querySelector('#nxAdminRetryOpen')?.addEventListener('click',()=>void open())}
}
function card(label,value){return '<div class="nx-admin-card"><span>'+esc(label)+'</span><b>'+esc(value)+'</b></div>'}
async function show(tab,quiet=false){
 if(!root?.classList.contains('open'))return;
 active=tab;const version=++renderVersion;
 root.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));
 const el=root.querySelector('#nxAdminContent');
 const cached=tab==='monitoring'?adminData.health:tab==='notifications'?adminData.notifications:tab==='audit'?adminData.audit:adminData.dashboard;
 if(cached)renderTab(tab,cached);else if(!quiet)el.innerHTML='<div class="nx-admin-empty">Carregando dados…</div>';
 try{
  let data;
  if(['overview','users','subscriptions','devices'].includes(tab)){data=await req('/dashboard');adminData.dashboard=cache=data}
  else if(tab==='monitoring'){data=await healthRequest();adminData.health=data}
  else if(tab==='notifications'){data=await req('/notifications');adminData.notifications=data;notices=data.items||[]}
  else{data=await req('/audit?limit=100');adminData.audit=data}
  if(version!==renderVersion||!root?.classList.contains('open')||active!==tab)return;
  renderTab(tab,data);
 }catch(e){
  if(version!==renderVersion||!root?.classList.contains('open')||active!==tab)return;
  if(cached){const msg=document.createElement('div');msg.className='nx-admin-note';msg.textContent='Exibindo dados já carregados. Atualização pendente: '+e.message;el.appendChild(msg)}
  else{el.innerHTML='<section class="nx-admin-panel"><div class="nx-admin-error">'+esc(e.message)+'</div><button class="nx-admin-btn" data-retry>TENTAR NOVAMENTE</button></section>';el.querySelector('[data-retry]').onclick=()=>show(tab)}
 }
}
function overview(d){const c=d.counts||{},dev=d.devices||[];return '<div class="nx-admin-grid">'+card('Contas cadastradas',c.total||0)+card('Planos ativos',c.active||0)+card('Em teste / sem plano',c.trial||0)+card('Expirados',c.expired||0)+card('Bloqueados',c.blocked||0)+card('Dispositivos',dev.length)+'</div><section class="nx-admin-panel"><h3>Resumo do NEXUS</h3><div class="nx-admin-row"><span>Dispositivos vinculados</span><b>'+dev.length+'</b></div><p class="nx-admin-note">Dados comerciais do Firebase e Cloud. Este painel não altera motores, sinais ou histórico.</p><div class="nx-admin-actions"><button class="nx-admin-btn good" data-go="monitoring">VER MONITORAMENTO</button><button class="nx-admin-btn" data-go="users">GERENCIAR USUÁRIOS</button></div></section>'}
function users(d){const rows=d.users||[];const html=rows.map(u=>'<article class="nx-admin-user" data-search="'+esc((u.name+' '+u.email+' '+u.uid).toLowerCase())+'"><div class="nx-admin-user-head"><div><b>'+esc(u.name||'Conta sem nome')+'</b><small>'+esc(u.email||'E-mail não informado')+'<br>UID: '+esc(u.uid)+'</small></div><span class="nx-admin-status '+esc(u.status)+'">'+esc(u.status)+'</span></div><div class="nx-admin-row"><span>Plano</span><b>'+esc(u.plan||'Sem plano')+'</b></div><div class="nx-admin-row"><span>Validade</span><b>'+date(u.endsAt)+'</b></div><div class="nx-admin-row"><span>Último acesso</span><b>'+date(u.lastLoginAt)+'</b></div></article>').join('');return '<section class="nx-admin-panel"><h3>Contas cadastradas</h3><p class="nx-admin-note">Consulta de usuários Firebase. Ações destrutivas de conta não foram reativadas sem uma API segura correspondente.</p><input id="nxUserSearch" class="nx-admin-search" placeholder="Buscar nome, e-mail ou UID"><div class="nx-admin-list">'+(html||'<div class="nx-admin-empty">Nenhuma conta retornada.</div>')+'</div></section>'}
function subscriptions(d){const rows=d.users||[];const html=rows.map(u=>'<article class="nx-admin-user" data-search="'+esc((u.name+' '+u.email+' '+u.uid).toLowerCase())+'"><div class="nx-admin-user-head"><div><b>'+esc(u.name||u.email||'Conta NEXUS')+'</b><small>'+esc(u.email)+'<br>UID: '+esc(u.uid)+'</small></div><span class="nx-admin-status '+esc(u.status)+'">'+esc(u.status)+'</span></div><div class="nx-admin-row"><span>Plano atual</span><b>'+esc(u.plan||'Sem plano')+'</b></div><div class="nx-admin-row"><span>Validade</span><b>'+date(u.endsAt)+'</b></div><div class="nx-admin-actions">'+[30,90,365].map(n=>'<button class="nx-admin-btn good" data-grant="'+esc(u.uid)+'" data-days="'+n+'">CONCEDER '+n+' DIAS</button>').join('')+'<button class="nx-admin-btn danger" data-suspend="'+esc(u.uid)+'">SUSPENDER</button></div></article>').join('');return '<section class="nx-admin-panel"><h3>Gestão de assinaturas</h3><p class="nx-admin-note">Conceder acesso Premium por 30, 90 ou 365 dias, ou suspender. A alteração é gravada em subscriptions/{uid}.</p><input id="nxSubSearch" class="nx-admin-search" placeholder="Buscar conta"><div class="nx-admin-list">'+(html||'<div class="nx-admin-empty">Nenhuma conta encontrada.</div>')+'</div><div id="nxAdminMsg"></div></section>'}
function devices(d){const usersMap=new Map((d.users||[]).map(u=>[u.uid,u]));const html=(d.devices||[]).map(x=>{const u=usersMap.get(x.uid)||{};return '<article class="nx-admin-user" data-search="'+esc((u.email+' '+u.name+' '+x.uid).toLowerCase())+'"><div class="nx-admin-user-head"><div><b>'+esc(u.name||'Conta NEXUS')+'</b><small>'+esc(u.email||x.uid)+'</small></div><span class="nx-admin-status">VINCULADO</span></div><div class="nx-admin-row"><span>Primeiro vínculo</span><b>'+date(x.firstBoundAt)+'</b></div><div class="nx-admin-row"><span>Última atividade</span><b>'+date(x.lastSeenAt)+'</b></div><small>Fingerprint: '+esc(x.fingerprint.slice(0,16))+'…</small><div class="nx-admin-actions"><button class="nx-admin-btn danger" data-reset="'+esc(x.uid)+'" data-fp="'+esc(x.fingerprint)+'">REVOGAR DISPOSITIVO</button></div></article>'}).join('');return '<section class="nx-admin-panel"><h3>Dispositivos vinculados</h3><p class="nx-admin-note">Revogação pontual do vínculo, sem excluir a conta.</p><input id="nxDeviceSearch" class="nx-admin-search" placeholder="Buscar conta"><div class="nx-admin-list">'+(html||'<div class="nx-admin-empty">Nenhum dispositivo vinculado.</div>')+'</div><div id="nxAdminMsg"></div></section>'}
function monitor(m){const engines=m.engines||{},rows=Object.entries(engines).map(([k,v])=>'<tr><td>'+esc(k.replace(':',' • '))+'</td><td>'+esc(v.state||'—')+'</td><td>'+esc(v.monitored??'—')+'</td><td>'+esc(v.candidates??'—')+'</td><td>'+date(v.lastScanAt)+'</td></tr>').join('');return '<div class="nx-admin-grid">'+card('Cloud',m.ok?'ONLINE':'OFFLINE')+card('IQ Option',m.iq?'CONECTADO':'DESCONECTADO')+card('Versão',m.version||'—')+card('Uptime',Math.floor(Number(m.uptime||0))+' s')+'</div><section class="nx-admin-panel"><h3>Motores e mercados</h3><div class="nx-admin-table-wrap"><table class="nx-admin-table"><thead><tr><th>Motor</th><th>Estado</th><th>Ativos</th><th>Candidatos</th><th>Última leitura</th></tr></thead><tbody>'+rows+'</tbody></table></div><p class="nx-admin-note">Monitoramento somente leitura. Esta tela não inicia, pausa ou reconfigura motores.</p><button class="nx-admin-btn" data-refresh>ATUALIZAR</button></section>'}
function noticeView(){return '<section class="nx-admin-panel"><h3>Publicar comunicado</h3><form id="nxNotice"><label class="nx-admin-field">Título<input name="title" maxlength="100" required></label><label class="nx-admin-field">Mensagem<textarea name="message" maxlength="1000" rows="3" required></textarea></label><label class="nx-admin-field">Tipo<select name="kind"><option value="info">Informação</option><option value="success">Atualização</option><option value="warning">Atenção</option></select></label><button class="nx-admin-btn good">PUBLICAR</button></form></section><section class="nx-admin-panel"><h3>Comunicados ativos</h3>'+(notices.map(n=>'<div class="nx-admin-row"><div><b>'+esc(n.title)+'</b><small>'+esc(n.message)+'<br>'+date(n.createdAt)+'</small></div><button class="nx-admin-btn danger" data-archive="'+esc(n.id)+'">ARQUIVAR</button></div>').join('')||'<div class="nx-admin-empty">Nenhum comunicado.</div>')+'</section><div id="nxAdminMsg"></div>'}
function audit(rows){return '<section class="nx-admin-panel"><h3>Auditoria administrativa</h3><div class="nx-admin-table-wrap"><table class="nx-admin-table"><thead><tr><th>Data</th><th>Ação</th><th>Alvo</th><th>Detalhes</th></tr></thead><tbody>'+rows.map(x=>'<tr><td>'+date(x.at)+'</td><td>'+esc(x.action)+'</td><td>'+esc(x.target)+'</td><td>'+esc(JSON.stringify(x.detail||{}))+'</td></tr>').join('')+'</tbody></table></div>'+(rows.length?'':'<div class="nx-admin-empty">Nenhuma ação registrada.</div>')+'</section>'}
function message(t,ok){const el=root.querySelector('#nxAdminMsg');if(el){el.className=ok?'nx-admin-ok':'nx-admin-error';el.textContent=t}}
function bind(el){
 el.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
 ['nxUserSearch','nxSubSearch','nxDeviceSearch'].forEach(id=>el.querySelector('#'+id)?.addEventListener('input',e=>el.querySelectorAll('[data-search]').forEach(x=>x.hidden=!x.dataset.search.includes(e.target.value.toLowerCase()))));
 el.querySelectorAll('[data-grant]').forEach(b=>b.onclick=async()=>{const u=(cache.users||[]).find(x=>x.uid===b.dataset.grant),days=Number(b.dataset.days);if(!confirm('Conceder '+days+' dias Premium para '+(u?.email||u?.uid)+'?'))return;try{const endsAt=Math.max(Date.now(),Number(u?.endsAt||0))+days*86400000;await req('/subscriptions/'+encodeURIComponent(u.uid),'PATCH',{active:true,plan:'PREMIUM',endsAt});message('Assinatura atualizada.',true);await show('subscriptions')}catch(e){message(e.message)}});
 el.querySelectorAll('[data-suspend]').forEach(b=>b.onclick=async()=>{const u=(cache.users||[]).find(x=>x.uid===b.dataset.suspend);if(!confirm('Suspender acesso de '+(u?.email||u?.uid)+'?'))return;try{await req('/subscriptions/'+encodeURIComponent(u.uid),'PATCH',{active:false,plan:u?.plan||'PREMIUM',endsAt:0});message('Acesso suspenso.',true);await show('subscriptions')}catch(e){message(e.message)}});
 el.querySelectorAll('[data-reset]').forEach(b=>b.onclick=async()=>{if(!confirm('Revogar somente este dispositivo?'))return;try{await req('/device-proof/reset','POST',{uid:b.dataset.reset,deviceFingerprint:b.dataset.fp});await show('devices')}catch(e){message(e.message)}});
 el.querySelector('#nxNotice')?.addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.currentTarget);try{await req('/notifications','POST',{title:f.get('title'),message:f.get('message'),kind:f.get('kind')});notices=(await req('/notifications')).items||[];await show('notifications')}catch(x){message(x.message)}});
 el.querySelectorAll('[data-archive]').forEach(b=>b.onclick=async()=>{if(!confirm('Arquivar comunicado?'))return;try{await req('/notifications/'+encodeURIComponent(b.dataset.archive),'DELETE');notices=(await req('/notifications')).items||[];await show('notifications')}catch(e){message(e.message)}});
 el.querySelector('[data-refresh]')?.addEventListener('click',()=>show('monitoring'));
}
function start(){try{const a=window.firebase?.auth?.();if(!a?.onAuthStateChanged)return false;a.onAuthStateChanged(u=>{void sync(u)});return true}catch(_){return false}}
function init(){mount();if(!start()){let n=0;const t=setInterval(()=>{if(start()||++n>40)clearInterval(t)},500)}}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
document.addEventListener('keydown',e=>{if(e.key==='Escape')close()});
window.NEXUS_ADMIN_OPEN=open;
})();