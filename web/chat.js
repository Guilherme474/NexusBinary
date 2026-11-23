(function(){
  'use strict';
  const $=id=>document.getElementById(id);
  const root=$('chatView');if(!root)return;
  const list=$('chatMessages'),form=$('chatForm'),input=$('chatInput'),status=$('chatConnection'),count=$('chatMemberCount');
  let active=false,admin=false,reply=null,recorder=null,unsubscribe=null,rows=[],typingTimer=null;
  const esc=s=>String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function safeMediaUrl(value){try{const u=new URL(String(value||''));return u.protocol==='https:'&&u.hostname==='firebasestorage.googleapis.com'&&u.pathname.startsWith('/v0/b/nexus-binary.firebasestorage.app/o/chat%2Fgeral%2F')?u.href:'';}catch(e){return '';}}
  const time=v=>{const d=v&&v.toDate?v.toDate():v?new Date(v):null;return d&&!isNaN(d)?d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}):'…';};
  function toast(s){const el=$('toast');if(el){el.textContent=s;el.classList.add('show');setTimeout(()=>el.classList.remove('show'),2600);}}
  function scrollBottom(){list.scrollTop=list.scrollHeight;}
  function render(items,hasMore){
    $('chatLoadOlder').hidden=!hasMore;
    const nearBottom=list.scrollHeight-list.scrollTop-list.clientHeight<100;
    rows=items;
    const pinned=items.filter(x=>x.pinned).slice(-1)[0];const pinBar=$('chatPinnedStrip');pinBar.hidden=!pinned;if(pinned)pinBar.textContent='⌖ FIXADA • '+(pinned.senderName||'Membro')+': '+(pinned.text||'Mídia');
    if(!items.length){list.innerHTML='<div class="chat-empty"><b>O Chat Geral está pronto.</b><span>Envie a primeira mensagem da comunidade Nexus.</span></div>';return;}
    list.innerHTML=items.map(m=>{
      const mine=m.senderId===firebase.auth().currentUser?.uid;
      const media=m.media&&m.media.url?m.media:null,mediaUrl=media?safeMediaUrl(media.url):'';
      let mediaHtml='';
      if(media&&mediaUrl){if(media.kind==='image')mediaHtml='<a href="'+esc(mediaUrl)+'" target="_blank" rel="noopener"><img class="chat-media-image" src="'+esc(mediaUrl)+'" alt="'+esc(media.name)+'" loading="lazy"></a>';
      else if(media.kind==='video')mediaHtml='<video class="chat-media-video" controls preload="metadata" src="'+esc(mediaUrl)+'"></video>';
      else if(media.kind==='audio')mediaHtml='<audio class="chat-media-audio" controls preload="metadata" src="'+esc(mediaUrl)+'"></audio>';}
      const replyHtml=m.replyTo?'<div class="chat-reply-preview">Respondendo a '+esc(m.replyTo.senderName||'membro')+': '+esc(m.replyTo.text||'mídia')+'</div>':'';
      const reacts=['👍','❤️','🔥','😂','👏'].map(e=>{const n=(m.reactions&&m.reactions[e]||[]).length;return n?'<button class="chat-reaction" data-react="'+e+'" data-id="'+m.id+'">'+e+' '+n+'</button>':''}).join('');
      const adminBadge=m.senderIsAdmin?'<span class="chat-admin-badge">ADMIN</span>':'';
      const actions='<div class="chat-message-actions"><button data-reply="'+m.id+'" title="Responder">↩</button><button data-react="❤️" data-id="'+m.id+'" title="Curtir">♡</button>'+(admin?(!mine?'<button data-ban="'+m.senderId+'">Banir</button>':'')+'<button data-pin="'+m.id+'" data-pinned="'+(m.pinned?'1':'0')+'">'+(m.pinned?'Desafixar':'Fixar')+'</button><button data-delete="'+m.id+'">Excluir</button>':'')+'</div>';
      return '<article class="chat-message '+(mine?'mine':'')+(m.pinned?' pinned':'')+'" data-message="'+m.id+'"><div class="chat-avatar">'+(m.senderPhoto?'<img src="'+esc(m.senderPhoto)+'" alt="">':esc((m.senderName||'N').trim().charAt(0).toUpperCase()))+'</div><div class="chat-bubble"><div class="chat-author">'+esc(m.senderName||'Membro Nexus')+adminBadge+(m.pinned?'<span class="chat-pin-label">FIXADA</span>':'')+'</div>'+replyHtml+(m.text?'<div class="chat-text">'+esc(m.text).replace(/\n/g,'<br>')+'</div>':'')+mediaHtml+'<div class="chat-meta">'+time(m.createdAt)+'</div>'+actions+'<div class="chat-reactions">'+reacts+'</div></div></article>';
    }).join('');
    if(nearBottom)scrollBottom();
  }
  async function start(){
    if(active)return;
    try{
      await NexusChatService.init();
      if(await NexusChatService.checkBanned()){status.textContent='Acesso ao chat suspenso';input.disabled=true;return;}
      admin=await NexusChatService.isAdmin();
      $('chatAdminInfo').hidden=!admin;
      active=true;status.textContent='CONECTADO AO NEXUS CLOUD';
      unsubscribe=NexusChatService.subscribeMessages(render,()=>{status.textContent='Reconectando…';});
      NexusChatService.subscribePresence(users=>{count.textContent=users.length+' online';const typers=users.filter(x=>x.uid!==NexusChatService.uid&&x.typing&&x.typingUntil&&x.typingUntil.toMillis()>Date.now());$('chatTyping').textContent=typers.length?(typers.length===1?'Alguém está digitando…':typers.length+' pessoas estão digitando…'):'';});
    }catch(e){const banned=String(e.message||'').includes('suspenso');status.textContent=banned?'ACESSO SUSPENSO':'Chat indisponível';input.disabled=banned;toast(e.message||'Não foi possível iniciar o chat.');}
  }
  function setReply(m){
    const row=rows.find(x=>x.id===m);if(!row)return;
    reply={id:m,senderName:row.senderName||'Membro',text:row.text||'Mídia'};
    $('chatReplyText').textContent='Respondendo a '+reply.senderName+': '+reply.text;
    $('chatReplyBar').hidden=false;input.focus();
  }
  function clearReply(){reply=null;$('chatReplyBar').hidden=true;}
  async function sendText(){
    const text=input.value.trim();if(!text)return;
    const value=text;input.value='';input.style.height='auto';
    try{const result=await NexusChatService.send({type:'text',text:value,replyTo:reply});clearReply();if(result.queued)toast('Mensagem salva e será enviada quando a conexão voltar.');scrollBottom();}
    catch(e){input.value=value;toast(e.message||'Falha ao enviar.');}
  }
  async function sendFile(file){
    let uploaded=null;
    try{
      status.textContent='ENVIANDO MÍDIA…';
      const media=uploaded=await NexusChatMedia.upload(file,p=>{$('chatUploadProgress').style.width=Math.round(p*100)+'%';});
      await NexusChatService.send({type:media.kind,text:'',media,replyTo:reply});clearReply();
      $('chatUploadProgress').style.width='0%';status.textContent='CONECTADO AO NEXUS CLOUD';scrollBottom();
    }catch(e){if(uploaded&&uploaded.path&&firebase.storage)firebase.storage().ref(uploaded.path).delete().catch(()=>{});toast(e.message||'Falha no envio da mídia.');$('chatUploadProgress').style.width='0%';status.textContent='CONECTADO AO NEXUS CLOUD';}
  }
  form.addEventListener('submit',e=>{e.preventDefault();sendText();});
  input.addEventListener('input',()=>{input.style.height='auto';input.style.height=Math.min(input.scrollHeight,110)+'px';clearTimeout(typingTimer);typingTimer=setTimeout(()=>NexusChatService.setTyping(input.value.trim().length>0).catch(()=>{}),350);});
  input.addEventListener('blur',()=>{clearTimeout(typingTimer);if(active)NexusChatService.setTyping(false).catch(()=>{});});
  $('chatLoadOlder').addEventListener('click',async()=>{const b=$('chatLoadOlder'),height=list.scrollHeight;b.disabled=true;try{const older=await NexusChatService.loadOlder();render([...older,...rows],older.length===60);list.scrollTop=list.scrollHeight-height;}catch(e){toast('Não foi possível carregar mensagens anteriores.');}finally{b.disabled=false;}});
  $('chatAttach').addEventListener('click',()=>$('chatFile').click());
  $('chatFile').addEventListener('change',e=>{const f=e.target.files&&e.target.files[0];if(f)sendFile(f);e.target.value='';});
  $('chatCancelReply').addEventListener('click',clearReply);
  $('chatRecord').addEventListener('click',async()=>{
    try{
      if(recorder){recorder.stop();recorder=null;$('chatRecord').classList.remove('recording');$('chatRecord').textContent='🎙';return;}
      recorder=await NexusChatMedia.record(file=>{recorder=null;$('chatRecord').classList.remove('recording');$('chatRecord').textContent='🎙';sendFile(file);});
      $('chatRecord').classList.add('recording');$('chatRecord').textContent='■';
    }catch(e){toast(e.message||'Não foi possível gravar áudio.');}
  });
  list.addEventListener('click',async e=>{
    const b=e.target.closest('button');if(!b)return;
    try{
      if(b.dataset.reply)setReply(b.dataset.reply);
      if(b.dataset.react)await NexusChatService.react(b.dataset.id,b.dataset.react);
      if(b.dataset.pin)await NexusChatService.pin(b.dataset.pin,b.dataset.pinned!=='1');
      if(b.dataset.delete&&confirm('Excluir esta mensagem?'))await NexusChatService.remove(b.dataset.delete);
      if(b.dataset.ban&&confirm('Banir este membro do Chat Geral?')){await NexusChatService.ban(b.dataset.ban,true);toast('Acesso ao chat suspenso para este membro.');}
    }catch(err){toast(err.message||'Ação não concluída.');}
  });
  const observer=new MutationObserver(()=>{if(root.classList.contains('active')&&!active)start();else if(!root.classList.contains('active')&&active){active=false;if(unsubscribe)unsubscribe();unsubscribe=null;NexusChatService.stop();status.textContent='Chat pausado';}});
  observer.observe(root,{attributes:true,attributeFilter:['class']});
  firebase.auth().onAuthStateChanged(user=>{if(user&&root.classList.contains('active'))start();else if(!user){active=false;if(unsubscribe)unsubscribe();unsubscribe=null;NexusChatService.stop();status.textContent='Entre na sua conta';}});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&root.classList.contains('active')&&!active)start();});
  window.addEventListener('online',()=>{if(root.classList.contains('active')){active=false;start();}});
  window.addEventListener('pageshow',()=>{if(root.classList.contains('active')){active=false;start();}});
  window.addEventListener('pagehide',()=>{if(recorder){try{recorder.cancel();}catch(e){}}NexusChatService.stop();});
})();