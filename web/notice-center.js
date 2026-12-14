(function(){
'use strict';
const API='/web-api/notifications';
let overlay=null,items=[],readIds=new Set(),busy=false,pollTimer=null,lastRefreshAt=0,authUid='';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=v=>{const n=typeof v==='number'?v:(/^\\d+$/.test(String(v||''))?Number(v):Date.parse(String(v||'')));return Number.isFinite(n)&&n>0?new Date(n).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}):'Agora'};
function user(){try{return window.firebase?.auth?.()?.currentUser||null}catch(_){return null}}
async function request(path,method='GET'){
 const u=user();if(!u)throw Error('Faça login no Nexus para consultar os avisos.');
 let lastError=null;
 for(let attempt=0;attempt<3;attempt++){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
  try{
   const token=await u.getIdToken(attempt>0&&lastError?.status===401);
   const r=await fetch(path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Request-Id':(crypto.randomUUID&&crypto.randomUUID())||String(Date.now())},cache:'no-store',signal:controller.signal});
   let data={};try{data=await r.json()}catch(_){}
   if(!r.ok){const error=Error(data.error||('Falha ao carregar avisos ('+r.status+')'));error.status=r.status;throw error}
   return data;
  }catch(e){
   lastError=e.name==='AbortError'?Error('A conexão demorou para responder.'):e;
   if(attempt===2||(e?.status&&e.status<500&&e.status!==401))throw lastError;
   await new Promise(resolve=>setTimeout(resolve,400*(attempt+1)));
  }finally{clearTimeout(timer)}
 }
 throw lastError||Error('Falha ao carregar avisos.');
}
function style(){
 if(document.getElementById('nexusNoticeCenterStyle'))return;
 const s=document.createElement('style');s.id='nexusNoticeCenterStyle';
 s.textContent=`
 #nexusNoticeOverlay{position:fixed;inset:0;z-index:99990;display:none;background:rgba(0,0,0,.78);backdrop-filter:blur(9px);padding:calc(16px + env(safe-area-inset-top)) 14px calc(18px + env(safe-area-inset-bottom));color:var(--text,#fff)}
 #nexusNoticeOverlay.open{display:flex;align-items:flex-start;justify-content:center}
 .nexus-notice-panel{width:min(100%,560px);max-height:100%;overflow:auto;background:var(--panel,#050b08);border:1px solid var(--green,#00e676);border-radius:18px;padding:13px;box-shadow:0 20px 70px #0009}
 .nexus-notice-head{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px}
 .nexus-notice-head h2{font-size:15px;margin:0;letter-spacing:.035em;color:#fff}
 .nexus-notice-head small{display:block;color:#fff;margin-top:3px;font-size:11px;opacity:.82}
 .nexus-notice-close{border:1px solid var(--line,#17452e);background:transparent;color:var(--text,#fff);border-radius:10px;padding:8px 11px;font-weight:800}
 .nexus-notice-list{display:grid;gap:9px}
 .nexus-notice-item{border:1px solid var(--line,#17452e);background:var(--panel2,#020705);border-radius:13px;padding:12px}
 .nexus-notice-item.unread{border-color:var(--green,#00e676);box-shadow:inset 3px 0 0 var(--green,#00e676)}
 .nexus-notice-item h3{margin:0 0 5px;font-size:12px;color:#fff}
 .nexus-notice-item p{margin:0;color:#fff;opacity:.94;font-size:11px;line-height:1.45;white-space:pre-wrap}
 .nexus-notice-item time{display:block;margin-top:7px;color:#c4ccc7;font-size:9px}
 .nexus-notice-empty,.nexus-notice-error{padding:18px 8px;text-align:center;color:#fff;font-size:11px;line-height:1.4}
 #nexusResultToast{position:fixed;z-index:100000;top:calc(12px + env(safe-area-inset-top));left:50%;width:min(92vw,440px);transform:translate(-50%,-18px);opacity:0;pointer-events:none;transition:opacity .22s ease,transform .22s ease;background:#07110b;border:1px solid #00e676;border-radius:15px;padding:13px 15px;box-shadow:0 14px 44px #000b;color:#fff;display:flex;align-items:flex-start;gap:11px}
 #nexusResultToast.show{opacity:1;transform:translate(-50%,0);pointer-events:auto}
 #nexusResultToast.loss{border-color:#ff5364}
 #nexusResultToast .nexus-result-icon{width:30px;height:30px;flex:0 0 30px;border-radius:50%;display:grid;place-items:center;background:rgba(0,230,118,.15);color:#00e676;font-weight:950;font-size:15px}
 #nexusResultToast.loss .nexus-result-icon{background:rgba(255,83,100,.15);color:#ff5364}
 #nexusResultToast .nexus-result-copy{min-width:0;flex:1}
 #nexusResultToast strong{display:block;color:#fff;font-size:13px;line-height:1.3;letter-spacing:.04em}
 #nexusResultToast p{margin:4px 0 0;color:#fff;font-size:11px;line-height:1.4;overflow-wrap:anywhere}
 #nexusResultToast button{border:0;background:transparent;color:#fff;opacity:.75;font-size:18px;line-height:1;padding:0 0 5px 8px}
 @media(prefers-reduced-motion:reduce){#nexusResultToast{transition:none}}
 #bellBtn{position:relative}
 #bellBtn .dot{display:none!important}
 #bellBtn .nexus-notice-count{position:absolute;top:-5px;right:-5px;min-width:17px;height:17px;padding:0 4px;border-radius:99px;background:#f0445e;color:#fff;border:2px solid var(--bg,#000);font:800 9px/13px system-ui;text-align:center;display:none}
 #bellBtn .nexus-notice-count.show{display:block}
 `;
 document.head.appendChild(s);
}
function ensure(){
 if(overlay)return overlay;
 style();overlay=document.createElement('div');overlay.id='nexusNoticeOverlay';overlay.innerHTML='<section class="nexus-notice-panel" role="dialog" aria-modal="true" aria-label="Central de avisos"><header class="nexus-notice-head"><div><h2>CENTRAL DE AVISOS</h2><small id="nexusNoticeSub">Comunicados oficiais do NEXUS</small></div><button type="button" class="nexus-notice-close" id="nexusNoticeClose">FECHAR ✕</button></header><div class="nexus-notice-list" id="nexusNoticeList"><div class="nexus-notice-empty">Carregando avisos…</div></div></section>';
 document.body.appendChild(overlay);
 overlay.addEventListener('click',e=>{if(e.target===overlay)close()});
 overlay.querySelector('#nexusNoticeClose').onclick=close;
 const bell=document.getElementById('bellBtn');
 if(bell&&!bell.querySelector('.nexus-notice-count')){const b=document.createElement('span');b.className='nexus-notice-count';b.setAttribute('aria-live','polite');bell.appendChild(b)}
 return overlay;
}
function badge(count){
 const el=document.querySelector('#bellBtn .nexus-notice-count');if(!el)return;
 const n=Math.max(0,Number(count)||0);el.textContent=n>99?'99+':String(n);el.classList.toggle('show',n>0);
 const dot=document.querySelector('#bellBtn .dot');if(dot)dot.style.display='none';
}
function render(error){
 const list=overlay?.querySelector('#nexusNoticeList');if(!list)return;
 if(error){list.innerHTML='<div class="nexus-notice-error">'+esc(error)+'<br><button type="button" class="nexus-notice-close" data-notice-retry>TENTAR NOVAMENTE</button></div>';list.querySelector('[data-notice-retry]')?.addEventListener('click',()=>void refresh());return}
 if(!items.length){list.innerHTML='<div class="nexus-notice-empty">Nenhum aviso publicado no momento.</div>';return}
 list.innerHTML=items.map(item=>{
  const unread=!readIds.has(String(item.id));
  return '<article class="nexus-notice-item '+(unread?'unread':'')+'" data-notice="'+esc(item.id)+'"><h3>'+esc(item.title||'Aviso NEXUS')+'</h3><p>'+esc(item.message||'')+'</p><time>'+esc(date(item.createdAt))+(unread?' • NÃO LIDO':' • LIDO')+'</time>'+(unread?'<button type="button" class="nexus-notice-mark-read" data-mark-read="'+esc(item.id)+'">MARCAR COMO LIDO</button>':'')+'</article>';
 }).join('');
 list.querySelectorAll('[data-mark-read]').forEach(btn=>btn.addEventListener('click',async e=>{
  e.preventDefault();e.stopPropagation();const id=btn.getAttribute('data-mark-read');if(readIds.has(id))return;btn.disabled=true;
  try{const result=await request(API+'/'+encodeURIComponent(id)+'/read','POST');readIds.add(id);lastRefreshAt=Date.now();badge(result.unreadCount??items.filter(x=>!readIds.has(String(x.id))).length);render()}
  catch(e){btn.disabled=false;render(e.message)}
 }));
}
async function refresh(){
 if(busy)return;const current=user();if(!current)return;busy=true;const requestUid=String(current.uid||'');
 try{
  const data=await request(API);
  if(String(user()?.uid||'')!==requestUid)return;
  items=Array.isArray(data.items)?data.items:[];readIds=new Set(Array.isArray(data.readIds)?data.readIds.map(String):[]);
  badge(data.unreadCount??items.filter(x=>!readIds.has(String(x.id))).length);lastRefreshAt=Date.now();render();
 }catch(e){if(overlay?.classList.contains('open')&&!items.length)render(e.message)}
 finally{busy=false}
}
function startPolling(){
 if(pollTimer)return;
 pollTimer=setInterval(()=>{if(!document.hidden&&user())void refresh()},45000);
}
function open(){
 ensure();overlay.classList.add('open');
 if(items.length)render();else overlay.querySelector('#nexusNoticeList').innerHTML='<div class="nexus-notice-empty">Carregando avisos…</div>';
 if(!lastRefreshAt||Date.now()-lastRefreshAt>45000)void refresh();
 startPolling();
}
function close(){if(overlay)overlay.classList.remove('open')}
let resultToastTimer=null;
function showResultToast(title,body,data={}){
 if(typeof window.NexusBinaryShowResultToast==='function'){
  window.NexusBinaryShowResultToast({...data,body:body||data.body||title});
  return;
 }
 const result=String(data.result||title||'').toUpperCase().includes('LOSS')?'LOSS':'WIN';
 let el=document.getElementById('nexusResultToast');
 if(!el){el=document.createElement('div');el.id='nexusResultToast';el.setAttribute('role','status');el.setAttribute('aria-live','polite');document.body.appendChild(el);}
 el.className=result==='LOSS'?'loss':'';
 const heading=result==='WIN'?'WIN CONFIRMADO':'LOSS CONFIRMADO';
 const detail=String(body||[data.asset,data.direction,data.timeframe].filter(Boolean).join(' • ')||'Resultado confirmado pela corretora.');
 el.innerHTML='<span class="nexus-result-icon">'+(result==='WIN'?'✓':'!')+'</span><div class="nexus-result-copy"><strong>'+esc(heading)+'</strong><p>'+esc(detail)+'</p></div><button type="button" aria-label="Fechar notificação">×</button>';
 el.querySelector('button').onclick=()=>{el.classList.remove('show');if(resultToastTimer)clearTimeout(resultToastTimer)};
 requestAnimationFrame(()=>el.classList.add('show'));
 if(resultToastTimer)clearTimeout(resultToastTimer);
 resultToastTimer=setTimeout(()=>el.classList.remove('show'),8500);
}
window.addEventListener('nexus:radar-result',event=>{
 const detail=event.detail||{};
 showResultToast(detail.title||'Resultado do Radar',detail.body||'',detail.data||{});
});
function init(){
 ensure();const bell=document.getElementById('bellBtn');if(bell)bell.onclick=e=>{e.preventDefault();open()};
 const auth=window.firebase?.auth?.();
 if(auth?.onAuthStateChanged)auth.onAuthStateChanged(u=>{
  const nextUid=String(u?.uid||'');
  if(nextUid!==authUid){authUid=nextUid;items=[];readIds=new Set();lastRefreshAt=0;}
  if(u){void refresh();startPolling()}else{items=[];readIds=new Set();lastRefreshAt=0;badge(0)}
 });
 if(user()){authUid=String(user().uid||'');void refresh();startPolling()}
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&user())void refresh()});

window.NexusNoticeCenter={open,close,refresh,showResultToast};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();