import { expect, test } from "./coverage-fixtures.js";
import { completeEmptyAttempt } from "./attempt-helpers.js";
import { authenticatedApi, login, register, registerViaApi, uniqueUsername } from "./helpers.js";
import { holdNextResponse, settleReleasedResponse } from "./held-response.js";

for (const outcome of ["success", "401"] as const) {
  test(`a previous reader's late profile ${outcome} cannot replace or sign out the current reader`, async ({
    page,
    request,
    baseURL
  }, testInfo) => {
    const first = uniqueUsername(testInfo, "old");
    const next = uniqueUsername(testInfo, "new");
    const password = "RaceProfile123!";
    await registerViaApi(request, process.env["E2E_API_URL"] || baseURL!, next, password);
    await register(page, first, password);
    const held = await holdNextResponse(page, "/api/v1/users/me", outcome === "401" ? 401 : undefined);
    try {
      await page.goto("/#/profile");
      expect((await held.started).status()).toBe(200);
      await page.goto("/#/quizzes");
      await page.getByRole("button", { name: "Вийти", exact: true }).click();
      await expect(page).toHaveURL(url => url.hash === "#/");
      await login(page, next, password);
      await page.getByTitle("Відкрити профіль").click();
      await expect(page.getByText(`@${next}`, { exact: true })).toBeVisible();
      held.release();
      await held.finished;
      await settleReleasedResponse(page);
      await expect(page.getByText(`@${next}`, { exact: true })).toBeVisible();
      await expect(page.getByText(`@${first}`, { exact: true })).toHaveCount(0);
      await expect(page).toHaveURL(url => url.hash === "#/profile");
      await expect(page.locator(".toast--error")).toHaveCount(0);
      expect(
        await page.evaluate(() => JSON.parse(sessionStorage.getItem("quizproject.session")!).username)
      ).toBe(next);
    } finally {
      held.release();
    }
  });

  test(`an old result ${outcome} cannot overwrite fresh history after the same reader signs back in`, async ({
    page
  }, testInfo) => {
    const username = uniqueUsername(testInfo, "again");
    const password = "RaceHistory123!";
    await register(page, username, password);
    await completeEmptyAttempt(page);
    const held = await holdNextResponse(page, "/api/v1/results/me", outcome === "401" ? 401 : undefined);
    try {
      await page.goto("/#/results");
      const original = await held.started;
      expect(original.status()).toBe(200);
      expect(await original.json()).toHaveLength(1);
      await page.goto("/#/quizzes");
      await page.getByRole("button", { name: "Вийти", exact: true }).click();
      await expect(page).toHaveURL(url => url.hash === "#/");
      await login(page, username, password);
      await completeEmptyAttempt(page);
      await page.goto("/#/results");
      await expect(page.locator(".result-row")).toHaveCount(2);
      await expect(page.locator(".result-summary strong").first()).toHaveText("2");
      held.release();
      await held.finished;
      await settleReleasedResponse(page);
      await expect(page.locator(".result-row")).toHaveCount(2);
      await expect(page.locator(".result-summary strong").first()).toHaveText("2");
      await expect(page).toHaveURL(url => url.hash === "#/results");
      await expect(page.getByTitle("Відкрити профіль")).toContainText(username);
      await expect(page.locator(".toast--error")).toHaveCount(0);
    } finally {
      held.release();
    }
  });

  test(`a late refresh ${outcome} from a signed-out session cannot replace a new login`, async ({
    page,
    request,
    baseURL
  }, testInfo) => {
    await page.clock.install();
    const first = uniqueUsername(testInfo, "refold");
    const next = uniqueUsername(testInfo, "refnew");
    const password = "RaceRefresh123!";
    await registerViaApi(request, process.env["E2E_API_URL"] || baseURL!, next, password);
    await register(page, first, password);
    const held = await holdNextResponse(page, "/api/v1/auth/refresh", outcome === "401" ? 401 : undefined);
    try {
      await page.clock.runFor(8_000);
      expect((await held.started).status()).toBe(200);
      await page.getByRole("button", { name: "Вийти", exact: true }).click();
      await expect(page).toHaveURL(url => url.hash === "#/");
      await login(page, next, password);
      const current = await authenticatedApi(page);
      held.release();
      await held.finished;
      // The fake clock owns animation frames in this test.
      await page.clock.runFor(100);
      expect(await authenticatedApi(page)).toEqual(current);
      await expect(page.getByTitle("Відкрити профіль")).toContainText(next);
      await page.getByTitle("Відкрити профіль").click();
      await expect(page.getByText(`@${next}`, { exact: true })).toBeVisible();
      await expect(page.locator(".toast--error")).toHaveCount(0);
    } finally {
      held.release();
    }
  });
}
