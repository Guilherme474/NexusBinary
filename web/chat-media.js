(function(){
  'use strict';
  const LIMITS={image:10*1024*1024,video:50*1024*1024,audio:10*1024*1024};
  function kind(file){
    if(file.type.startsWith('image/'))return 'image';
    if(file.type.startsWith('video/'))return 'video';
    if(file.type.startsWith('audio/'))return 'audio';
    throw new Error('Formato de mídia não suportado.');
  }
  async function compressImage(file){
    if(!file.type.startsWith('image/')||file.type==='image/gif'||file.size<1500000||!window.createImageBitmap)return file;
    let bitmap;try{bitmap=await createImageBitmap(file);}catch(e){return file;}
    const scale=Math.min(1,1920/Math.max(bitmap.width,bitmap.height));
    if(scale===1&&file.size<2500000){bitmap.close&&bitmap.close();return file;}
    const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close&&bitmap.close();
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',0.82));if(!blob)return file;
    const name=file.name.replace(/\\.[^.]+$/,'')+'.webp';return new File([blob],name,{type:'image/webp',lastModified:Date.now()});
  }
  async function upload(file,onProgress){
    if(!firebase.storage)throw new Error('Firebase Storage não está disponível.');
    if(file.size>10*1024*1024&&file.type.startsWith('image/'))throw new Error('A imagem original ultrapassa 10 MB.');
    file=await compressImage(file);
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
      const chunks=[],rec=new MediaRecorder(stream);let cancelled=false;rec.ondataavailable=e=>{if(e.data&&e.data.size)chunks.push(e.data);};
      rec.onstop=()=>{stream.getTracks().forEach(t=>t.stop());if(cancelled)return;const mime=(rec.mimeType||'audio/webm').split(';')[0];const blob=new Blob(chunks,{type:mime});onStop(new File([blob],'nexus-audio.webm',{type:mime}));};
      rec.start();return {stop:()=>{if(rec.state!=='inactive')rec.stop();},cancel:()=>{cancelled=true;if(rec.state!=='inactive')rec.stop();chunks.length=0;stream.getTracks().forEach(t=>t.stop());}};
    });
  }
  window.NexusChatMedia={upload,record};
})();