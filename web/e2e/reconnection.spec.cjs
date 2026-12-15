const { test, expect } = require('@playwright/test');

test.setTimeout(30000);

test('Cloud sai de offline e reconecta no retorno da conexão sem recarregar a página', async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    const user={uid:'nexus-reconnect-e2e',email:'reconnect@example.test',getIdToken:async()=>'reconnect-token'};
    window.firebase={auth:()=>({currentUser:user,onAuthStateChanged:cb=>setTimeout(()=>cb(user),0)})};
    localStorage.setItem('nexusAccessFirebaseSessionV1','1');
    localStorage.setItem('nexusMarketMode','REGULAR');
    localStorage.setItem('nexusStrategyTf','M1');
    localStorage.setItem('nexusRecoveryMode','G1');
  });

  let requests=0,allowSuccess=false;
  const snapshot={
    nexus:'online',connected:true,time:Date.now(),sync:{serverTime:Date.now()},
    config:{marketMode:'REGULAR',timeframe:'M1',recovery:'G1'},
    operations:{M1:null,M5:null},radars:{M1:null,M5:null},
    radarResults:[],history:[],historiesByTimeframe:{M1:[],M5:[]},
    hiddenIds:[],engineStatus:{},stats:{}
  };
  await page.route('**/web-api/**',route=>route.fulfill({status:200,json:{ok:true,items:[]}}));
  await page.route('**/web-api/live-snapshot*',async route=>{
    requests++;
    if(!allowSuccess)return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'temporary_cloud_unavailable'})});
    return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(snapshot)});
  });
  await page.goto('/');
  await page.waitForFunction(()=>window.NexusCloud&&typeof window.NexusCloud.onSnapshot==='function'&&typeof window.NexusAppResume==='function');

  await page.evaluate(()=>{
    nexusFirebaseAuth={currentUser:window.firebase.auth().currentUser};
    localStorage.setItem('nexusAccessFirebaseSessionV1','1');
    window.__offlineSeen=false;window.__reconnectedSnapshotCount=0;
    const oldStatus=window.NexusCloud.onStatus;
    window.NexusCloud.onStatus=function(p){if(p?.online===false)window.__offlineSeen=true;return oldStatus(p)};
    const oldSnapshot=window.NexusCloud.onSnapshot;
    window.NexusCloud.onSnapshot=function(p){window.__reconnectedSnapshotCount++;return oldSnapshot(p)};
  });

  // Aguarda a primeira falha e força as demais tentativas pelo evento de retorno ao app.
  await expect.poll(()=>requests,{timeout:8000}).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(800); // aguarda a primeira requisição e o throttle de retorno
  const backgroundTab=await page.context().newPage();
  await backgroundTab.goto('about:blank');
  for(let i=0;i<5;i++){
    const before=requests;
    await backgroundTab.bringToFront();
    await page.bringToFront();
    await page.evaluate(()=>{window.NexusAppResume();window.NexusAndroid.startCloud();window.NexusAndroid.requestCloudSync();});
    await expect.poll(()=>requests,{timeout:4000}).toBeGreaterThan(before);
    await page.waitForTimeout(800);
  }
  await backgroundTab.close();
  await page.bringToFront();
  await expect.poll(()=>page.evaluate(()=>window.__offlineSeen),{timeout:5000}).toBe(true);

  allowSuccess=true;
  const previousSnapshotCount=await page.evaluate(()=>window.__reconnectedSnapshotCount);
  await page.evaluate(()=>window.NexusAppResume());
  await expect.poll(()=>page.evaluate(()=>window.__reconnectedSnapshotCount),{timeout:5000}).toBeGreaterThan(previousSnapshotCount);
  await expect.poll(()=>page.evaluate(()=>cloudTransportOnline),{timeout:5000}).toBe(true);
  expect(await page.locator('#history').evaluate(el=>el.isConnected)).toBe(true);
});
