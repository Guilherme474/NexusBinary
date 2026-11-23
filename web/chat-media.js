(function(){
  'use strict';
  const LIMITS={image:10*1024*1024,video:50*1024*1024,audio:10*1024*1024};
  function kind(file){
    if(file.type.startsWith('image/'))return 'image';
    if(file.type.startsWith('video/'))return 'video';
    if(file.type.startsWith('audio/'))return 'audio';
    throw new Error('Formato de mídia não suportado.');
  }
  async function upload(file,onProgress){
    if(!firebase.storage)throw new Error('Firebase Storage não está disponível.');
    const type=kind(file),limit=LIMITS[type];
    if(file.size>limit)throw new Error('Arquivo acima do limite permitido para '+type+'.');
    const allowed={image:['image/jpeg','image/png','image/webp','image/gif'],video:['video/mp4','video/webm','video/quicktime'],audio:['audio/webm','audio/mp4','audio/mpeg','audio/ogg','audio/wav']};
    if(!allowed[type].includes(file.type))throw new Error('Este formato não é aceito.');
    const user=firebase.auth().currentUser;if(!user)throw new Error('Sessão expirada.');
    const id=(crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random().toString(16).slice(2));
    const ext=(file.name.split('.').pop()||'bin').toLowerCase().replace(/[^a-z0-9]/g,'').slice(0,8);
    const path='chat/geral/'+user.uid+'/'+id+'.'+ext;
    const task=firebase.storage().ref(path).put(file,{contentType:file.type,customMetadata:{ownerUid:user.uid}});
    return new Promise((resolve,reject)=>{
      task.on('state_changed',s=>onProgress&&onProgress(s.bytesTransferred/s.totalBytes),reject,async()=>{
        try{const url=await task.snapshot.ref.getDownloadURL();resolve({url,path,name:file.name.slice(0,120),size:file.size,mime:file.type,kind:type});}catch(e){reject(e);}
      });
    });
  }
  function record(onStop){
    if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia||!window.MediaRecorder)throw new Error('Gravação de áudio não é compatível neste navegador.');
    return navigator.mediaDevices.getUserMedia({audio:true}).then(stream=>{
      const chunks=[],rec=new MediaRecorder(stream);rec.ondataavailable=e=>{if(e.data&&e.data.size)chunks.push(e.data);};
      rec.onstop=()=>{stream.getTracks().forEach(t=>t.stop());const mime=(rec.mimeType||'audio/webm').split(';')[0];const blob=new Blob(chunks,{type:mime});onStop(new File([blob],'nexus-audio.webm',{type:mime}));};
      rec.start();return {stop:()=>{if(rec.state!=='inactive')rec.stop();},cancel:()=>{if(rec.state!=='inactive')rec.stop();chunks.length=0;stream.getTracks().forEach(t=>t.stop());}};
    });
  }
  window.NexusChatMedia={upload,record};
})();