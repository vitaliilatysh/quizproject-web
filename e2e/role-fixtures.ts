import type { Browser, BrowserContext, Page } from "@playwright/test";
import { login } from "./helpers.js";
import { test as base } from "./timed-quiz.js";

type ContextOptions = Parameters<Browser["newContext"]>[0];

/** Browser storage of its own, so nothing signed in here is shared with `page`. */
async function withOwnContext(
  browser: Browser,
  options: ContextOptions,
  use: (context: BrowserContext) => Promise<void>
): Promise<void> {
  const context = await browser.newContext(options);
  try {
    await use(context);
  } finally {
    await context.close();
  }
}

export const test = base.extend<{ administrator: Page; secondDevice: Page; ownContext: ContextOptions }>({
  ownContext: async ({ baseURL, storageState, timezoneId }, use) => {
    await use({
      baseURL: baseURL!,
      storageState: storageState!,
      ...(timezoneId === undefined ? {} : { timezoneId })
    });
  },
  administrator: async ({ browser, ownContext }, use) => {
    const username = process.env["E2E_ADMIN_USERNAME"] ?? "";
    const password = process.env["E2E_ADMIN_PASSWORD"] ?? "";
    base.skip(!username || !password, "E2E administrator credentials are required");
    await withOwnContext(browser, ownContext, async context => {
      const administrator = await context.newPage();
      await login(administrator, username, password);
      await use(administrator);
    });
  },
  /** The same reader's other device: signed out until the test signs it in. */
  secondDevice: async ({ browser, ownContext }, use) => {
    await withOwnContext(browser, ownContext, async context => use(await context.newPage()));
  }
});
