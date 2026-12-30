import { expect } from "@playwright/test";
import { adminSection } from "./admin-helpers.js";
import { submitAndExpectApiResponse, uniqueUsername } from "./helpers.js";
import { test } from "./role-fixtures.js";
import type { Quiz } from "../src/types.js";

for (const action of ["rename", "archive"] as const) {
  test(`the catalogue revalidates its cached rows after an administrator ${action}`, async ({
    administrator,
    timedQuiz
  }, testInfo) => {
    const page = administrator;
    const name = `Fresh ${uniqueUsername(testInfo, "quiz")}`;
    const quiz = await timedQuiz(name, 5, "Catalogue freshness");
    await page.goto("/#/quizzes");
    const origin = await page.evaluate(() => performance.timeOrigin);
    const matches = (url: URL) =>
      url.pathname === "/api/v1/quizzes" && url.searchParams.get("search") === name;
    const initial = page.waitForResponse(response => matches(new URL(response.url())));
    await page.getByPlaceholder("Пошук за назвою або предметом").fill(name);
    expect(((await (await initial).json()) as Quiz[]).map(row => row.id)).toEqual([quiz.id]);
    await expect(page.locator(".quiz-card").getByRole("heading", { name, exact: true })).toBeVisible();
    // Hash navigation deliberately preserves React state and the HTTP cache.
    await page.goto("/#/admin");
    const panel = adminSection(page, "Тести");
    const row = panel.locator(".admin-table__row").filter({ has: page.getByText(name, { exact: true }) });
    const renamed = `${name} next`;
    if (action === "rename") {
      await row.getByRole("button", { name: "Редагувати", exact: true }).click();
      await panel.getByLabel("Назва", { exact: true }).fill(renamed);
      await submitAndExpectApiResponse(
        page,
        panel.getByRole("button", { name: "Зберегти", exact: true }),
        `/api/v1/admin/quizzes/${quiz.id}`,
        200,
        "PUT"
      );
      await expect(
        panel.locator(".admin-table__row").filter({ has: page.getByText(renamed, { exact: true }) })
      ).toBeVisible();
    } else {
      page.once("dialog", dialog => dialog.accept());
      await submitAndExpectApiResponse(
        page,
        row.getByRole("button", { name: "Архівувати", exact: true }),
        `/api/v1/admin/quizzes/${quiz.id}`,
        204,
        "DELETE"
      );
      await expect(row).toHaveCount(0);
    }
    const refreshed = page.waitForResponse(response => matches(new URL(response.url())));
    await page.goto("/#/quizzes");
    const response = await refreshed;
    expect(response.status()).toBe(200);
    const rows = (await response.json()) as Quiz[];
    if (action === "rename") {
      expect(rows.map(value => value.name)).toEqual([renamed]);
      await expect(page.locator(".quiz-card").getByRole("heading")).toHaveText(renamed);
    } else {
      expect(rows).toEqual([]);
      await expect(page.getByRole("heading", { name: "Нічого не знайдено" })).toBeVisible();
    }
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
  });
}
