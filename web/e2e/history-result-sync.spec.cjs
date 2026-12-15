const { test, expect } = require('@playwright/test');

const cases = [
  { result: 'WIN_DIRECT', label: 'WIN DIRETO', toast: 'WIN DIRETO' },
  { result: 'WIN_G1', label: 'WIN G1', toast: 'WIN G1' },
  { result: 'LOSS', label: 'LOSS', toast: 'LOSS' }
];

for (const item of cases) {
  test(`resultado ${item.result} atualiza a mesma linha do Histórico e mostra o aviso correto`, async ({ page }) => {
    await page.route('https://**/*', route => route.abort());
    await page.goto('/');
    await page.waitForFunction(() => typeof window.NexusCloud?.onHistoryPage === 'function' &&
      typeof window.NexusBinaryShowResultToast === 'function' &&
      typeof window.NexusAndroid?.requestCloudHistoryPage === 'function');

    const fixture = await page.evaluate(() => {
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
      const entryAt = Date.now() - 60_000;
      return {
        date,
        entryAt,
        id: 'pw-history-result-' + Math.random().toString(36).slice(2),
        direct: { asset: 'TEST', direction: 'CALL', timeframe: 'M1', entryAt, expiryAt: entryAt + 60_000, result: 'PENDING' }
      };
    });

    await page.evaluate(() => {
      localStorage.setItem('nexusStrategyTf', 'M1');
      localStorage.setItem('nexusRecoveryMode', 'G1');
      localStorage.setItem('nexusMarketMode', 'REGULAR');
      window.firebase = {
        auth: () => ({ currentUser: { uid: 'nexus-playwright-user', getIdToken: async () => 'isolated-test-token' } })
      };
    });

    let responseResult = 'PENDING';
    await page.route('**/web-api/history*', async route => {
      const row = {
        id: fixture.id, profileKey: 'M1:REGULAR', asset: 'TEST', direction: 'CALL',
        market: 'REGULAR', isOtc: false, timeframe: 'M1', recoveryMode: 'G1',
        createdAt: fixture.entryAt, entryAt: fixture.entryAt,
        status: responseResult === 'PENDING' ? 'PENDING' : 'FINALIZED',
        result: responseResult, finalResult: responseResult,
        direct: { ...fixture.direct, result: responseResult }
      };
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          date: fixture.date, todayKey: fixture.date, offset: 0, total: 1, hasMore: false,
          availableDays: [fixture.date], stats: { total: 1 }, rows: [row]
        })
      });
    });

    const sendHistory = async result => {
      responseResult = result;
      await page.evaluate(async fixture => {
        await window.NexusAndroid.requestCloudHistoryPage(0, 50, 'M1', 'G1', 'ALL', fixture.date);
      }, fixture);
    };

    await sendHistory('PENDING');
    await page.locator('#history').evaluate(el => el.classList.add('active'));
    await expect(page.locator('#historyList')).toContainText('EM ANDAMENTO');

    await sendHistory(item.result);
    await expect(page.locator('#historyList')).toContainText(item.label);
    await expect(page.locator('#historyList [data-history-id]')).toHaveCount(1);

    await page.evaluate(({ fixture, item }) => {
      window.NexusBinaryShowResultToast({
        id: fixture.id, signal_id: fixture.id, result: item.result,
        asset: 'TEST', direction: 'CALL', timeframe: 'M1', marketMode: 'REGULAR'
      });
    }, { fixture, item });
    await expect(page.locator('#nexusResultToast')).toBeVisible();
    await expect(page.locator('#nexusResultToastTitle')).toHaveText(item.toast);
  });
}
