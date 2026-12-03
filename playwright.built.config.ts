import { defineConfig, devices } from "@playwright/test";

const E2E_PORT = 3211;
const baseURL = `http://127.0.0.1:${E2E_PORT}`;

export default defineConfig({
  expect: { timeout: 10_000 },
  fullyParallel: false,
  outputDir: "test-results/built",
  projects: [
    {
      name: "chromium-built",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  reporter: [["list"], ["html", { open: "never" }]],
  testDir: "./test/e2e",
  testMatch: "**/*.built.spec.ts",
  timeout: 45_000,
  use: {
    baseURL,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `node_modules/.bin/next start --hostname 127.0.0.1 --port ${E2E_PORT}`,
    env: {
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_SITE_URL: baseURL,
    },
    reuseExistingServer: false,
    timeout: 60_000,
    url: baseURL,
  },
  workers: 1,
});
