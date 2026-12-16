import { defineConfig } from 'orval';

// Generates the typed API client from the running backend's OpenAPI schema.
process.loadEnvFile('.env');
const api = process.env.API_URL;
if (!api) throw new Error('Missing required environment variable API_URL');

export default defineConfig({
  waypoint: {
    input: { target: `${api}/api/schema` },
    output: {
      target: 'src/api/generated/waypoint.ts',
      client: 'fetch',
      baseUrl: '',
      clean: true,
    },
  },
});
