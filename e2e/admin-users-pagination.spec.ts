import { expect } from "@playwright/test";
import { adminSection } from "./admin-helpers.js";
import { registerViaApi, uniqueSuffix } from "./helpers.js";
import { expectPager, readPage } from "./pagination-helpers.js";
import { test } from "./role-fixtures.js";
import type { AdminUser } from "../src/types.js";

test("administrator user paging preserves rows, counters and first/last-page controls", async ({
  administrator,
  request,
  baseURL
}, testInfo) => {
  const page = administrator;
  const apiUrl = process.env["E2E_API_URL"] || baseURL!;
  const prefix = `00${uniqueSuffix(testInfo)}`;
  const owned: string[] = [];
  // These 21 accounts sort before the suite's other readers. Registrations in
  // parallel tests cannot shift these owned rows while the pages are traversed.
  for (let index = 0; index < 21; index += 1) {
    const username = `${prefix}${String(index).padStart(2, "0")}`;
    await registerViaApi(request, apiUrl, username, "PagedAccount123!");
    owned.push(username);
  }
  const panel = adminSection(page, "Користувачі");
  async function load(number: number, navigate: () => Promise<unknown>) {
    const pending = page.waitForResponse(candidate => {
      const url = new URL(candidate.url());
      return url.pathname === "/api/v1/admin/users" && url.searchParams.get("page") === String(number);
    });
    await navigate();
    const result = await readPage<AdminUser>(await pending, number);
    expect(result.total).toBeGreaterThanOrEqual(21);
    await expect(panel).toBeVisible();
    await expect(panel.locator(".admin-table__row > div > strong")).toHaveText(
      result.rows.map(user => user.username)
    );
    await expect(panel.locator(".admin-table__row small")).toHaveText(result.rows.map(user => `#${user.id}`));
    const counter = page
      .locator(".admin-stats > div")
      .filter({ has: page.getByText("Користувачі", { exact: true }) });
    await expect(counter.locator("strong")).toHaveText(String(result.total));
    await expectPager(panel, "Користувачі", result);
    return result;
  }
  let current = await load(0, () => page.goto("/#/admin"));
  const seen = [...current.rows];
  while (current.number < current.pages - 1) {
    current = await load(current.number + 1, () =>
      panel.getByRole("button", { name: "Далі", exact: true }).click()
    );
    seen.push(...current.rows);
  }
  expect(
    seen
      .filter(user => owned.includes(user.username))
      .map(user => user.username)
      .toSorted()
  ).toEqual(owned.toSorted());
  while (current.number > 0)
    current = await load(current.number - 1, () =>
      panel.getByRole("button", { name: "Назад", exact: true }).click()
    );
  expect(current.number).toBe(0);
});
