// First-run setup for local development: Python deps, the Playwright browser, and
// .env files copied from their examples (never overwriting one that exists).
import { execSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';

for (const dir of ['backend', 'frontend-www']) {
  const env = `${dir}/.env`;
  if (existsSync(env)) console.log(`${env} exists, kept`);
  else {
    copyFileSync(`${dir}/.env.example`, env);
    console.log(`${env} created from ${dir}/.env.example`);
  }
}
execSync('uv sync', { cwd: 'backend', stdio: 'inherit' });
execSync('pnpm exec playwright install chromium', { cwd: 'playwright', stdio: 'inherit' });
