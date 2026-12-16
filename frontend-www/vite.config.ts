import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

function required(env: Record<string, string>, key: string): string {
  const value = env[key];
  if (!value) throw new Error(`Missing required environment variable ${key}`);
  return value;
}

export default defineConfig(({ command, mode }) => {
  const plugins = [react(), tailwindcss()];
  // MapLibre alone is ~800 kB minified; one chunk is fine for a single-page app.
  const build = { chunkSizeWarningLimit: 1200 };
  // A production build needs no settings: the app calls relative /api, and whatever
  // serves it proxies that path (see nginx.conf).
  if (command === 'build') return { plugins, build };

  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins,
    build,
    server: {
      host: '127.0.0.1',
      port: Number(required(env, 'PORT')),
      strictPort: true,
      proxy: { '/api': required(env, 'API_URL') },
    },
  };
});
