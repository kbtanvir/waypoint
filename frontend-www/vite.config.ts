import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

function required(env: Record<string, string>, key: string): string {
  const value = env[key];
  if (!value) throw new Error(`Missing required environment variable ${key}`);
  return value;
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: Number(required(env, 'PORT')),
      strictPort: true,
      // Same origin in dev and prod: the app calls relative /api.
      proxy: { '/api': required(env, 'API_URL') },
    },
  };
});
