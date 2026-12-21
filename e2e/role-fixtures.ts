import type { Page } from "@playwright/test";
import { login } from "./helpers.js";
import { test as base } from "./timed-quiz.js";

/** Independent browser storage keeps the administrator and student sessions separate. */
export const test = base.extend<{ administrator: Page }>({
  administrator: async ({ browser, baseURL, storageState, timezoneId }, use) => {
    const username = process.env["E2E_ADMIN_USERNAME"] ?? "";
    const password = process.env["E2E_ADMIN_PASSWORD"] ?? "";
    base.skip(!username || !password, "E2E administrator credentials are required");
    const context = await browser.newContext({
      baseURL: baseURL!,
      storageState: storageState!,
      ...(timezoneId === undefined ? {} : { timezoneId })
    });
    try {
      const administrator = await context.newPage();
      await login(administrator, username, password);
      await use(administrator);
    } finally {
      await context.close();
    }
  }
});
