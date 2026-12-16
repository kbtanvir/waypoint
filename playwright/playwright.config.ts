import { defineConfig, devices } from '@playwright/test';

// Runs against a running frontend (which proxies /api to a backend on the fake providers).
const baseURL = process.env.TEST_WWW_URL;
if (!baseURL) throw new Error('Missing required environment variable TEST_WWW_URL');

// WebGL without a GPU by default; TEST_GPU=1 uses the machine's GPU (for performance runs).
const gpu = process.env.TEST_GPU === '1';
const glArgs = gpu
  ? ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=gl']
  : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'];

export default defineConfig({
  testDir: 'tests',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL,
    // A browser far from the trip: every time must still be shown in the zone of its place.
    timezoneId: 'Asia/Tokyo',
    launchOptions: { args: glArgs },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }, grepInvert: /@phone/ },
    { name: 'phone', use: { ...devices['Pixel 7'] }, grep: /@phone|@perf/ },
  ],
});
