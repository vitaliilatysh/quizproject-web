import { test as base } from "@playwright/test";
import { resolve } from "node:path";
import { BrowserCoverage } from "./coverage-collector.js";

export * from "@playwright/test";

export const test = base.extend<{ coverageAudit: void }, { browserCoverage: BrowserCoverage | undefined }>({
  browserCoverage: [
    async ({ browser, browserName }, use, workerInfo) => {
      if (process.env["PW_CODE_COVERAGE"] !== "1") return use(undefined);
      if (browserName !== "chromium") throw new Error("Native browser coverage requires Chromium");
      const coverage = new BrowserCoverage(
        browser,
        resolve("coverage-e2e/raw", `worker-${workerInfo.workerIndex}`)
      );
      try {
        await use(coverage);
      } finally {
        await coverage.finish();
      }
    },
    { scope: "worker", auto: true }
  ],
  coverageAudit: [
    async ({ context, browserCoverage }, use) => {
      browserCoverage?.assertContext(context);
      await use();
    },
    { auto: true }
  ]
});
