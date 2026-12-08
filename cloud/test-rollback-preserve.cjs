const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-rollback-test-'));
try{
 const original=JSON.stringify({history:[{id:'retained',result:'WIN_DIRECT'}],engines:{'M1:OTC':{operation:{id:'pending'}}}});
 fs.writeFileSync(path.join(dir,'nexus-state.json'),original);
 fs.writeFileSync(path.join(dir,'nexus-user-preferences.json'),'{}');
 const run=()=>cp.execFileSync(process.execPath,['-e',"require('./rollback-preserve')"],{cwd:__dirname,env:{...process.env,DATA_DIR:dir},encoding:'utf8'});
 assert.match(run(),/NEXUS_ROLLBACK_BACKUP_READY/);
 const backup=path.join(dir,'restore-light-20261007-before-20261019');
 assert.equal(fs.readFileSync(path.join(backup,'nexus-state.json'),'utf8'),original);
 assert.equal(fs.readFileSync(path.join(dir,'nexus-state.json'),'utf8'),original);
 fs.writeFileSync(path.join(dir,'nexus-state.json'),'{}');run();
 assert.equal(fs.readFileSync(path.join(backup,'nexus-state.json'),'utf8'),original,'restart cannot overwrite original backup');
 assert.equal(JSON.parse(fs.readFileSync(path.join(backup,'COMPLETE.json'))).files.length,2);
 console.log('PASS: original state and preferences preserved; backup is idempotent and never overwritten');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
