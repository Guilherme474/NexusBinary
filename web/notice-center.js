(function(){
'use strict';
const bell=document.getElementById('bellBtn');
if(!bell)return;
let authUser=null,items=[],readIds=new Set(),unreadCount=0,loading=false,loadPromise=null,opened=false;
const escText=value=>String(value??'');
function styles(){
  if(document.getElementById('nxNoticeCenterStyle'))return;
  const style=document.createElement('style');style.id='nxNoticeCenterStyle';
  style.textContent=[
    '#bellBtn{position:relative}',
    '#bellBtn .dot{display:none!important}',
    '.nx-notice-badge{position:absolute;top:-5px;right:-5px;min-width:18px;height:18px;padding:0 5px;display:flex;align-items:center;justify-content:center;border-radius:999px;background:#e53955;color:#fff;border:2px solid var(--bg,#05070d);font:800 10px/1 system-ui;box-sizing:border-box;box-shadow:0 2px 8px rgba(229,57,85,.35)}',
    '.nx-notice-badge[hidden]{display:none!important}',
    '.nx-notice-layer{position:fixed;inset:0;z-index:100000;display:none}',
    '.nx-notice-layer.open{display:block}',
    '.nx-notice-backdrop{position:absolute;inset:0;background:rgba(2,6,14,.24)}',
    '.nx-notice-panel{position:absolute;top:calc(env(safe-area-inset-top) + 66px);right:14px;width:min(420px,calc(100vw - 28px));max-height:min(72vh,640px);display:flex;flex-direction:column;overflow:hidden;background:var(--panel,#101722);color:var(--text,#f4f7fb);border:1px solid var(--line,rgba(255,255,255,.12));border-radius:18px;box-shadow:0 18px 60px rgba(0,0,0,.35)}',
    '.nx-notice-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px;border-bottom:1px solid var(--line,rgba(255,255,255,.12))}',
    '.nx-notice-head strong{display:block;font-size:13px;letter-spacing:.08em}',
    '.nx-notice-head small{display:block;margin-top:4px;color:var(--muted,#91a0b5);font-size:11px}',
    '.nx-notice-close{border:1px solid var(--line,rgba(255,255,255,.12));background:transparent;color:var(--text,#f4f7fb);border-radius:9px;width:32px;height:32px;font-size:18px;cursor:pointer}',
    '.nx-notice-mark-all{border:1px solid var(--green,#21c987);background:rgba(33,201,135,.1);color:var(--text,#fff);border-radius:8px;padding:7px 9px;font-size:10px;font-weight:800;cursor:pointer;white-space:nowrap}',
    '.nx-notice-mark-all:disabled{opacity:.55;cursor:wait}',
    '.nx-notice-mark-all[hidden]{display:none!important}',
    '.nx-notice-list{padding:10px;overflow:auto;overscroll-behavior:contain}',
    '.nx-notice-item{display:block;width:100%;text-align:left;padding:13px;margin:0 0 8px;border:1px solid var(--line,rgba(255,255,255,.12));border-radius:13px;background:var(--panel2,rgba(255,255,255,.035));color:var(--text,#f4f7fb);cursor:pointer}',
    '.nx-notice-item.unread{border-color:color-mix(in srgb,var(--green,#21c987) 55%,var(--line,rgba(255,255,255,.12)));background:color-mix(in srgb,var(--green,#21c987) 7%,var(--panel2,rgba(255,255,255,.035)))}',
    '.nx-notice-item:disabled{cursor:default;opacity:.78}',
    '.nx-notice-mark{display:inline-flex;align-items:center;justify-content:center;margin-top:12px;padding:8px 12px;border:1px solid var(--green,#21c987);border-radius:8px;background:rgba(33,201,135,.12);color:#fff;font-size:11px;font-weight:800;cursor:pointer}',
    '.nx-notice-mark:disabled{opacity:.65;cursor:wait}',
    '.nx-notice-item-top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}',
    '.nx-notice-kind{font-size:9px;font-weight:900;letter-spacing:.08em;text-transform:uppercase;padding:4px 7px;border-radius:999px;background:rgba(125,145,170,.13);color:var(--muted,#91a0b5)}',
    '.nx-notice-kind.success{color:var(--green,#21c987);background:rgba(33,201,135,.12)}',
    '.nx-notice-kind.warning{color:var(--red,#e85a70);background:rgba(232,90,112,.12)}',
    '.nx-notice-date{font-size:10px;color:var(--muted,#91a0b5)}',
    '.nx-notice-title{display:block;font-size:13px;font-weight:850;margin-bottom:6px;color:#fff}',
    '.nx-notice-message{display:block;font-size:12px;line-height:1.55;color:#fff;white-space:pre-wrap;overflow-wrap:anywhere}',
    '.nx-notice-kind.success,.nx-notice-kind.warning{color:#fff}',
    '.nx-notice-read{display:block;margin-top:9px;font-size:9px;font-weight:800;letter-spacing:.08em;color:#fff}',
    '.nx-notice-empty,.nx-notice-error{padding:28px 14px;text-align:center;color:var(--muted,#91a0b5);font-size:12px;line-height:1.5}',
    '@media(max-width:560px){.nx-notice-panel{top:0;right:0;bottom:0;width:100%;max-height:none;border-radius:0;border:0;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}.nx-notice-backdrop{background:rgba(2,6,14,.45)}}'
  ].join('');
  document.head.appendChild(style);
}
function mount(){
  styles();
  let badge=bell.querySelector('.nx-notice-badge');
  if(!badge){badge=document.createElement('span');badge.className='nx-notice-badge';badge.setAttribute('aria-hidden','true');bell.appendChild(badge);}
  let layer=document.getElementById('nxNoticeCenter');
  if(!layer){
    layer=document.createElement('div');layer.className='nx-notice-layer';layer.id='nxNoticeCenter';
    layer.innerHTML='<div class="nx-notice-backdrop" data-notice-close></div><section class="nx-notice-panel" role="dialog" aria-modal="true" aria-labelledby="nxNoticeTitle"><header class="nx-notice-head"><div><strong id="nxNoticeTitle">CENTRAL DE AVISOS</strong><small>Comunicados oficiais do NEXUS</small></div><div style="display:flex;align-items:center;gap:7px"><button type="button" class="nx-notice-mark-all" data-notice-mark-all>MARCAR TODOS COMO LIDOS</button><button type="button" class="nx-notice-close" aria-label="Fechar" data-notice-close>×</button></div></header><div class="nx-notice-list" id="nxNoticeList"><div class="nx-notice-empty">Carregando comunicados…</div></div></section>';
    document.body.appendChild(layer);
    layer.addEventListener('click',event=>{if(event.target.closest('[data-notice-close]'))close();if(event.target.closest('[data-notice-mark-all]')){event.preventDefault();void markAllRead();}});
  }
  bell.setAttribute('aria-haspopup','dialog');
  bell.setAttribute('aria-controls','nxNoticeCenter');
  bell.onclick=event=>{event.preventDefault();event.stopPropagation();opened?close():open();};
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&opened)close();});
}
function setCount(value){
  unreadCount=Math.max(0,Number(value)||0);
  const badge=bell.querySelector('.nx-notice-badge');
  if(badge){badge.textContent=unreadCount>99?'99+':String(unreadCount);badge.hidden=unreadCount===0;}
  bell.setAttribute('aria-label',unreadCount?'Notificações, '+unreadCount+' avisos não lidos':'Notificações');
}
async function authHeaders(forceRefresh=false){
  if(!authUser)throw new Error('Faça login novamente para visualizar os avisos.');
  const token=await authUser.getIdToken(forceRefresh);
  return {Authorization:'Bearer '+token,'Content-Type':'application/json'};
}
async function api(path,method='GET',body){
  const requestMethod=String(method||'GET').toUpperCase();
  let lastError=null;
  for(let attempt=0;attempt<3;attempt++){
    try{
      const headers=await authHeaders(attempt>0&&lastError?.status===401);
      if(!['GET','HEAD','OPTIONS'].includes(requestMethod)){
        const requestId=globalThis.crypto?.randomUUID?.()||('nx-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2));
        headers['X-Request-ID']=requestId;
      }
      const response=await fetch(path,{method:requestMethod,headers,body:body?JSON.stringify(body):undefined,cache:'no-store'});
      let payload={};try{payload=await response.json();}catch(_){}
      if(!response.ok){const error=new Error(payload.error||('HTTP '+response.status));error.status=response.status;throw error;}
      return payload;
    }catch(error){
      lastError=error;
      if(attempt===2||(error?.status&&error.status<500&&error.status!==401))throw error;
      await new Promise(resolve=>setTimeout(resolve,350*(attempt+1)));
    }
  }
  throw lastError||new Error('Falha ao carregar comunicados.');
}
function formatDate(value){
  const timestamp=Number(value||0);
  return timestamp?new Date(timestamp).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}):'';
}
function render(){
  const list=document.getElementById('nxNoticeList');if(!list)return;
  const markAll=document.querySelector('[data-notice-mark-all]');if(markAll)markAll.hidden=unreadCount===0;
  list.replaceChildren();
  if(!authUser){const empty=document.createElement('div');empty.className='nx-notice-empty';empty.textContent='Entre na sua conta para visualizar os comunicados.';list.appendChild(empty);return;}
  if(!items.length){const empty=document.createElement('div');empty.className='nx-notice-empty';empty.textContent='Nenhum comunicado no momento.';list.appendChild(empty);return;}
  for(const item of items){
    const id=String(item.id||''),read=readIds.has(id);
    const card=document.createElement('article');card.className='nx-notice-item'+(read?'':' unread');
    const top=document.createElement('span');top.className='nx-notice-item-top';
    const kind=document.createElement('span');kind.className='nx-notice-kind '+String(item.kind||'info');kind.textContent=item.kind==='success'?'Atualização':item.kind==='warning'?'Atenção':'Informação';
    const date=document.createElement('span');date.className='nx-notice-date';date.textContent=formatDate(item.createdAt);
    top.append(kind,date);
    const title=document.createElement('span');title.className='nx-notice-title';title.textContent=escText(item.title);
    const message=document.createElement('span');message.className='nx-notice-message';message.textContent=escText(item.message);
    card.append(top,title,message);
    if(read){const status=document.createElement('span');status.className='nx-notice-read';status.textContent='LIDO';card.appendChild(status);}
    else{
      const action=document.createElement('button');action.type='button';action.className='nx-notice-mark';action.textContent='Marcar como lido';
      action.addEventListener('click',async()=>{action.disabled=true;action.textContent='Salvando…';const saved=await markRead(id);if(!saved){action.disabled=false;action.textContent='Tentar novamente';}});
      card.appendChild(action);
    }
    list.appendChild(card);
  }}
async function load(){
  if(!authUser)return;
  if(loadPromise)return loadPromise;
  loading=true;
  loadPromise=(async()=>{
    try{
      const payload=await api('/web-api/notifications');
      items=Array.isArray(payload.items)?payload.items:[];
      readIds=new Set(Array.isArray(payload.readIds)?payload.readIds.map(String):[]);
      setCount(payload.unreadCount);
      if(opened)render();
    }catch(error){
      if(opened){const list=document.getElementById('nxNoticeList');if(list){list.replaceChildren();const el=document.createElement('div');el.className='nx-notice-error';el.textContent='Não foi possível carregar os comunicados. Toque no sino para tentar novamente.';list.appendChild(el);}}
      setCount(0);
    }finally{loading=false;}
  })();
  try{await loadPromise;}finally{loadPromise=null;}
}
async function markAllRead(){
  const pending=items.filter(item=>{const id=String(item.id||'');return id&&!readIds.has(id);});
  if(!pending.length){setCount(0);render();return;}
  const button=document.querySelector('[data-notice-mark-all]');
  if(button){button.disabled=true;button.textContent='SALVANDO…';}
  let failed=0;
  for(const item of pending){if(!await markRead(String(item.id)))failed++;}
  if(button){button.disabled=false;button.textContent=failed?'TENTAR NOVAMENTE':'TODOS LIDOS';}
  if(failed===0){setCount(0);render();}
}
async function markRead(id){
  if(!id)return false;
  if(readIds.has(id))return true;
  try{
    const payload=await api('/web-api/notifications/'+encodeURIComponent(id)+'/read','POST',{});
    readIds.add(id);setCount(payload.unreadCount);render();
    return true;
  }catch(error){
    console.warn('NEXUS notice mark-read failed:',error?.message||error);
    return false;
  }
}
function open(){
  opened=true;const layer=document.getElementById('nxNoticeCenter');if(layer)layer.classList.add('open');
  bell.setAttribute('aria-expanded','true');render();
  void load();
}
function close(){
  opened=false;const layer=document.getElementById('nxNoticeCenter');if(layer)layer.classList.remove('open');
  bell.setAttribute('aria-expanded','false');
}
function bindAuth(){
  try{
    const auth=window.firebase?.auth?.();if(!auth||typeof auth.onAuthStateChanged!=='function')return false;
    auth.onAuthStateChanged(user=>{authUser=user||null;if(!authUser){items=[];readIds.clear();setCount(0);close();}else void load();});
    return true;
  }catch(_){return false;}
}
mount();
if(!bindAuth()){
  const wait=setInterval(()=>{if(bindAuth())clearInterval(wait);},500);
}
setInterval(()=>{if(document.visibilityState==='visible')void load();},30000);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void load();});
})();