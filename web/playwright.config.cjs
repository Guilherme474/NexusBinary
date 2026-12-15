const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.cjs',
  testResultsDir: './test-results',
  timeout: 20_000,
  expect: { timeout: 5_000 },
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:8080',
    browserName: 'chromium',
    timezoneId: 'America/Sao_Paulo',
    serviceWorkers: 'block',
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure'
  },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'android-pixel7-chromium', use: { ...devices['Pixel 7'] } }
  ],
  webServer: {
    command: 'node server.cjs',
    url: 'http://127.0.0.1:8080/ready',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000
  }
});
