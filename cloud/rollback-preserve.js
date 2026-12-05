'use strict';
// Before any restored preloader writes state, preserve current JSON files.
const fs=require('fs'),path=require('path');
const root=process.env.DATA_DIR||path.join(__dirname,'data');
// Deduplicate only immutable rollback snapshots; never link live state/history.
try {
 const crypto=require('crypto');
 const groups=new Map();let reclaimed=0,linked=0;
 const roots=['history-recovery-20261020-v1','restore-light-20261007-before-20261019','rollback-20260928-before-20261016'];
 function visit(dir){if(!fs.existsSync(dir))return;for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  const file=path.join(dir,e.name);
  if(e.isDirectory()){visit(file);continue;}
  if(!e.isFile())continue;
  const stat=fs.statSync(file);if(stat.size<65536)continue;
  const hash=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const key=stat.size+':'+hash,original=groups.get(key);
  if(!original){groups.set(key,file);continue;}
  const sourceStat=fs.statSync(original);if(sourceStat.ino===stat.ino)continue;
  // Exact bytes verified before replacing this duplicate pathname atomically.
  const temp=file+'.dedup-link';
  if(fs.existsSync(temp))fs.unlinkSync(temp);
  fs.linkSync(original,temp);
  fs.renameSync(temp,file);
  reclaimed+=stat.size;linked++;
 }}
 for(const dir of roots)visit(path.join(root,dir));
 const disk=fs.statfsSync(root);
 console.log('NEXUS_STORAGE_RECOVERED',JSON.stringify({linked,reclaimedBytes:reclaimed,freeBytes:disk.bavail*disk.bsize}));
}catch(e){console.error('NEXUS_STORAGE_RECOVERY_ERROR',e.code||e.message);}
const backup=path.join(root,'restore-light-20261007-before-20261019');
fs.mkdirSync(root,{recursive:true});
fs.mkdirSync(backup,{recursive:true,mode:0o700});
const marker=path.join(backup,'COMPLETE.json');
if(!fs.existsSync(marker)){
 const files=fs.readdirSync(root,{withFileTypes:true}).filter(e=>e.isFile()&&e.name.endsWith('.json')).map(e=>e.name);
 for(const name of files){
   const dest=path.join(backup,name);
   if(!fs.existsSync(dest))fs.copyFileSync(path.join(root,name),dest,fs.constants.COPYFILE_EXCL);
 }
 fs.writeFileSync(marker,JSON.stringify({createdAt:new Date().toISOString(),target:'f817f9eae6e378b48a0782cdc3599b7bea35f087',files}),{mode:0o600});
}
// Um COMPLETE.json corrompido não pode derrubar a inicialização do serviço.
let info;
try{info=JSON.parse(fs.readFileSync(marker,'utf8'));}catch(e){console.error('NEXUS_ROLLBACK_MARKER_UNREADABLE',e.code||e.message);info=null;}
if(!info||typeof info!=='object')info={target:null,files:[]};
if(!Array.isArray(info.files))info.files=[];
console.log('NEXUS_ROLLBACK_BACKUP_READY',JSON.stringify({target:info.target,files:info.files.length}));
module.exports={targetDate:'2026-10-07',targetCommit:info.target,backupComplete:true,backupFiles:info.files.length};
