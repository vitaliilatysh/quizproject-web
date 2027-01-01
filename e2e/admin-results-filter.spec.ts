import { expect, type Page } from "@playwright/test";
import { adminSection } from "./admin-helpers.js";
import { completeEmptyAttempt, readOwnResults, seedResultHistory } from "./attempt-helpers.js";
import { authenticatedApi, submitAndExpectApiResponse, uniqueUsername } from "./helpers.js";
import { expectPager, readPage } from "./pagination-helpers.js";
import { test } from "./role-fixtures.js";
import type { AdminResult } from "../src/types.js";

// The administrator context must convert a non-UTC datetime-local value into
// the UTC instant accepted by Spring; the server clock and records remain real.
test.use({ timezoneId: "Europe/Kyiv" });

interface Range {
  from: string | null;
  to: string | null;
}
const unbounded: Range = { from: null, to: null };

test("a subject created during a pending result read refreshes after that read", async ({
  administrator
}, testInfo) => {
  const page = administrator;
  await loadResults(page, 0, unbounded, () => page.goto("/#/admin"));
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const pattern = "**/api/v1/admin/results?*";
  await page.route(pattern, async route => {
    await held;
    await route.continue();
  });
  const name = `Queue ${uniqueUsername(testInfo, "sub")}`;
  let subjectId: number | undefined;
  try {
    const waiting = page.waitForRequest(
      request => new URL(request.url()).pathname === "/api/v1/admin/results"
    );
    await fillDate(page, "Від", new Date(Date.now() + 864000000).toISOString());
    await waiting;
    const panel = adminSection(page, "Предмети");
    const row = panel.locator(".admin-list__row").filter({ has: page.getByText(name, { exact: true }) });
    await panel.getByPlaceholder("Новий предмет").fill(name);
    const response = await submitAndExpectApiResponse(
      page,
      panel.getByRole("button", { name: "Додати", exact: true }),
      "/api/v1/admin/subjects",
      201
    );
    subjectId = ((await response.json()) as { id: number }).id;
    await expect(row).toHaveCount(0);
    release();
    await expect(row).toBeVisible();
    await expect(panel.getByPlaceholder("Новий предмет")).toHaveValue("");
  } finally {
    release();
    await page.unroute(pattern);
    if (subjectId !== undefined) {
      const session = await authenticatedApi(page);
      expect(
        (
          await page.request.delete(`${session.apiUrl}/api/v1/admin/subjects/${subjectId}`, {
            headers: session.headers
          })
        ).status()
      ).toBe(204);
    }
  }
});

test("an invalid date range stays editable and correction reloads only results", async ({
  administrator
}) => {
  const page = administrator;
  await loadResults(page, 0, unbounded, () => page.goto("/#/admin"));
  let otherReads = 0;
  let resultReads = 0;
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/v1/admin/results") resultReads += 1;
    else if (path.startsWith("/api/v1/admin/") && request.method() === "GET") otherReads += 1;
  });
  const from = new Date(Date.now() + 864000000).toISOString().replace(/\.\d{3}Z$/, ".000Z");
  await loadResults(page, 0, { from, to: null }, () => fillDate(page, "Від", from));
  const before = resultReads;
  await fillDate(page, "До", new Date(Date.parse(from) - 86400000).toISOString());
  const panel = adminSection(page, "Усі результати");
  await expect(panel.getByRole("alert")).toContainText("Дата «Від» має бути не пізніше дати «До».");
  await expect(panel.getByLabel("До", { exact: true })).toBeVisible();
  await expect(adminSection(page, "Предмети")).toBeVisible();
  expect(resultReads).toBe(before);
  const to = new Date(Date.parse(from) + 86400000).toISOString();
  const corrected = await loadResults(page, 0, { from, to }, () => fillDate(page, "До", to));
  expect(corrected.total).toBe(0);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(otherReads).toBe(0);
});

test("an unavailable results endpoint keeps the admin panel usable and retries locally", async ({
  administrator
}) => {
  const page = administrator;
  let failing = true;
  await page.route("**/api/v1/admin/results?*", route =>
    failing
      ? route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ message: "Results unavailable" })
        })
      : route.continue()
  );
  await page.goto("/#/admin");
  const panel = adminSection(page, "Усі результати");
  await expect(panel.getByRole("alert")).toContainText("Results unavailable");
  await expect(adminSection(page, "Предмети")).toBeVisible();
  await expect(adminSection(page, "Користувачі")).toBeVisible();
  failing = false;
  await loadResults(page, 0, unbounded, () =>
    panel.getByRole("button", { name: "Повторити", exact: true }).click()
  );
  await expect(panel.getByRole("alert")).toHaveCount(0);
});

async function fillDate(page: Page, label: "Від" | "До", instant: string): Promise<void> {
  const local = await page.evaluate(value => {
    const date = new Date(value);
    const pad = (number: number) => String(number).padStart(2, "0");
    const seconds = date.getSeconds() === 0 ? "" : `:${pad(date.getSeconds())}`;
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}${seconds}`;
  }, instant);
  await adminSection(page, "Усі результати").getByLabel(label, { exact: true }).fill(local);
}

async function loadResults(page: Page, number: number, range: Range, navigate: () => Promise<unknown>) {
  const pending = page.waitForResponse(candidate => {
    const url = new URL(candidate.url());
    return (
      url.pathname === "/api/v1/admin/results" &&
      url.searchParams.get("page") === String(number) &&
      url.searchParams.get("from") === range.from &&
      url.searchParams.get("to") === range.to
    );
  });
  await navigate();
  const result = await readPage<AdminResult>(await pending, number);
  for (const row of result.rows) {
    const time = Date.parse(row.completedAt);
    if (range.from !== null) expect(time).toBeGreaterThanOrEqual(Date.parse(range.from));
    if (range.to !== null) expect(time).toBeLessThanOrEqual(Date.parse(range.to));
  }
  const panel = adminSection(page, "Усі результати");
  await expect(panel).toBeVisible();
  await expect(panel.locator(".admin-table__row > div > strong")).toHaveText(
    result.rows.map(row => row.username)
  );
  await expect(panel.locator(".admin-table__row small")).toHaveText(
    result.rows.map(row => `${row.quizName} · спроба #${row.attemptId}`)
  );
  await expect(panel.locator(".admin-table__row > strong")).toHaveText(
    result.rows.map(row => `${row.score}%`)
  );
  const counter = page
    .locator(".admin-stats > div")
    .filter({ has: page.getByText("Результати", { exact: true }) });
  await expect(counter.locator("strong")).toHaveText(String(result.total));
  await expectPager(panel, "Результати", result);
  if (result.total === 0)
    await expect(panel.getByText("У вибраному діапазоні результатів немає.", { exact: true })).toBeVisible();
  return result;
}

async function allAdminResults(page: Page): Promise<AdminResult[]> {
  const session = await authenticatedApi(page);
  const rows: AdminResult[] = [];
  let pages = 1;
  for (let number = 0; number < pages; number += 1) {
    const response = await page.request.get(
      `${session.apiUrl}/api/v1/admin/results?page=${number}&size=100`,
      {
        headers: session.headers
      }
    );
    expect(response.status()).toBe(200);
    const totalPages = Number(response.headers()["x-total-pages"]);
    expect(Number.isSafeInteger(totalPages)).toBe(true);
    expect(totalPages).toBeGreaterThanOrEqual(0);
    if (number === 0) pages = totalPages;
    rows.push(...((await response.json()) as AdminResult[]));
  }
  return rows;
}

test("date filters include both exact bounds and exclude a later real result", async ({
  page,
  administrator
}, testInfo) => {
  const original = await seedResultHistory(page, testInfo);
  const target = Math.min(...original.map(row => Date.parse(row.completedAt)));
  // Persisted attempt timestamps use whole seconds. Move beyond this second
  // before creating the exclusion control, rather than changing any DB clock.
  expect(target % 1000).toBe(0);
  const session = await authenticatedApi(page);
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`${session.apiUrl}/api/v1/quizzes/summary`);
        expect(response.status()).toBe(200);
        return Date.parse(response.headers()["date"] ?? "");
      },
      { timeout: 10000, intervals: [100, 250, 500] }
    )
    .toBeGreaterThan(target + 1000);
  const later = await completeEmptyAttempt(page);
  const own = await readOwnResults(page);
  expect(own).toHaveLength(22);
  const outside = own.find(row => row.attemptId === later.attemptId)!;
  expect(Date.parse(outside.completedAt)).toBeGreaterThan(target);
  const expectedIds = own
    .filter(row => Date.parse(row.completedAt) === target)
    .map(row => row.attemptId)
    .toSorted((a, b) => a - b);
  expect(expectedIds.length).toBeGreaterThan(0);
  const boundary = new Date(target).toISOString();
  expect(await administrator.evaluate(value => new Date(value).getTimezoneOffset(), boundary)).not.toBe(0);
  await loadResults(administrator, 0, unbounded, () => administrator.goto("/#/admin"));
  await loadResults(administrator, 0, { from: boundary, to: null }, () =>
    fillDate(administrator, "Від", boundary)
  );
  const range = { from: boundary, to: boundary };
  let current = await loadResults(administrator, 0, range, () => fillDate(administrator, "До", boundary));
  const matched = [...current.rows];
  const panel = adminSection(administrator, "Усі результати");
  while (current.number < current.pages - 1) {
    current = await loadResults(administrator, current.number + 1, range, () =>
      panel.getByRole("button", { name: "Далі", exact: true }).click()
    );
    matched.push(...current.rows);
  }
  const ownIds = new Set(own.map(row => row.attemptId));
  expect(
    matched
      .filter(row => ownIds.has(row.attemptId))
      .map(row => row.attemptId)
      .toSorted((a, b) => a - b)
  ).toEqual(expectedIds);
  expect(matched.map(row => row.attemptId)).not.toContain(later.attemptId);
  const all = await allAdminResults(administrator);
  const latest = Math.max(...all.map(row => Date.parse(row.completedAt)));
  const futureFrom = new Date(latest + 86400000).toISOString();
  const futureTo = new Date(latest + 172800000).toISOString();
  await loadResults(administrator, 0, { from: boundary, to: futureTo }, () =>
    fillDate(administrator, "До", futureTo)
  );
  const empty = await loadResults(administrator, 0, { from: futureFrom, to: futureTo }, () =>
    fillDate(administrator, "Від", futureFrom)
  );
  expect(empty.total).toBe(0);
});

for (const edge of ["from", "to"] as const) {
  test(`changing ${edge} on result page two resets paging and clearing restores the list`, async ({
    page,
    administrator
  }, testInfo) => {
    await seedResultHistory(page, testInfo);
    const all = await allAdminResults(administrator);
    expect(all.length).toBeGreaterThanOrEqual(21);
    const times = all.map(row => Date.parse(row.completedAt));
    const instant = new Date(
      edge === "from" ? Math.max(...times) + 86400000 : Math.min(...times) - 86400000
    ).toISOString();
    const first = await loadResults(administrator, 0, unbounded, () => administrator.goto("/#/admin"));
    expect(first.total).toBeGreaterThanOrEqual(21);
    const panel = adminSection(administrator, "Усі результати");
    const second = await loadResults(administrator, 1, unbounded, () =>
      panel.getByRole("button", { name: "Далі", exact: true }).click()
    );
    expect(second.rows.length).toBeGreaterThan(0);
    const range = { ...unbounded, [edge]: instant };
    const label = edge === "from" ? "Від" : "До";
    const empty = await loadResults(administrator, 0, range, () => fillDate(administrator, label, instant));
    expect(empty.total).toBe(0);
    const restored = await loadResults(administrator, 0, unbounded, () =>
      panel.getByLabel(label, { exact: true }).fill("")
    );
    expect(restored.total).toBeGreaterThanOrEqual(21);
    expect(restored.rows).toHaveLength(20);
  });
}
