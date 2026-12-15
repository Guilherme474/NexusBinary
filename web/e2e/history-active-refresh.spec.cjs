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

  // Mantém a aba aberta: a próxima transição só pode aparecer pelo polling da tela.
  stage = 'WAIT_G1';
  await expect(page.locator('#historyList')).toContainText('AGUARDANDO G1', { timeout: 15000 });
  expect(await page.locator('#history').evaluate(el => el.classList.contains('active'))).toBe(true);

  stage = 'WIN_G1';
  await expect(page.locator('#historyList')).toContainText('WIN G1', { timeout: 15000 });
  await expect(page.locator('#historyList [data-history-id]')).toHaveCount(1);
  expect(await page.locator('#history').evaluate(el => el.classList.contains('active'))).toBe(true);
  expect(requests).toBeGreaterThanOrEqual(3);
});
