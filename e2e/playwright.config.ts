import { defineConfig } from '@playwright/test';

// Run only through e2e/run.sh: in a Playwright container inside the stand container's network namespace.
export default defineConfig({
  testDir: '.',
  timeout: 90_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.BASE_URL ?? 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
    // The guest's player starts when the room plays, without a click of its own: as a browser that has seen the
    // site before would allow.
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
  },
});
