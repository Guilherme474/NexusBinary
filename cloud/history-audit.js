// Read-only recovery audit. Back up exact bytes before the application loads state.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const date='2026-10-20',tag='history-recovery-20261020-v1';
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const dir=process.env.DATA_DIR||path.join(__dirname,'data');
const target=path.join(dir,tag),manifestFile=path.join(target,'manifest.json');
function walk(d,prefix=''){return fs.readdirSync(d,{withFileTypes:true}).flatMap(x=>{
  const rel=path.join(prefix,x.name);if(x.name.startsWith('history-recovery-'))return [];
  if(x.isSymbolicLink())return [];
  return x.isDirectory()?walk(path.join(d,x.name),rel):[rel];
});}
let manifest;
if(fs.existsSync(manifestFile)){
  manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
  for(const x of manifest.files)if(hash(fs.readFileSync(path.join(target,x.path)))!==x.sha256)throw Error('Recovery backup mismatch '+x.path);
}else{
  const files=walk(dir).filter(x=>/history|nexus-state|price-action-state|user-preferences/i.test(x));
  const total=files.reduce((n,p)=>n+fs.statSync(path.join(dir,p)).size,0),space=fs.statfsSync(dir);
  if(total+10*1024*1024>Number(space.bavail)*Number(space.bsize))throw Error('Insufficient space for verified history backup');
  fs.mkdirSync(target,{recursive:true});manifest={tag,createdAt:new Date().toISOString(),files:[]};
  for(const p of files){const bytes=fs.readFileSync(path.join(dir,p)),dest=path.join(target,p);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,bytes,{flag:'wx'});const sha256=hash(bytes);if(hash(fs.readFileSync(dest))!==sha256)throw Error('Backup verification failed '+p);manifest.files.push({path:p,size:bytes.length,sha256});}
  fs.writeFileSync(manifestFile,JSON.stringify(manifest,null,2),{flag:'wx'});
}
console.log('HISTORY_RECOVERY_BACKUP '+JSON.stringify({tag,verified:true,files:manifest.files.length,bytes:manifest.files.reduce((n,x)=>n+x.size,0),manifestSha256:hash(fs.readFileSync(manifestFile))}));
const day=r=>{const t=Number(r?.entryAt||r?.direct?.entryAt||r?.createdAt||r?.finalizedAt||0);return t>0?new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t)):'';};
function count(rows){const out={};for(const r of rows){if(day(r)!==date)continue;const key=r.engine==='PRICE_ACTION'||String(r.id).startsWith('PA:')?'PRICE_ACTION':(r.timeframe||r.direct?.timeframe||'M1')+':'+(r.isOtc||String(r.asset).endsWith('-OTC')?'OTC':'REGULAR');const g=out[key]||(out[key]={rows:0,ids:[],results:{}});g.rows++;g.ids.push(r.id);g.results[r.result||r.finalResult||'PENDING']=(g.results[r.result||r.finalResult||'PENDING']||0)+1;}for(const g of Object.values(out)){g.uniqueIds=new Set(g.ids).size;g.idsHash=hash(JSON.stringify(g.ids.sort()));delete g.ids;}return out;}
for(const file of manifest.files){
  try{const raw=JSON.parse(fs.readFileSync(path.join(target,file.path),'utf8')),rows=Array.isArray(raw)?raw:Array.isArray(raw.history)?raw.history:[];
    const counts=count(rows);
    if(Object.keys(counts).length||file.path.includes(date))console.log('HISTORY_RECOVERY_FILE '+JSON.stringify({path:file.path,size:file.size,sha256:file.sha256,totalRows:rows.length,targetDate:date,counts}));
    if(file.path.includes('history-clears'))console.log('HISTORY_RECOVERY_CLEARS '+JSON.stringify(Object.entries(raw).map(([uid,v])=>({userHash:hash(uid).slice(0,12),entries:Object.entries(v).filter(([k])=>k.includes(date))}))));
  }catch(e){console.log('HISTORY_RECOVERY_READ_ERROR '+JSON.stringify({path:file.path,error:e.message}));}
}
module.exports={tag,manifest,count,report(api){
  for(const name of ['history-daily/2026-10-20.json','price-action-state.json']) {
    const saved=JSON.parse(fs.readFileSync(path.join(target,name),'utf8'));
    for(const row of (Array.isArray(saved)?saved:saved.history||[]))if(day(row)===date)console.log('HISTORY_RECOVERY_RECORD '+JSON.stringify(row));
  }

  const rows=api.rowsForDate(date);console.log('HISTORY_RECOVERY_LOADED '+JSON.stringify(count(rows)));
  for(const timeframe of ['M1','M5'])for(const marketMode of ['REGULAR','OTC'])for(const recovery of ['NONE','G1','G2']){
    const filtered=api.filterHistoryRows(api.historyForProfile(rows,{timeframe,marketMode}),{timeframe,market:marketMode,recovery});
    console.log('HISTORY_RECOVERY_VIEW '+JSON.stringify({timeframe,marketMode,recovery,rows:filtered.length,uniqueIds:new Set(filtered.map(x=>x.id)).size,stats:api.buildStats(filtered)}));
  }
}};
