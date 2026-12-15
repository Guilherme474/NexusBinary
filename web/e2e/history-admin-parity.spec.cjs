const { test, expect } = require('@playwright/test');

test('M5 Mercado: mesmo sinal e mesmo horário no Histórico do usuário e no Admin', async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    const user={uid:'nexus-admin-parity',email:'guilhermeferreira2819@gmail.com',getIdToken:async()=>'parity-token'};
    window.firebase={auth:()=>({currentUser:user,onAuthStateChanged:cb=>setTimeout(()=>cb(user),0)})};
    localStorage.setItem('nexusStrategyTf','M5');
    localStorage.setItem('nexusRecoveryMode','NONE');
    localStorage.setItem('nexusMarketMode','REGULAR');
  });
  await page.goto('/');
  await page.waitForFunction(() => typeof window.NEXUS_ADMIN_OPEN === 'function');
  await page.evaluate(() => {
    const user={uid:'nexus-admin-playwright',email:'guilhermeferreira2819@gmail.com',getIdToken:async()=>'isolated-admin-token'};
    window.firebase={auth:()=>({currentUser:user})};
  });
  await page.waitForFunction(()=>typeof window.NexusAndroid?.requestCloudHistoryPage==='function'&&typeof window.NEXUS_ADMIN_OPEN==='function');

  const fixture=await page.evaluate(()=>{
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo'}).format(new Date());
    const entryAt=new Date(date+'T16:05:00-03:00').getTime();
    return {date,entryAt,id:'m5-parity-1605'};
  });
  const sameRow={
    id:fixture.id,profileKey:'M5:REGULAR',asset:'EUR/USD',direction:'CALL',
    market:'REGULAR',isOtc:false,timeframe:'M5',recoveryMode:'NONE',
    date:fixture.date,entryAt:fixture.entryAt,createdAt:fixture.entryAt,
    result:'WIN_DIRECT',finalResult:'WIN_DIRECT',
    direct:{asset:'EUR/USD',direction:'CALL',timeframe:'M5',entryAt:fixture.entryAt,expiryAt:fixture.entryAt+300000,result:'WIN'}
  };

  await page.route('**/web-api/history*',route=>route.fulfill({json:{
    date:fixture.date,todayKey:fixture.date,offset:0,total:1,hasMore:false,
    availableDays:[fixture.date],stats:{total:1,wins:1,losses:0},rows:[sameRow]
  }}));
  await page.route('**/web-api/admin/**',async route=>{
    const url=new URL(route.request().url()),path=url.pathname.replace('/web-api/admin','');
    if(path==='/overview')return route.fulfill({json:{ok:true}});
    if(path==='/dashboard')return route.fulfill({json:{counts:{total:1,active:1},devices:[],users:[]}});
    if(path==='/notifications')return route.fulfill({json:{items:[]}});
    if(path==='/audit')return route.fulfill({json:{items:[]}});
    if(path==='/history')return route.fulfill({json:{ok:true,date:fixture.date,total:1,items:[{
      id:fixture.id,date:fixture.date,time:'16:05',asset:'EUR/USD',direction:'CALL',
      timeframe:'M5',market:'REGULAR',result:'WIN_DIRECT',resultLabel:'WIN',
      target:{id:fixture.id,time:'16:05',asset:'EUR/USD',direction:'CALL',timeframe:'M5',market:'REGULAR',result:'WIN_DIRECT'}
    }]}});
    return route.fulfill({status:404,json:{error:'unmocked_admin_route'}});
  });
  await page.route('**/health',route=>route.fulfill({json:{ok:true}}));

  await page.evaluate(({date})=>{
    selectedTimeframe='M5';selectedRecovery='NONE';historyMarketFilter='REGULAR';
    historySelectedDate=date;cloudTodayKey=date;cloudTransportOnline=true;demoMode=false;
  },fixture);
  await page.locator('#binaryNavSet [data-view="history"]').evaluate(el=>el.click());
  await expect(page.locator('#history')).toHaveClass(/active/);
  await expect(page.locator('#historyList')).toContainText('16:05');
  await expect(page.locator('#historyList')).toContainText('WIN DIRETO');

  await page.locator('#binaryNavSet [data-view="settings"]').evaluate(el=>el.click());
  await expect(page.locator('#nxAdminLaunch')).toBeVisible({timeout:10000});
  await page.locator('#nxAdminLaunch').click({force:true});
  await expect(page.locator('#nxAdminOverlay')).toHaveClass(/open/);
  await page.locator('#nxAdminOverlay [data-tab="history"]').click();
  await expect(page.locator('#nxAdminContent')).toContainText('16:05');
  await expect(page.locator('#nxAdminContent')).toContainText('EUR/USD');
  expect(fixture.id).toBe('m5-parity-1605');
});
