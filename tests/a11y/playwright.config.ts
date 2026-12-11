import { defineConfig, devices } from '@playwright/test';

// Prüft die lokal gebaute Seite (public/) in Chromium, Firefox und WebKit,
// jeweils im Light- und im Dark-Mode.
const browsers = [
  { name: 'chromium', use: devices['Desktop Chrome'] },
  { name: 'firefox', use: devices['Desktop Firefox'] },
  { name: 'webkit', use: devices['Desktop Safari'] },
];
const schemes = ['light', 'dark'] as const;

export default defineConfig({
  testDir: '.',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI
    ? [['list'], ['github'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://localhost:4173',
    locale: 'de-DE',
  },
  projects: browsers.flatMap((b) =>
    schemes.map((colorScheme) => ({
      name: `${b.name}-${colorScheme}`,
      use: { ...b.use, colorScheme },
    })),
  ),
  webServer: {
    command: 'npm run serve',
    url: 'http://localhost:4173/sitemap.xml',
    reuseExistingServer: !process.env.CI,
  },
});
