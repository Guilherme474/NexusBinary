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
      typeof window.NexusBinaryShowResultToast === 'function');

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

    const sendHistory = result => page.evaluate(({ fixture, result }) => {
      const row = {
        id: fixture.id, profileKey: 'M1:REGULAR', asset: 'TEST', direction: 'CALL',
        market: 'REGULAR', isOtc: false, timeframe: 'M1', recoveryMode: 'G1',
        createdAt: fixture.entryAt, entryAt: fixture.entryAt, status: result === 'PENDING' ? 'PENDING' : 'FINALIZED',
        result, finalResult: result, direct: { ...fixture.direct, result: result === 'PENDING' ? 'PENDING' : result }
      };
      window.NexusCloud.onHistoryPage({
        date: fixture.date, todayKey: fixture.date, offset: 0, total: 1, hasMore: false,\n        viewKey: ['IQ_OPTION', fixture.date, 'M1', 'NONE', 'ALL', 'REGULAR', 'REGULAR'].join('|'),
        availableDays: [fixture.date], stats: { total: 1 }, rows: [row]
      });
    }, { fixture, result });

    await sendHistory('PENDING');
    await page.locator('[data-view="history"]').evaluate(el => el.click());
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
