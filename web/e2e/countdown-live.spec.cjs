const { test, expect } = require('@playwright/test');

test('contador real avança sozinho, segundo a segundo, sem chamar updateClock manualmente', async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.goto('/');
  await page.waitForFunction(() => typeof window.updateClock === 'function');

  await page.evaluate(() => {
    cloudTransportOnline = true;
    demoMode = false;
    entryPulseDone = true;
    activeSignal = {
      id: 'countdown-real-dom-e2e', asset: 'EUR/USD', direction: 'CALL',
      timeframe: 'M1', stage: 'DIRECT',
      entryAt: Date.now() + 45000, expiryAt: Date.now() + 105000
    };
    const node = document.querySelector('#countdown');
    window.__realCountdownSamples = [];
    new MutationObserver(() => {
      const value = node.textContent;
      if (/^\\d{2}:\\d{2}$/.test(value)) {
        window.__realCountdownSamples.push({ value, at: performance.now() });
      }
    }).observe(node, { childList: true, characterData: true, subtree: true });
  });

  await expect.poll(() => page.locator('#countdown').textContent(), { timeout: 5000 }).not.toBe('--:--');
  await expect.poll(() => page.evaluate(() => window.__realCountdownSamples.length), { timeout: 9000 }).toBeGreaterThanOrEqual(5);
  const samples = await page.evaluate(() => window.__realCountdownSamples.slice());
  const seconds = samples.map(x => Number(x.value.split(':').pop()));
  for (let i = 1; i < seconds.length; i++) {
    expect(seconds[i]).toBe(seconds[i - 1] - 1);
    const gap = samples[i].at - samples[i - 1].at;
    expect(gap).toBeGreaterThanOrEqual(750);
    expect(gap).toBeLessThan(1500);
  }
});

test('contador recupera o tempo absoluto após bloqueio da thread sem depender de chamada manual', async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.goto('/');
  await page.waitForFunction(() => typeof window.updateClock === 'function');

  const result = await page.evaluate(async () => {
    cloudTransportOnline = true;
    demoMode = false;
    entryPulseDone = true;
    activeSignal = {
      id: 'countdown-blocked-thread-e2e', asset: 'EUR/USD', direction: 'CALL',
      timeframe: 'M1', stage: 'DIRECT',
      entryAt: Date.now() + 20000, expiryAt: Date.now() + 80000
    };
    return { ready: document.querySelector('#countdown').textContent };
  });
  await expect.poll(() => page.locator('#countdown').textContent(), { timeout: 5000 }).not.toBe('--:--');
  const result = await page.evaluate(async () => {
    const before = document.querySelector('#countdown').textContent;
    const blockUntil = performance.now() + 1600;
    while (performance.now() < blockUntil) {}
    await new Promise(resolve => setTimeout(resolve, 350));
    return {
      before,
      after: document.querySelector('#countdown').textContent,
      expected: Math.max(0, Math.ceil((activeSignal.entryAt - Date.now()) / 1000))
    };
  });
  const before = Number(result.before.split(':').pop());
  const after = Number(result.after.split(':').pop());
  expect(after).toBeLessThan(before);
  expect(Math.abs(after - result.expected)).toBeLessThanOrEqual(1);
});
