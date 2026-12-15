const { test, expect } = require('@playwright/test');

test('contador do sinal atualiza em ritmo estável e se recupera ao voltar ao app', async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.goto('/');
  await page.waitForFunction(() => typeof window.updateClock === 'function');

  const initial = await page.evaluate(() => {
    // Simula apenas a conexão e o sinal; a função real de contagem e seu timer continuam ativos.
    cloudTransportOnline = true;
    entryPulseDone = true;
    activeSignal = {
      id: 'countdown-e2e',
      asset: 'EUR/USD',
      direction: 'CALL',
      timeframe: 'M1',
      stage: 'DIRECT',
      entryAt: Date.now() + 5000,
      expiryAt: Date.now() + 65000
    };
    updateClock();

    const node = document.querySelector('#countdown');
    window.__countdownMutationCount = 0;
    window.__countdownObserver = new MutationObserver(records => {
      window.__countdownMutationCount += records.length;
    });
    window.__countdownObserver.observe(node, { childList: true, characterData: true, subtree: true });
    return { value: node.textContent, label: document.querySelector('#countdownLabel').textContent };
  });

  expect(initial.label).toBe('ENTRADA EM');
  expect(initial.value).toBe('00:05');

  // A tela deve avançar sozinha, sem múltiplas tentativas de renderizar o mesmo segundo.
  await expect.poll(() => page.locator('#countdown').textContent(), { timeout: 2500 }).toBe('00:04');
  await page.waitForTimeout(1250);
  const mutations = await page.evaluate(() => {
    window.__countdownObserver.disconnect();
    return window.__countdownMutationCount;
  });
  expect(mutations).toBeLessThanOrEqual(2);

  // Se o navegador suspendeu os timers em segundo plano, o retorno ao primeiro plano
  // força uma leitura do relógio absoluto e corrige o contador imediatamente.
  const resumed = await page.evaluate(() => {
    activeSignal.entryAt = Date.now() + 12000;
    updateClock();
    document.dispatchEvent(new Event('visibilitychange'));
    return document.querySelector('#countdown').textContent;
  });
  expect(resumed).toBe('00:12');

  const live = await page.evaluate(() => {
    activeSignal.entryAt = Date.now() - 1000;
    activeSignal.expiryAt = Date.now() + 59000;
    updateClock();
    return {
      value: document.querySelector('#countdown').textContent,
      label: document.querySelector('#countdownLabel').textContent
    };
  });
  expect(live.label).toBe('EXPIRA EM');
  expect(live.value).toBe('00:59');

  const expired = await page.evaluate(() => {
    activeSignal.expiryAt = Date.now() - 1000;
    updateClock();
    return {
      value: document.querySelector('#countdown').textContent,
      label: document.querySelector('#countdownLabel').textContent
    };
  });
  expect(expired).toEqual({ value: '00:00', label: 'RESULTADO' });
});
