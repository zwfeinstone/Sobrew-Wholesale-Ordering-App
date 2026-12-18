import { defineConfig, devices } from '@playwright/test';

// Only the offline checkout fixtures are eligible for this extended browser matrix.
// Each spec intercepts all traffic, including form posts, so no portal server is needed.
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: /location-(checkout|receipt|customer)\.spec\.ts$/,
  workers: 3,
  timeout: 40_000,
  expect: { timeout: 8_000 },
  use: { baseURL: 'https://checkout.test', screenshot: 'only-on-failure' },
  outputDir: '/tmp/sobrew-checkout-matrix',
  projects: [
    { name: 'webkit-phone', use: { ...devices['iPhone 13'], browserName: 'webkit' } },
    { name: 'webkit-tablet', use: { ...devices['iPad (gen 7)'], browserName: 'webkit' } },
    { name: 'webkit-desktop', use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 800 } } },
    { name: 'chromium-laptop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 768 } } },
    { name: 'chromium-small-touch', use: { ...devices['Pixel 5'], viewport: { width: 320, height: 568 } } },
    { name: 'chromium-landscape', use: { ...devices['Pixel 5 landscape'], viewport: { width: 844, height: 390 } } },
  ],
});
