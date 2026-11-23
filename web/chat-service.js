(function(){
  'use strict';
  const CHANNEL='chatChannels/geral';
  let db=null, auth=null, stopMessages=null, stopPresence=null, heartbeat=null, uid=null, oldestDoc=null;
  const memoryQueue=[];
  const queueKey=()=> 'nexus.chat.queue.'+uid;
  function readQueue(){try{return JSON.parse(localStorage.getItem(queueKey())||'[]');}catch(e){return memoryQueue.slice();}}
  function writeQueue(q){try{localStorage.setItem(queueKey(),JSON.stringify(q));}catch(e){memoryQueue.splice(0,memoryQueue.length,...q);}}
  function makeId(){return (crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random().toString(16).slice(2)).replace(/[^a-zA-Z0-9_-]/g,'');}
  async function flushQueue(){if(!uid||!auth?.currentUser||!navigator.onLine)return;const q=readQueue();if(!q.length)return;const left=[];for(const item of q){try{const verifiedAdmin=await isAdmin();await messagesRef().doc(item.id).set(Object.assign({},item.data,{senderIsAdmin:verifiedAdmin,createdAt:serverTime()}));}catch(e){left.push(item);if(e.code!=='unavailable'&&e.code!=='deadline-exceeded'&&e.code!=='network-request-failed')console.warn('NEXUS chat queue:',e.code||e.message);}}writeQueue(left);}
  const serverTime=()=>firebase.firestore.FieldValue.serverTimestamp();
  const channelRef=()=>db.doc(CHANNEL);
  const messagesRef=()=>channelRef().collection('messages');
  const usersRef=()=>db.collection('chatUsers');
  const presenceRef=()=>db.collection('chatPresence');
  function requireReady(){if(!db||!auth||!auth.currentUser)throw new Error('Entre na sua conta NEXUS para usar o chat.');}
  async function ensureUser(user){
    uid=user.uid;
    const ref=usersRef().doc(uid), snap=await ref.get();
    const profile={displayName:(user.displayName||user.email||'Membro NEXUS').slice(0,60),photoURL:user.photoURL||''};
    if(snap.exists&&snap.data().banned===true)throw new Error('Acesso ao chat suspenso.');
    if(!snap.exists)await ref.set(Object.assign(profile,{createdAt:serverTime()}));
    else await ref.set(profile,{merge:true});
    await presenceRef().doc(uid).set({uid,displayName:profile.displayName,online:true,lastHeartbeat:serverTime(),expiresAt:firebase.firestore.Timestamp.fromMillis(Date.now()+75000)},{merge:true});
    if(heartbeat)clearInterval(heartbeat);
    heartbeat=setInterval(()=>presenceRef().doc(uid).set({online:true,lastHeartbeat:serverTime(),expiresAt:firebase.firestore.Timestamp.fromMillis(Date.now()+75000)},{merge:true}).catch(()=>{}),30000);
  }
  function init(){
    if(!window.firebase||!firebase.apps.length)throw new Error('Firebase não inicializado.');
    auth=firebase.auth();db=firebase.firestore();
    return new Promise((resolve,reject)=>{
      const off=auth.onAuthStateChanged(async user=>{
        if(!user){off();stop();resolve(false);return;}
        try{await ensureUser(user);off();flushQueue();resolve(true);}catch(e){off();reject(e);}
      });
    });
  }
  function stop(){
    if(stopMessages){stopMessages();stopMessages=null;}
    if(stopPresence){stopPresence();stopPresence=null;}
    if(heartbeat){clearInterval(heartbeat);heartbeat=null;}
    if(uid)presenceRef().doc(uid).set({online:false,lastHeartbeat:serverTime(),expiresAt:firebase.firestore.Timestamp.fromMillis(Date.now())},{merge:true}).catch(()=>{});
  }
  function subscribeMessages(onData,onError){
    requireReady();
    if(stopMessages)stopMessages();
    stopMessages=messagesRef().orderBy('createdAt','desc').limit(60).onSnapshot(snap=>{
      if(!oldestDoc&&snap.docs.length)oldestDoc=snap.docs[snap.docs.length-1];
      const rows=snap.docs.map(d=>Object.assign({id:d.id},d.data())).reverse();
      onData(rows,snap.size===60);
    },onError||(()=>{}));
    return ()=>{if(stopMessages){stopMessages();stopMessages=null;}};
  }
  async function loadOlder(){requireReady();if(!oldestDoc)return [];const snap=await messagesRef().orderBy('createdAt','desc').startAfter(oldestDoc).limit(60).get();if(snap.docs.length)oldestDoc=snap.docs[snap.docs.length-1];return snap.docs.map(d=>Object.assign({id:d.id},d.data())).reverse();}
  async function setTyping(typing){requireReady();await presenceRef().doc(uid).set({typing:!!typing,typingUntil:firebase.firestore.Timestamp.fromMillis(Date.now()+(typing?6000:0)),lastHeartbeat:serverTime(),expiresAt:firebase.firestore.Timestamp.fromMillis(Date.now()+75000)},{merge:true});}
  function subscribePresence(onData,onError){
    requireReady();
    if(stopPresence)stopPresence();
    stopPresence=presenceRef().where('expiresAt','>',firebase.firestore.Timestamp.now()).onSnapshot(snap=>{
      onData(snap.docs.map(d=>d.data()).filter(x=>x.online!==false));
    },onError||(()=>{}));
    return ()=>{if(stopPresence){stopPresence();stopPresence=null;}};
  }
  async function send(payload){
    requireReady();
    const text=String(payload.text||'').trim();
    if(payload.type==='text'&&(!text||text.length>2000))throw new Error('A mensagem deve ter entre 1 e 2.000 caracteres.');
    const user=auth.currentUser;
    const data={senderIsAdmin:false,senderId:user.uid,senderName:(user.displayName||user.email||'Membro NEXUS').slice(0,60),senderPhoto:user.photoURL||'',type:payload.type||'text',text,replyTo:payload.replyTo||null,media:payload.media||null,reactions:{},pinned:false};
    const id=makeId();
    if(!navigator.onLine){const q=readQueue();q.push({id,data});writeQueue(q.slice(-40));return {id,queued:true};}
    try{data.senderIsAdmin=await isAdmin();await messagesRef().doc(id).set(Object.assign({},data,{createdAt:serverTime()}));return {id,queued:false};}
    catch(e){if(['unavailable','deadline-exceeded','network-request-failed'].includes(e.code)){const q=readQueue();q.push({id,data});writeQueue(q.slice(-40));return {id,queued:true};}throw e;}
  }
  async function react(messageId,emoji){
    requireReady();
    if(!['👍','❤️','🔥','😂','👏'].includes(emoji))throw new Error('Reação inválida.');
    const ref=messagesRef().doc(messageId);
    await db.runTransaction(async tx=>{
      const snap=await tx.get(ref);if(!snap.exists)throw new Error('Mensagem não encontrada.');
      const reactions=snap.data().reactions||{}, users=Array.isArray(reactions[emoji])?reactions[emoji].slice():[];
      const index=users.indexOf(uid);if(index>=0)users.splice(index,1);else users.push(uid);
      reactions[emoji]=users.slice(0,100);tx.update(ref,{reactions});
    });
  }
  async function pin(messageId,pinned){
    requireReady();const ref=messagesRef().doc(messageId);
    await ref.update({pinned:!!pinned,pinnedAt:pinned?serverTime():null});
  }
  async function remove(messageId){requireReady();await messagesRef().doc(messageId).delete();}
  async function ban(userId,banned){
    requireReady();if(!userId||userId===uid)throw new Error('Não é possível aplicar esta ação a esta conta.');
    await usersRef().doc(userId).set({banned:!!banned,moderatedAt:serverTime(),moderatedBy:uid},{merge:true});
  }
  async function checkBanned(){
    requireReady();const snap=await usersRef().doc(uid).get();return !!(snap.exists&&snap.data().banned===true);
  }
  function isAdmin(){
    requireReady();
    return db.collection('admins').doc(uid).get().then(s=>!!(s.exists&&s.data().role==='admin'&&s.data().active===true));
  }
  window.addEventListener('online',flushQueue);
  window.NexusChatService={init,stop,subscribeMessages,subscribePresence,loadOlder,setTyping,send,react,pin,remove,ban,checkBanned,isAdmin,flushQueue,get uid(){return uid;}};
})();