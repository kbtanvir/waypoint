import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.TEST_WWW_URL;
if (!baseURL) throw new Error('Missing required environment variable TEST_WWW_URL');

export default defineConfig({
  testDir: 'tests',
  use: { baseURL },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
});
