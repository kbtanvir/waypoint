import { defineConfig } from 'vitest/config';

export default defineConfig({
  // A zone far from the trip: formatting must never depend on the machine's zone.
  test: { include: ['src/**/*.test.ts'], env: { TZ: 'Asia/Tokyo' } },
});
