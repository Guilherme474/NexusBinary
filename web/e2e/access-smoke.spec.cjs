const { test, expect } = require('@playwright/test');

test('NEXUS Web abre a tela de acesso sem depender do Cloud de produção', async ({ page }) => {
  // O teste é isolado: nenhuma chamada a Firebase ou Railway é executada.
  await page.route('https://**/*', route => route.abort());
  await page.goto('/');
  await expect(page).toHaveTitle('NEXUS Binary');
  await expect(page.locator('#accessHome')).toBeVisible();
  await expect(page.locator('#accessLoginEmail')).toBeVisible();
  await expect(page.locator('#accessLoginPassword')).toBeVisible();
  await expect(page.locator('#accessLoginBtn')).toBeVisible();
});

// A regressão Cloud completa também é executada no mesmo pipeline de CI.
