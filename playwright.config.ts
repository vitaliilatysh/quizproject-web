import { defineConfig, devices } from "@playwright/test";

const webBaseUrl = process.env["E2E_WEB_URL"] || "http://127.0.0.1:4173";
// Opt-in, because it needs a browser that only e2e.yml installs. The published
// image checks run this same config with Chromium alone.
const withWebkit = process.env["E2E_WEBKIT"] === "1";
const apiBaseUrl = process.env["E2E_API_URL"] || webBaseUrl;

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/setup-catalogue.ts",
  fullyParallel: false,
  workers: 2,
  retries: process.env["CI"] ? 1 : 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000
  },
  reporter: process.env["CI"]
    ? [["github"], ["html", { open: "never" }]]
    : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: webBaseUrl,
    storageState: {
      cookies: [],
      origins: [
        {
          origin: webBaseUrl,
          localStorage: [{ name: "quizproject.apiUrl", value: apiBaseUrl }]
        }
      ]
    },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "retain-on-failure"
  },
  webServer: {
    command: "npm run dev",
    url: webBaseUrl,
    reuseExistingServer: !process.env["CI"],
    timeout: 120_000
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] }
    },
    ...(withWebkit
      ? [{ name: "webkit", testMatch: "mobile-journey.spec.ts", use: { ...devices["Desktop Safari"] } }]
      : [])
  ]
});
