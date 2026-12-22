import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { chooseFirstAnswer, startAttempt } from "./attempt-helpers.js";
import { register, uniqueUsername } from "./helpers.js";
import { test } from "./role-fixtures.js";

/** WCAG 2.x A and AA rules that a machine can decide; the rest needs a person. */
async function expectAccessible(page: Page, screen: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const findings = violations.flatMap(({ id, nodes }) =>
    nodes.map(node => `${id}: ${node.target.join(" ")}`)
  );
  expect.soft(findings, screen).toEqual([]);
}

test("the guest's screens pass the automated WCAG checks", async ({ page }) => {
  for (const [hash, ready] of [
    ["#/", page.locator(".quiz-card").first()],
    ["#/quizzes", page.locator(".quiz-card").first()],
    ["#/login", page.getByLabel("Пароль", { exact: true })],
    ["#/signup", page.getByLabel("Повторіть пароль", { exact: true })],
    ["#/settings", page.getByRole("heading", { level: 1 })]
  ] as const) {
    await page.goto(`/${hash}`);
    await expect(ready).toBeVisible();
    await expectAccessible(page, hash);
  }
});

test("the reader's screens pass the automated WCAG checks", async ({ page }, testInfo) => {
  await register(page, uniqueUsername(testInfo, "axe"), "Accessible1!");
  await startAttempt(page);
  await chooseFirstAnswer(page);
  await expectAccessible(page, "attempt");
  page.on("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Завершити тест" }).click();
  await expect(page.getByRole("heading", { name: "Ваш результат" })).toBeVisible();
  await expect(page.locator(".toast")).toHaveCount(0);
  await expectAccessible(page, "completion");
  await page.getByRole("link", { name: "Історія результатів" }).click();
  await expect(page.locator(".result-row")).toHaveCount(1);
  await expectAccessible(page, "results");
  await page.getByTitle("Відкрити профіль").click();
  await expect(page.getByRole("heading", { name: "Endtoend Student" })).toBeVisible();
  await expectAccessible(page, "profile");
});

test("the administration panel passes the automated WCAG checks", async ({ administrator }) => {
  await administrator.goto("/#/admin");
  await expect(administrator.locator(".admin-table__row").first()).toBeVisible();
  await expect(administrator.locator(".toast")).toHaveCount(0);
  await expectAccessible(administrator, "admin");
});
