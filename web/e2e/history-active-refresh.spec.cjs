const { test, expect } = require('@playwright/test');

test.setTimeout(50000);

test('clique real em Histórico e sincronização automática PENDING → G1 → WIN G1 sem trocar de aba', async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.goto('/');
  await page.waitForFunction(() =>
    typeof window.NexusCloud?.onHistoryPage === 'function' &&
    typeof window.NexusAndroid?.requestCloudHistoryPage === 'function'
  );

  const fixture = await page.evaluate(() => {
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const entryAt = Date.now() - 60_000;
    return { date, entryAt, id: 'pw-live-history-' + crypto.randomUUID() };
  });

  await page.evaluate(() => {
    window.firebase = { auth: () => ({ currentUser: {
      uid: 'nexus-playwright-user',
      getIdToken: async () => 'isolated-test-token'
    }})};
    localStorage.setItem('nexusStrategyTf', 'M1');
    localStorage.setItem('nexusRecoveryMode', 'G1');
    localStorage.setItem('nexusMarketMode', 'REGULAR');
    selectedTimeframe = 'M1';
    selectedRecovery = 'G1';
    historyMarketFilter = 'ALL';
    cloudTransportOnline = true;
    demoMode = false;
  });

  let stage = 'PENDING';
  let requests = 0;
  await page.route('**/web-api/history*', async route => {
    requests++;
    const row = {
      id: fixture.id, profileKey: 'M1:REGULAR', asset: 'TEST', direction: 'CALL',
      market: 'REGULAR', isOtc: false, timeframe: 'M1', recoveryMode: 'G1',
      createdAt: fixture.entryAt, entryAt: fixture.entryAt, updatedAt: Date.now(),
      status: stage === 'PENDING' ? 'PENDING' : 'FINALIZED',
      phase: stage === 'WAIT_G1' ? 'WAIT_G1' : '',
      result: stage === 'WIN_G1' ? 'WIN_G1' : 'PENDING',
      finalResult: stage === 'WIN_G1' ? 'WIN_G1' : 'PENDING',
      direct: {
        asset: 'TEST', direction: 'CALL', timeframe: 'M1',
        entryAt: fixture.entryAt, expiryAt: fixture.entryAt + 60_000,
        result: stage === 'PENDING' ? 'PENDING' : 'LOSS'
      },
      g1: stage === 'WIN_G1' ? {
        asset: 'TEST', direction: 'CALL', timeframe: 'M1',
        entryAt: fixture.entryAt + 60_000, expiryAt: fixture.entryAt + 120_000,
        result: 'WIN'
      } : null
    };
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        date: fixture.date, todayKey: fixture.date, offset: 0,
        total: 1, hasMore: false, availableDays: [fixture.date],
        stats: { total: stage === 'WIN_G1' ? 1 : 0 }, rows: [row]
      })
    });
  });

  // Aguarda o listener real do botão e interage pela navegação visível.
  const historyNav = page.locator('#binaryNavSet [data-view="history"]');
  await expect.poll(() => historyNav.evaluate(el => typeof el.onclick === 'function')).toBe(true);
  await historyNav.evaluate(el => el.click());
  await expect(page.locator('#history')).toHaveClass(/active/);
  await expect(page.locator('#historyList')).toContainText('EM ANDAMENTO');
  expect(requests).toBeGreaterThan(0);

  // Simula o snapshot real do Cloud mudando DIRECT para G1 enquanto a aba permanece aberta.
  stage = 'WAIT_G1';
  await page.evaluate(({fixture}) => {
    nexusCloudSessionAuthorized=()=>true;
    window.NexusCloud.onSnapshot({
      nexus:'online',connected:true,time:Date.now(),sync:{serverTime:Date.now()},hiddenIds:[],
      operations:{M1:{id:fixture.id,status:'MG1',stage:'MG1',timeframe:'M1',asset:'TEST',direction:'CALL',
        direct:{entryAt:fixture.entryAt,result:'LOSS'},g1:{result:'PENDING'}},M5:null},
      radars:{M1:null,M5:null},radarResults:[],history:[],historiesByTimeframe:{M1:[],M5:[]},
      engineStatus:{},config:{timeframe:'M1',marketMode:'REGULAR',recovery:'G1'}
    });
  },{fixture});
  await expect(page.locator('#historyList')).toContainText('AGUARDANDO G1', { timeout: 5000 });
  expect(await page.locator('#history').evaluate(el => el.classList.contains('active'))).toBe(true);

  // Resultado final também chega por snapshot, sem navegar nem recarregar.
  stage = 'WIN_G1';
  await page.evaluate(({fixture}) => {
    const row={id:fixture.id,profileKey:'M1:REGULAR',asset:'TEST',direction:'CALL',market:'REGULAR',
      timeframe:'M1',entryAt:fixture.entryAt,result:'WIN_G1',finalResult:'WIN_G1',
      direct:{entryAt:fixture.entryAt,result:'LOSS'},
      g1:{entryAt:fixture.entryAt+60000,result:'WIN'}};
    window.NexusCloud.onSnapshot({
      nexus:'online',connected:true,time:Date.now(),sync:{serverTime:Date.now()},hiddenIds:[],
      operations:{M1:null,M5:null},radars:{M1:null,M5:null},radarResults:[],
      history:[row],historiesByTimeframe:{M1:[row],M5:[]},engineStatus:{},
      config:{timeframe:'M1',marketMode:'REGULAR',recovery:'G1'}
    });
  },{fixture});
  await expect(page.locator('#historyList')).toContainText('WIN G1', { timeout: 5000 });
  await expect(page.locator(`#historyList [data-history-id="${fixture.id}"]`)).toHaveCount(1);
  expect(await page.locator('#history').evaluate(el => el.classList.contains('active'))).toBe(true);
  expect(requests).toBeGreaterThanOrEqual(3);
});
