const { test, expect } = require('@playwright/test');

test('abre painel Admin, navega até Histórico e simula exclusão sem apagar registros', async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    const user = {
      uid: 'nexus-admin-playwright',
      email: 'guilhermeferreira2819@gmail.com',
      getIdToken: async () => 'isolated-admin-token'
    };
    window.firebase = { auth: () => ({
      currentUser: user,
      onAuthStateChanged: callback => { window.__adminAuthCallback = callback; setTimeout(() => callback(user), 0); }
    })};
  });

  const date = await page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date()));
  let dryRunRequests = 0, destructiveRequests = 0;
  await page.route('**/web-api/admin/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/web-api/admin','');
    if (path === '/overview') return route.fulfill({json:{ok:true}});
    if (path === '/dashboard') return route.fulfill({json:{counts:{total:1,active:1,trial:0,expired:0,blocked:0},devices:[],users:[]}});
    if (path === '/notifications') return route.fulfill({json:{items:[]}});
    if (path === '/audit') return route.fulfill({json:{items:[],identitiesAvailable:true}});
    if (path === '/history' && route.request().method() === 'GET') return route.fulfill({json:{items:[{
      id:'admin-delete-simulation-1',date,time:'16:05',asset:'EUR/USD',direction:'CALL',
      timeframe:'M5',market:'REGULAR',result:'PENDING',resultLabel:'EM ANDAMENTO',
      target:{id:'admin-delete-simulation-1',time:'16:05',asset:'EUR/USD',direction:'CALL',
        timeframe:'M5',market:'REGULAR',result:'PENDING'}
    }]}});
    if (path === '/history/remove-rows' && route.request().method() === 'POST') {
      const body=route.request().postDataJSON();
      if (body.dryRun === true) { dryRunRequests++; return route.fulfill({json:{ok:true,status:'planned',removedIds:['admin-delete-simulation-1']}}); }
      destructiveRequests++;
      return route.fulfill({json:{ok:false,status:'blocked'}});
    }
    return route.fulfill({status:404,json:{error:'unmocked_admin_route',path}});
  });
  await page.route('**/health', route => route.fulfill({json:{ok:true}}));
  await page.goto('/');
  await page.waitForFunction(() => typeof window.NEXUS_ADMIN_OPEN === 'function');
  await page.evaluate(() => {
    const user={uid:'nexus-admin-playwright',email:'guilhermeferreira2819@gmail.com',getIdToken:async()=>'isolated-admin-token'};
    window.firebase={auth:()=>({currentUser:user})};
  });
  await page.evaluate(() => window.NEXUS_ADMIN_OPEN());
  await expect(page.locator('#nxAdminOverlay')).toHaveClass(/open/);
  await page.locator('#nxAdminOverlay [data-tab="history"]').click();
  await expect(page.locator('#nxHistoryFilter')).toBeVisible();
  await expect(page.locator('#nxAdminContent')).toContainText('16:05');
  await page.locator('#nxAdminContent [data-history-select="0"]').check();
  await expect(page.locator('#nxHistoryDeleteSelected')).toBeEnabled();

  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('#nxHistoryDeleteSelected').click();
  await expect.poll(() => dryRunRequests).toBe(1);
  await page.waitForTimeout(250);
  expect(destructiveRequests).toBe(0);
  await expect(page.locator('#nxAdminContent [data-history-select="0"]')).toBeChecked();
  await expect(page.locator('#nxAdminOverlay')).toHaveClass(/open/);
});
