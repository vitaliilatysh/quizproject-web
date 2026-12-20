import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { authenticatedApi, BASELINE_QUIZ_ID, login, register, uniqueUsername } from "./helpers.js";
import type { AdminResult, Result } from "../src/types.js";

async function seedHistory(page: Page, testInfo: TestInfo): Promise<number[]> {
  await register(page, uniqueUsername(testInfo, "pages"), "PaginationPass123!");
  const created: number[] = [];
  // One private reader owns exactly one row more than a page. Other tests may
  // add results concurrently without changing this reader's pagination.
  for (let index = 0; index < 21; index += 1) {
    let session = await authenticatedApi(page);
    const started = await page.request.post(`${session.apiUrl}/api/v1/quizzes/${BASELINE_QUIZ_ID}/attempts`, {
      headers: session.headers
    });
    expect(started.status()).toBe(201);
    const { attemptId } = (await started.json()) as { attemptId: number };
    session = await authenticatedApi(page);
    const completed = await page.request.post(`${session.apiUrl}/api/v1/attempts/${attemptId}/complete`, {
      headers: session.headers,
      data: { answerIds: [] }
    });
    expect(completed.status()).toBe(200);
    created.push(attemptId);
  }
  return created;
}

test("result history navigates real pages and keeps totals independent of the visible rows", async ({
  page
}, testInfo) => {
  const created = await seedHistory(page, testInfo);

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
  await seedHistory(page, testInfo);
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
