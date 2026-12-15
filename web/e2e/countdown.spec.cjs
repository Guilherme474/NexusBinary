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
    window.__countdownMutationValues = [];
    window.__countdownObserver = new MutationObserver(() => {
      window.__countdownMutationValues.push(node.textContent);
    });
    window.__countdownObserver.observe(node, { childList: true, characterData: true, subtree: true });
    return { value: node.textContent, label: document.querySelector('#countdownLabel').textContent };
  });

  expect(initial.label).toBe('ENTRADA EM');
  expect(initial.value).toBe('00:05');

  // A tela deve avançar sozinha, sem múltiplas tentativas de renderizar o mesmo segundo.
  await expect.poll(() => page.locator('#countdown').textContent(), { timeout: 2500 }).not.toBe(initial.value);
  const firstTick = await page.locator('#countdown').textContent();
  expect(Number(firstTick.split(':').pop())).toBeLessThan(Number(initial.value.split(':').pop()));
  await page.waitForTimeout(1100);
  const mutationValues = await page.evaluate(() => {
    window.__countdownObserver.disconnect();
    return window.__countdownMutationValues;
  });
  // O timer pode cruzar 2 ou 3 limites de segundo dependendo do instante
  // em que o navegador inicia a medição; o importante é não repetir nem saltar.
  const mutationSeconds = mutationValues.map(value => Number(value.split(':').pop()));
  for (let i = 1; i < mutationSeconds.length; i++) {
    expect(mutationSeconds[i]).toBe(mutationSeconds[i - 1] - 1);
  }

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

test('contador mantém sequência de segundos sem saltos durante execução normal do navegador', async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.goto('/');
  await page.waitForFunction(() => typeof window.updateClock === 'function');

  await page.evaluate(() => {
    cloudTransportOnline = true;
    entryPulseDone = true;
    activeSignal = {
      id: 'countdown-sequence-e2e',
      asset: 'EUR/USD',
      direction: 'CALL',
      timeframe: 'M1',
      stage: 'DIRECT',
      entryAt: Date.now() + 45000,
      expiryAt: Date.now() + 105000
    };
    updateClock();
    window.__countdownSamples = [];
    const node = document.querySelector('#countdown');
    window.__countdownSequenceObserver = new MutationObserver(() => {
      window.__countdownSamples.push({ value: node.textContent, at: performance.now() });
    });
    window.__countdownSequenceObserver.observe(node, { childList: true, characterData: true, subtree: true });
  });

  await expect.poll(() => page.evaluate(() => window.__countdownSamples.length), { timeout: 8000 }).toBeGreaterThanOrEqual(5);
  const samples = await page.evaluate(() => {
    window.__countdownSequenceObserver.disconnect();
    return window.__countdownSamples;
  });

  const seconds = samples.map(sample => Number(sample.value.split(':').pop()));
  for (let i = 1; i < seconds.length; i++) {
    expect(seconds[i]).toBe(seconds[i - 1] - 1);
    const gap = samples[i].at - samples[i - 1].at;
    expect(gap, 'intervalo entre segundos deve permanecer próximo de 1s').toBeGreaterThanOrEqual(750);
    expect(gap, 'não pode haver pausa perceptível entre atualizações').toBeLessThan(1500);
  }
});

test('após bloqueio simulado da thread, contador não volta no tempo e recupera o horário absoluto', async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.goto('/');
  await page.waitForFunction(() => typeof window.updateClock === 'function');

  const result = await page.evaluate(async () => {
    cloudTransportOnline = true;
    entryPulseDone = true;
    activeSignal = {
      id: 'countdown-block-e2e',
      asset: 'EUR/USD',
      direction: 'CALL',
      timeframe: 'M1',
      stage: 'DIRECT',
      entryAt: Date.now() + 20000,
      expiryAt: Date.now() + 80000
    };
    updateClock();
    const before = document.querySelector('#countdown').textContent;
    const startedAt = Date.now();

    // Simula suspensão real da thread principal, como pode ocorrer sob carga no WebView.
    const blockUntil = performance.now() + 1600;
    while (performance.now() < blockUntil) {}

    updateClock();
    const after = document.querySelector('#countdown').textContent;
    const expected = Math.max(0, Math.ceil((activeSignal.entryAt - Date.now()) / 1000));
    return { before, after, expected, elapsed: Date.now() - startedAt };
  });

  const beforeSeconds = Number(result.before.split(':').pop());
  const afterSeconds = Number(result.after.split(':').pop());
  expect(result.elapsed).toBeGreaterThanOrEqual(1500);
  expect(afterSeconds).toBeLessThan(beforeSeconds);
  expect(Math.abs(afterSeconds - result.expected)).toBeLessThanOrEqual(1);
});
