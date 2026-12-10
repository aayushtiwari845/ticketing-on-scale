import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './tests',
  workers: 1,
  retries: 0,
  timeout: 100_000,
  use: { ...devices['Desktop Chrome'], baseURL: process.env.BASE_URL || 'http://127.0.0.1:8080',
    trace: process.env.CI ? 'off' : 'retain-on-failure', screenshot: 'only-on-failure' },
  reporter: [['list'], ['html', { open: 'never' }]],
});
