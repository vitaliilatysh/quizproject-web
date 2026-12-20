// Automated WCAG 2.2 A/AA checks on every screen a reader or an administrator
// reaches, in the states that matter (form errors, an answered question, a
// result, populated history), plus a phone viewport and a keyboard-only quiz.
//
// axe finds roughly a third to a half of accessibility problems — names,
// roles, contrast, labels, landmarks, target size. It cannot judge whether a
// name makes sense or whether focus order is logical, which is why the
// keyboard test drives a whole attempt without the mouse.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import { startAttempt } from "./attempt-helpers.js";
import { fillRegistration, register, submitAndExpectApiResponse, uniqueUsername } from "./helpers.js";
import { test } from "./role-fixtures.js";

const WCAG_A_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

/** One line per violation: the screen, the rule, its impact and the offending elements. */
async function violations(page: Page, screen: string): Promise<string[]> {
  const { violations: found } = await new AxeBuilder({ page }).withTags(WCAG_A_AA).analyze();
  return found.map(
    violation =>
      `${screen}: ${violation.id} (${violation.impact}) ${violation.help} — ` +
      violation.nodes.map(node => node.target.join(" ")).join(", ")
  );
}

async function expectAccessible(page: Page, screen: string): Promise<void> {
  expect(await violations(page, screen), `${screen} has WCAG A/AA violations`).toEqual([]);
}

/** Press Tab, as a keyboard user would, until `target` has focus. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let presses = 0; presses < 40; presses += 1) {
    if (await target.evaluate(element => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target, "Tab never reached the element").toBeFocused();
}

test("public pages and their form errors meet WCAG 2.2 AA", async ({ page }) => {
  await page.goto("/#/");
  await expect(page.locator(".quiz-card").first()).toBeVisible();
  await expectAccessible(page, "home");

  await page.goto("/#/quizzes");
  await expect(page.locator(".quiz-card").first()).toBeVisible();
  await expectAccessible(page, "catalogue");

  await page.goto("/#/login");
  await page.getByLabel("Логін", { exact: true }).fill("nobody-here");
  await page.getByLabel("Пароль", { exact: true }).fill("WrongPass123!");
  await submitAndExpectApiResponse(
    page,
    page.getByRole("button", { name: "Увійти" }),
    "/api/v1/auth/login",
    401
  );
  await expect(page.getByRole("alert")).toBeVisible();
  await expectAccessible(page, "login with a refused password");

  await page.goto("/#/signup");
  await fillRegistration(page, "a11y-mismatch", "StartPass123!", "OtherPass123!");
  await page.getByRole("button", { name: "Створити обліковий запис" }).click();
  await expect(page.getByRole("alert")).toHaveText("Паролі не збігаються.");
  await expectAccessible(page, "signup with mismatched passwords");
});

test("a student's attempt, result, history and profile meet WCAG 2.2 AA", async ({ page }, testInfo) => {
  await register(page, uniqueUsername(testInfo, "a11y"), "Accessible123!");
  const attempt = await startAttempt(page);
  await page.locator("label.answer-option").first().click();
  await expectAccessible(page, "attempt with an answer chosen");

  page.once("dialog", dialog => dialog.accept());
  await submitAndExpectApiResponse(
    page,
    page.getByRole("button", { name: "Завершити тест" }),
    `/api/v1/attempts/${attempt.attemptId}/complete`,
    200
  );
  await expect(page.getByRole("heading", { name: "Ваш результат" })).toBeVisible();
  await expectAccessible(page, "result");

  await page.goto("/#/results");
  await expect(page.locator(".result-row").first()).toBeVisible();
  await expectAccessible(page, "result history");

  await page.goto("/#/profile");
  await expect(page.getByRole("heading", { name: "Змінити пароль" })).toBeVisible();
  await expectAccessible(page, "profile");
});

test("the administration panel meets WCAG 2.2 AA", async ({ administrator }) => {
  const loaded = administrator.waitForResponse(
    response => new URL(response.url()).pathname === "/api/v1/admin/results"
  );
  await administrator.goto("/#/admin");
  expect((await loaded).status()).toBe(200);
  await expect(administrator.locator("section.admin-card").first()).toBeVisible();
  await expectAccessible(administrator, "administration");
});

test("on a phone the catalogue and an attempt meet WCAG 2.2 AA", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page, uniqueUsername(testInfo, "a11yM"), "Accessible123!");
  await expect(page.locator(".quiz-card").first()).toBeVisible();
  await expectAccessible(page, "catalogue on a phone");

  await startAttempt(page);
  await expectAccessible(page, "attempt on a phone");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    "the attempt scrolls sideways on a phone"
  ).toBe(true);
});

test("a student can answer and submit a quiz with the keyboard alone", async ({ page }, testInfo) => {
  await register(page, uniqueUsername(testInfo, "a11yK"), "Accessible123!");
  const attempt = await startAttempt(page);

  const firstAnswer = page.locator("label.answer-option").first().getByRole("checkbox");
  await tabTo(page, firstAnswer);
  await page.keyboard.press("Space");
  await expect(firstAnswer).toBeChecked();

  const submit = page.getByRole("button", { name: "Завершити тест" });
  await tabTo(page, submit);
  page.once("dialog", dialog => dialog.accept());
  const [completed] = await Promise.all([
    page.waitForResponse(
      response => new URL(response.url()).pathname === `/api/v1/attempts/${attempt.attemptId}/complete`
    ),
    page.keyboard.press("Enter")
  ]);
  expect(completed.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Ваш результат" })).toBeVisible();
});
