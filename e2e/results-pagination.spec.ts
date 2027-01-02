import { expect, test } from "@playwright/test";
import { login } from "./helpers.js";
import { seedResultHistory } from "./attempt-helpers.js";
import type { AdminResult, Result } from "../src/types.js";

test("result history navigates real pages and keeps totals independent of the visible rows", async ({
  page
}, testInfo) => {
  const created = (await seedResultHistory(page, testInfo)).map(row => row.attemptId);

  async function loadPage(number: number, navigate: () => Promise<unknown>): Promise<Result[]> {
    const response = page.waitForResponse(candidate => {
      const url = new URL(candidate.url());
      return url.pathname === "/api/v1/results/me" && url.searchParams.get("page") === String(number);
    });
    await navigate();
    const result = await response;
    expect(result.status()).toBe(200);
    expect(new URL(result.url()).searchParams.get("size")).toBe("20");
    expect(result.headers()["x-page-number"]).toBe(String(number));
    expect(result.headers()["x-total-count"]).toBe("21");
    expect(result.headers()["x-total-pages"]).toBe("2");
    const rows = (await result.json()) as Result[];
    await expect(page.locator(".result-row small")).toHaveText(
      rows.map(row => `Тест #${row.quizId} · Спроба #${row.attemptId}`)
    );
    await expect(page.locator(".result-summary strong").first()).toHaveText("21");
    return rows;
  }

  const first = await loadPage(0, () => page.goto("/#/results"));
  expect(first).toHaveLength(20);
  const next = page.getByRole("button", { name: "Далі", exact: true });
  const previous = page.getByRole("button", { name: "Назад", exact: true });
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
  await expect(page.locator(".pager__status")).toHaveText("Спроби 1–20 з 21");

  const last = await loadPage(1, () => next.click());
  expect(last).toHaveLength(1);
  expect([...first, ...last].map(row => row.attemptId).toSorted((a, b) => a - b)).toEqual(
    created.toSorted((a, b) => a - b)
  );
  await expect(next).toBeDisabled();
  await expect(previous).toBeEnabled();
  await expect(page.locator(".pager__status")).toHaveText("Спроби 21–21 з 21");

  const returned = await loadPage(0, () => previous.click());
  expect(returned.map(row => row.attemptId)).toEqual(first.map(row => row.attemptId));
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
  await expect(page.locator(".pager__status")).toHaveText("Спроби 1–20 з 21");
});

test("an administrator moves between real result pages and sees each API page in the panel", async ({
  page
}, testInfo) => {
  const username = process.env["E2E_ADMIN_USERNAME"] ?? "";
  const password = process.env["E2E_ADMIN_PASSWORD"] ?? "";
  test.skip(!username || !password, "E2E administrator credentials are required");
  await seedResultHistory(page, testInfo);
  await page.getByRole("button", { name: "Вийти", exact: true }).click();
  await expect(page).toHaveURL(url => url.hash === "#/");
  await login(page, username, password);
  const panel = page.locator("section.admin-card").filter({
    has: page.getByRole("heading", { name: "Усі результати", exact: true })
  });

  async function loadPage(number: number, navigate: () => Promise<unknown>): Promise<AdminResult[]> {
    const response = page.waitForResponse(candidate => {
      const url = new URL(candidate.url());
      return url.pathname === "/api/v1/admin/results" && url.searchParams.get("page") === String(number);
    });
    await navigate();
    const result = await response;
    expect(result.status()).toBe(200);
    expect(new URL(result.url()).searchParams.get("size")).toBe("20");
    expect(result.headers()["x-page-number"]).toBe(String(number));
    expect(Number(result.headers()["x-total-count"])).toBeGreaterThanOrEqual(21);
    const rows = (await result.json()) as AdminResult[];
    // Other readers can finish quizzes during this test. Compare the UI with
    // each actual response instead of assuming a fixed global result count.
    await expect(panel.locator(".admin-table__row > div > strong")).toHaveText(rows.map(row => row.username));
    await expect(panel.locator(".admin-table__row small")).toHaveText(
      rows.map(row => `${row.quizName} · спроба #${row.attemptId}`)
    );
    return rows;
  }

  expect(await loadPage(0, () => page.goto("/#/admin"))).toHaveLength(20);
  const next = panel.getByRole("button", { name: "Далі", exact: true });
  const previous = panel.getByRole("button", { name: "Назад", exact: true });
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
  const second = await loadPage(1, () => next.click());
  expect(second.length).toBeGreaterThan(0);
  expect(second.length).toBeLessThanOrEqual(20);
  await expect(previous).toBeEnabled();
  expect(await loadPage(0, () => previous.click())).toHaveLength(20);
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
});

test("an empty last result page returns to an existing page and refreshes its totals once", async ({
  page
}, testInfo) => {
  const history = await seedResultHistory(page, testInfo);
  const remaining = history.slice(0, 20);
  const pages: number[] = [];
  let summaries = 0;
  let shrunk = false;
  // Archiving preserves real result history. Simulate a shrinking API dataset
  // at the HTTP boundary rather than deleting another test's data or inventing
  // a production purge endpoint. The initial 21 rows are real completed attempts.
  await page.route("**/api/v1/results/me?*", async route => {
    const number = Number(new URL(route.request().url()).searchParams.get("page"));
    pages.push(number);
    if (number === 1) shrunk = true;
    const response = await route.fetch();
    if (!shrunk) return route.fulfill({ response });
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        "x-page-number": String(number),
        "x-page-size": "20",
        "x-total-count": "20",
        "x-total-pages": "1"
      },
      json: number === 1 ? [] : remaining
    });
  });
  await page.route("**/api/v1/results/me/summary", async route => {
    summaries += 1;
    const response = await route.fetch();
    if (!shrunk) return route.fulfill({ response });
    await route.fulfill({
      response,
      json: { totalAttempts: 20, averageScore: 0, bestScore: 0 }
    });
  });
  await page.goto("/#/results");
  await expect(page.locator(".result-row")).toHaveCount(20);
  await expect(page.locator(".result-summary strong").first()).toHaveText("21");
  await page.getByRole("button", { name: "Далі", exact: true }).click();
  await expect(page.locator(".pager__status")).toHaveText("Спроби 1–20 з 20");
  await expect(page.locator(".result-row small")).toHaveText(
    remaining.map(row => `Тест #${row.quizId} · Спроба #${row.attemptId}`)
  );
  await expect(page.locator(".result-summary strong")).toHaveText(["20", "0%", "0%"]);
  await expect(page.getByRole("button", { name: "Назад", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Далі", exact: true })).toBeDisabled();
  expect(pages).toEqual([0, 1, 0]);
  expect(summaries).toBe(2);
  await expect(page.getByRole("heading", { name: "Історія ще порожня" })).toHaveCount(0);
});
