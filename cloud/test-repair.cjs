const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
// Reuse the production invariant harness, then add regressions found in this repair.
const base=fs.readFileSync(path.join(__dirname,'test-server.cjs'),'utf8');
const moduleContext={require,__dirname,__filename:__filename,console,Buffer,process,URL,URLSearchParams};
vm.createContext(moduleContext);
vm.runInContext(base+`
run(\`{
  for(const key of Object.keys(engines)) delete engines[key];
  engines.M1={operation:null};engines.M5={operation:null};
  const legacy={config:{marketMode:'BOTH'},history:[],engines:{
    M1:{operation:{id:'legacy-regular',status:'MG1',asset:'TEST',direct:{entryAt:1000}},
        queuedDirect:{id:'legacy-otc-queue',status:'DIRECT',asset:'TEST-OTC',direct:{entryAt:2000}},pairRecovery:{}},
    M5:{operation:{id:'legacy-otc',status:'DIRECT',asset:'TEST-OTC',direct:{entryAt:3000}},pairRecovery:{}}
  }};
  fs.writeFileSync(STATE_FILE,JSON.stringify(legacy));
  loadState();
  assert.equal(engines['M1:REGULAR'].operation.id,'legacy-regular');
  assert.equal(engines['M1:OTC'].queuedDirect.id,'legacy-otc-queue');
  assert.equal(engines['M5:OTC'].operation.id,'legacy-otc');
  assert.equal(engines.M1.operation,null);
  assert.equal(engines.M1.queuedDirect,null);
  assert.equal(engines.M5.operation,null);
  assert(fs.existsSync(STATE_FILE+'.before-commercial-engine-repair'));
  const running=Object.values(engines).flatMap(e=>[e.operation?.id,e.queuedDirect?.id]).filter(Boolean);
  assert.equal(new Set(running).size,running.length,'no duplicated live sequence after migration');
}\`);
(async()=>{
  await run(\`(async()=>{
    const originalDocument=firestoreDocument;
    const docs=new Map();
    firestoreDocument=async(collection,uid)=>docs.get(collection+'|'+uid)||null;
    commercialAccessCache.clear();
    deviceTrials['uid:admin-test']={startedAt:Date.now(),endsAt:Date.now()+600000};
    docs.set('admins|admin-test',{active:true,role:'admin'});
    assert.equal((await commercialAccessStatus({uid:'admin-test',decoded:{}})).type,'ADMIN','admin takes priority over a trial');
    docs.set('subscriptions|premium-test',{active:true,status:'active',endsAt:Date.now()+600000,plan:'MONTHLY'});
    assert.equal((await commercialAccessStatus({uid:'premium-test',decoded:{}})).type,'SUBSCRIPTION');
    deviceTrials['uid:trial-test']={startedAt:Date.now(),endsAt:Date.now()+600000};
    assert.equal((await commercialAccessStatus({uid:'trial-test',decoded:{}})).type,'TRIAL');
    deviceTrials['uid:expired-test']={startedAt:1,endsAt:2,trialConsumedAt:1};
    assert.equal((await commercialAccessStatus({uid:'expired-test',decoded:{}})).allowed,false);
    assert.equal((await commercialAccessStatus({uid:'new-test',decoded:{}})).allowed,false);
    firestoreDocument=originalDocument;
  })()\`);
  assert(routes.has('GET /web-api/admin/overview'));
  assert(routes.has('GET /web-api/access/entitlement'));
  assert(routes.has('GET /web-api/access/status'));
  assert(routes.has('POST /web-api/account/device/bind'));
  console.log('PASS: shared-state migration preserves active/queued sequences; commercial admin, subscription, trial and expired access');
})().catch(e=>{console.error(e);process.exitCode=1});
`,moduleContext);
