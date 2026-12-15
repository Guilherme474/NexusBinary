const { test, expect } = require('@playwright/test');

test('Radar recebe snapshot final do Cloud em até quatro segundos', async ({ page }) => {
  test.setTimeout(15000);
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    const user={uid:'nexus-result-latency-e2e',email:'latency@example.test',getIdToken:async()=>'latency-token'};
    window.firebase={auth:()=>({currentUser:user,onAuthStateChanged:cb=>setTimeout(()=>cb(user),0)})};
    localStorage.setItem('nexusAccessFirebaseSessionV1','1');
    localStorage.setItem('nexusMarketMode','REGULAR');
    localStorage.setItem('nexusStrategyTf','M1');
    localStorage.setItem('nexusRecoveryMode','G1');
  });

  let requests=0,finalAvailable=false;
  const resultId='e2e-result-latency-final';
  await page.route('**/web-api/**',route=>route.fulfill({status:200,json:{ok:true,items:[]}}));
  await page.route('**/web-api/live-snapshot*',async route=>{
    requests++;
    const snapshot={
      nexus:'online',connected:true,time:Date.now(),sync:{serverTime:Date.now()},
      config:{marketMode:'REGULAR',timeframe:'M1',recovery:'G1'},
      operations:{M1:null,M5:null},radars:{M1:null,M5:null},
      radarResults:finalAvailable?[{id:resultId,result:'WIN_DIRECT',timeframe:'M1',market:'REGULAR'}]:[],
      history:[],historiesByTimeframe:{M1:[],M5:[]},hiddenIds:[],engineStatus:{},stats:{}
    };
    return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(snapshot)});
  });

  await page.goto('/');
  await page.waitForFunction(()=>window.NexusCloud&&typeof window.NexusCloud.onSnapshot==='function');
  await page.evaluate(resultId=>{
    nexusFirebaseAuth={currentUser:window.firebase.auth().currentUser};
    nexusCloudSessionAuthorized=()=>true;
    window.__latencySnapshotCount=0;
    window.__latencyFinalSnapshotAt=0;
    const original=window.NexusCloud.onSnapshot;
    window.NexusCloud.onSnapshot=function(snapshot){
      window.__latencySnapshotCount++;
      if((snapshot.radarResults||[]).some(row=>row.id===resultId))window.__latencyFinalSnapshotAt=Date.now();
      return original(snapshot);
    };
    window.NexusAndroid.startCloud();
  },resultId);
  await expect.poll(()=>requests,{timeout:5000}).toBeGreaterThan(0);
  await expect.poll(()=>page.evaluate(()=>window.__latencySnapshotCount),{timeout:5000}).toBeGreaterThan(0);

  const availableAt=Date.now();
  finalAvailable=true;
  await page.waitForFunction(()=>window.__latencyFinalSnapshotAt>0,{timeout:4000});
  const receivedAt=await page.evaluate(()=>window.__latencyFinalSnapshotAt);
  expect(receivedAt-availableAt).toBeLessThanOrEqual(4000);
});
