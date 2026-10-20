'use strict';
// Before any restored preloader writes state, preserve current JSON files.
const fs=require('fs'),path=require('path');
const root=process.env.DATA_DIR||path.join(__dirname,'data');
// Storage inventory: filenames and sizes only, never file contents.
try {
 const files=[];
 function walk(dir,depth=0){if(depth>5)return;for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory())walk(f,depth+1);else if(e.isFile())files.push({path:path.relative(root,f),bytes:fs.statSync(f).size});}}
 walk(root);
 const disk=fs.statfsSync(root);
 console.log('NEXUS_STORAGE_AUDIT',JSON.stringify({freeBytes:disk.bavail*disk.bsize,totalBytes:disk.blocks*disk.bsize,files:files.sort((a,b)=>b.bytes-a.bytes).slice(0,35)}));
}catch(e){console.error('NEXUS_STORAGE_AUDIT_ERROR',e.code);}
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
const info=JSON.parse(fs.readFileSync(marker,'utf8'));
console.log('NEXUS_ROLLBACK_BACKUP_READY',JSON.stringify({target:info.target,files:info.files.length}));
module.exports={targetDate:'2026-10-07',targetCommit:info.target,backupComplete:true,backupFiles:info.files.length};
