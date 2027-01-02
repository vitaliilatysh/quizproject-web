import { defineConfig, devices } from "@playwright/test";
import baseline from "./playwright.config.js";

export default defineConfig(baseline, {
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }]
});
