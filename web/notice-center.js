(function(){
'use strict';
const API='/web-api/notifications';
let overlay=null,items=[],readIds=new Set(),busy=false,pollTimer=null;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=v=>{const n=typeof v==='number'?v:(/^\\d+$/.test(String(v||''))?Number(v):Date.parse(String(v||'')));return Number.isFinite(n)&&n>0?new Date(n).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}):'Agora'};
function user(){try{return window.firebase?.auth?.()?.currentUser||null}catch(_){return null}}
async function request(path,method='GET'){
 const u=user();if(!u)throw Error('Faça login no Nexus para consultar os avisos.');
 const token=await u.getIdToken();
 const r=await fetch(path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Request-Id':(crypto.randomUUID&&crypto.randomUUID())||String(Date.now())},cache:'no-store'});
 let data={};try{data=await r.json()}catch(_){}
 if(!r.ok)throw Error(data.error||('Falha ao carregar avisos ('+r.status+')'));
 return data;
}
function style(){
 if(document.getElementById('nexusNoticeCenterStyle'))return;
 const s=document.createElement('style');s.id='nexusNoticeCenterStyle';
 s.textContent=`
 #nexusNoticeOverlay{position:fixed;inset:0;z-index:99990;display:none;background:rgba(0,0,0,.82);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);padding:calc(12px + env(safe-area-inset-top)) 12px calc(14px + env(safe-area-inset-bottom));color:#f4f8f5}
 #nexusNoticeOverlay.open{display:flex;align-items:flex-start;justify-content:center}
 .nexus-notice-panel{width:min(100%,620px);max-height:100%;overflow:auto;overscroll-behavior:contain;background:linear-gradient(155deg,#080e0a 0%,#040705 72%);border:1px solid rgba(0,230,118,.48);border-radius:22px;padding:clamp(15px,3.5vw,22px);box-shadow:0 28px 90px rgba(0,0,0,.72),inset 0 1px 0 rgba(255,255,255,.045)}
 .nexus-notice-head{position:sticky;top:calc(-1 * clamp(15px,3.5vw,22px));z-index:2;display:flex;justify-content:space-between;align-items:center;gap:14px;margin:calc(-1 * clamp(15px,3.5vw,22px)) calc(-1 * clamp(15px,3.5vw,22px)) 17px;padding:clamp(15px,3.5vw,22px);background:rgba(6,11,8,.97);border-bottom:1px solid rgba(0,230,118,.13);border-radius:21px 21px 0 0}
 .nexus-notice-head h2{font-size:clamp(15px,4vw,18px);margin:0;font-weight:900;letter-spacing:.055em;color:#f7fbf8}
 .nexus-notice-head small{display:block;color:#9eada4;margin-top:5px;font-size:11px;letter-spacing:.01em}
 .nexus-notice-close{flex:0 0 auto;min-height:40px;border:1px solid rgba(0,230,118,.25);background:rgba(0,230,118,.055);color:#dff9e9;border-radius:12px;padding:0 13px;font:800 10px/1 system-ui;letter-spacing:.07em;cursor:pointer;transition:background .16s,border-color .16s}.nexus-notice-close:active{background:rgba(0,230,118,.13);border-color:#00e676}
 .nexus-notice-list{display:grid;gap:11px}
 .nexus-notice-item{position:relative;min-width:0;border:1px solid rgba(255,255,255,.085);background:linear-gradient(145deg,rgba(255,255,255,.035),rgba(255,255,255,.012));border-radius:16px;padding:15px 15px 13px;transition:border-color .18s,background .18s}
 .nexus-notice-item.unread{border-color:rgba(0,230,118,.52);background:linear-gradient(145deg,rgba(0,230,118,.075),rgba(255,255,255,.012));box-shadow:inset 3px 0 0 #00e676,0 8px 24px rgba(0,0,0,.16)}
 .nexus-notice-item h3{margin:0 0 9px;font-size:clamp(13px,3.5vw,15px);font-weight:850;line-height:1.3;letter-spacing:.005em;color:#f5faf7}
 .nexus-notice-item p{margin:0;color:#d5ded8;font-size:clamp(12px,3.2vw,13px);line-height:1.58;white-space:pre-wrap;overflow-wrap:anywhere}
 .nexus-notice-item time{display:flex;align-items:center;gap:7px;margin-top:13px;padding-top:10px;border-top:1px solid rgba(255,255,255,.065);color:#829188;font-size:10px;font-weight:650;letter-spacing:.015em}.nexus-notice-item time:before{content:'';width:5px;height:5px;border-radius:50%;background:#617168;flex:0 0 auto}.nexus-notice-item.unread time:before{background:#00e676;box-shadow:0 0 9px rgba(0,230,118,.65)}
 .nexus-notice-empty,.nexus-notice-error{padding:28px 14px;text-align:center;color:#9eada4;font-size:12px;line-height:1.55;border:1px dashed rgba(255,255,255,.12);border-radius:15px;background:rgba(255,255,255,.015)}
 .nexus-notice-mark-read{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:34px;margin-top:12px;padding:0 12px;border:1px solid rgba(0,230,118,.3);border-radius:10px;background:rgba(0,230,118,.09);color:#9af0bd;font:800 10px/1 system-ui;letter-spacing:.035em;cursor:pointer;transition:background .16s,border-color .16s,transform .16s}.nexus-notice-mark-read:before{content:'✓';font-size:12px}.nexus-notice-mark-read:active{transform:scale(.98);background:rgba(0,230,118,.16)}.nexus-notice-mark-read:disabled{opacity:.5;cursor:wait}
 @media(max-width:380px){.nexus-notice-panel{border-radius:18px}.nexus-notice-head{align-items:flex-start}.nexus-notice-close{min-height:36px;padding:0 10px}.nexus-notice-item{padding:13px}}

 .nexus-notice-panel{width:min(100%,560px);padding:0;overflow:auto;border:1px solid rgba(0,230,118,.28);border-radius:24px;background:radial-gradient(ellipse at 8% 0%,rgba(0,230,118,.09),transparent 36%),linear-gradient(160deg,#090f0b 0%,#050806 66%);box-shadow:0 32px 100px rgba(0,0,0,.78),0 0 0 1px rgba(255,255,255,.025),inset 0 1px 0 rgba(255,255,255,.05)}
 .nexus-notice-head{position:relative;top:auto;margin:0;padding:22px 20px 18px;background:transparent;border:0;border-radius:0;align-items:center}
 .nexus-notice-brand{display:flex;align-items:center;gap:12px;min-width:0}
 .nexus-notice-mark{width:42px;height:42px;display:grid;place-items:center;flex:0 0 42px;border:1px solid rgba(0,230,118,.3);border-radius:14px;background:linear-gradient(145deg,rgba(0,230,118,.17),rgba(0,230,118,.035));color:#00e676;font-size:22px;box-shadow:inset 0 1px 0 rgba(255,255,255,.06)}
 .nexus-notice-eyebrow{margin-bottom:5px;color:#00d970;font:800 9px/1 system-ui;letter-spacing:.17em}
 .nexus-notice-head h2{font-size:clamp(14px,3.8vw,17px);letter-spacing:.075em}
 .nexus-notice-head small{font-size:11px;color:#89988f}
 .nexus-notice-close{display:flex;align-items:center;gap:7px;min-height:36px;padding:0 11px;border-radius:11px;background:rgba(255,255,255,.025);border-color:rgba(255,255,255,.11);color:#b9c7bf;font-size:9px}
 .nexus-notice-close b{font-size:19px;line-height:0;font-weight:400}
 .nexus-notice-summary{display:flex;align-items:center;gap:8px;margin:0 20px 17px;padding:11px 13px;border:1px solid rgba(255,255,255,.065);border-radius:12px;background:rgba(255,255,255,.025);color:#829188;font:750 9px/1 system-ui;letter-spacing:.08em}
 .nexus-notice-summary b{color:#e8f1eb;font-size:12px;letter-spacing:0}
 .nexus-notice-summary i{height:14px;width:1px;background:rgba(255,255,255,.12);margin:0 4px}
 .nexus-notice-summary .nexus-notice-unread-count{color:#00e676}
 .nexus-notice-list{padding:0 20px 16px;gap:10px}
 .nexus-notice-item{padding:15px 15px 12px;border-radius:15px;background:rgba(255,255,255,.025);border-color:rgba(255,255,255,.075)}
 .nexus-notice-item.unread{border-color:rgba(0,230,118,.35);background:linear-gradient(110deg,rgba(0,230,118,.075),rgba(255,255,255,.018));box-shadow:inset 3px 0 0 #00e676}
 .nexus-notice-item-top{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
 .nexus-notice-kind{color:#91a198;font:800 9px/1 system-ui;letter-spacing:.12em;text-transform:uppercase}
 .nexus-notice-state{display:inline-flex;align-items:center;gap:5px;padding:5px 8px;border-radius:99px;background:rgba(255,255,255,.055);color:#8c9a92;font:800 8px/1 system-ui;letter-spacing:.07em;white-space:nowrap}
 .nexus-notice-state:before{content:'';width:5px;height:5px;border-radius:50%;background:#718078}
 .nexus-notice-item.unread .nexus-notice-state{background:rgba(0,230,118,.1);color:#7ee8a8}
 .nexus-notice-item.unread .nexus-notice-state:before{background:#00e676;box-shadow:0 0 8px rgba(0,230,118,.7)}
 .nexus-notice-item h3{font-size:14px;margin:0 0 7px}
 .nexus-notice-item p{font-size:12px;line-height:1.58;color:#c7d2cb}
 .nexus-notice-item time{margin-top:12px;padding-top:9px;font-size:9px;color:#7d8b83}
 .nexus-notice-item time:before{display:none}
 .nexus-notice-mark-read{min-height:31px;margin-top:10px;padding:0 11px;font-size:9px}
 .nexus-notice-footer{display:flex;align-items:center;gap:8px;margin:0 20px;padding:13px 0 17px;border-top:1px solid rgba(255,255,255,.06);color:#728078;font:600 9px/1.4 system-ui;letter-spacing:.015em}
 .nexus-notice-footer-dot{width:6px;height:6px;border-radius:50%;background:#00e676;box-shadow:0 0 8px rgba(0,230,118,.55)}
 .nexus-notice-empty,.nexus-notice-error{margin:0 20px 16px;padding:24px 14px}
 @media(max-width:380px){.nexus-notice-head{padding:17px 15px 15px}.nexus-notice-summary{margin:0 15px 13px}.nexus-notice-list{padding:0 15px 13px}.nexus-notice-footer{margin:0 15px}.nexus-notice-close{gap:4px;padding:0 8px}.nexus-notice-mark{width:38px;height:38px;flex-basis:38px}}

 @media(prefers-reduced-motion:reduce){.nexus-notice-close,.nexus-notice-mark-read{transition:none}}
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
 #bellBtn .nexus-notice-count{position:absolute;top:-5px;right:-5px;min-width:17px;height:17px;padding:0 4px;border-radius:99px;background:#f0445e;color:#fff;border:2px solid var(--bg,#000);font:800 9px/13px system-ui;text-align:center;display:none}
 #bellBtn .nexus-notice-count.show{display:block}
 `;
 document.head.appendChild(s);
}
function ensure(){
 if(overlay)return overlay;
 style();overlay=document.createElement('div');overlay.id='nexusNoticeOverlay';overlay.innerHTML='<section class="nexus-notice-panel" role="dialog" aria-modal="true" aria-label="Central de avisos"><header class="nexus-notice-head"><div class="nexus-notice-brand"><span class="nexus-notice-mark" aria-hidden="true">✦</span><div><div class="nexus-notice-eyebrow">NEXUS • COMUNICAÇÃO</div><h2>CENTRAL DE AVISOS</h2><small id="nexusNoticeSub">Comunicados oficiais da plataforma</small></div></div><button type="button" class="nexus-notice-close" id="nexusNoticeClose" aria-label="Fechar central de avisos"><span>FECHAR</span><b aria-hidden="true">×</b></button></header><div class="nexus-notice-summary" id="nexusNoticeSummary"><span>COMUNICADOS</span><b id="nexusNoticeTotal">0</b><i></i><span>NÃO LIDOS</span><b class="nexus-notice-unread-count" id="nexusNoticeUnread">0</b></div><div class="nexus-notice-list" id="nexusNoticeList" aria-live="polite"><div class="nexus-notice-empty">Carregando avisos…</div></div><footer class="nexus-notice-footer"><span class="nexus-notice-footer-dot"></span> Você está em dia com as atualizações do NEXUS</footer></section>';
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
 if(error){list.innerHTML='<div class="nexus-notice-error">'+esc(error)+'</div>';return}
 const total=overlay.querySelector('#nexusNoticeTotal'),unreadCount=overlay.querySelector('#nexusNoticeUnread');if(total)total.textContent=String(items.length);if(unreadCount)unreadCount.textContent=String(items.filter(x=>!readIds.has(String(x.id))).length);
 if(!items.length){list.innerHTML='<div class="nexus-notice-empty">Nenhum comunicado publicado no momento.</div>';return}
 list.innerHTML=items.map(item=>{
  const unread=!readIds.has(String(item.id));
  return '<article class="nexus-notice-item '+(unread?'unread':'')+'" data-notice="'+esc(item.id)+'"><div class="nexus-notice-item-top"><span class="nexus-notice-kind">COMUNICADO OFICIAL</span><span class="nexus-notice-state">'+(unread?'NOVO':'LIDO')+'</span></div><h3>'+esc(item.title||'Aviso NEXUS')+'</h3><p>'+esc(item.message||'')+'</p><time>'+esc(date(item.createdAt))+'</time>'+(unread?'<button type="button" class="nexus-notice-mark-read" data-mark-read="'+esc(item.id)+'">Marcar como lido</button>':'')+'</article>';
 }).join('');
 list.querySelectorAll('[data-mark-read]').forEach(btn=>btn.addEventListener('click',async e=>{
  e.preventDefault();e.stopPropagation();const id=btn.getAttribute('data-mark-read');if(readIds.has(id))return;btn.disabled=true;
  try{const result=await request(API+'/'+encodeURIComponent(id)+'/read','POST');readIds.add(id);badge(result.unreadCount??items.filter(x=>!readIds.has(String(x.id))).length);render()}
  catch(e){btn.disabled=false;render(e.message)}
 }));
}
async function refresh(){
 if(busy)return;busy=true;
 try{const data=await request(API);items=Array.isArray(data.items)?data.items:[];readIds=new Set(Array.isArray(data.readIds)?data.readIds.map(String):[]);badge(data.unreadCount??items.filter(x=>!readIds.has(String(x.id))).length);render()}
 catch(e){badge(0);if(overlay?.classList.contains('open'))render(e.message)}
 finally{busy=false}
}
function open(){ensure();overlay.classList.add('open');render();void refresh();if(pollTimer)clearInterval(pollTimer);pollTimer=setInterval(()=>{if(overlay?.classList.contains('open'))void refresh()},30000)}
function close(){if(overlay)overlay.classList.remove('open');if(pollTimer){clearInterval(pollTimer);pollTimer=null}}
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
 const auth=window.firebase?.auth?.();if(auth?.onAuthStateChanged)auth.onAuthStateChanged(u=>{if(u)void refresh();else badge(0)});
 if(user())void refresh();
}
window.NexusNoticeCenter={open,close,refresh,showResultToast};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();