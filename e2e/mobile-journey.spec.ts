import { devices, expect, test, type Page } from "./coverage-fixtures.js";
import { chooseFirstAnswer, startAttempt } from "./attempt-helpers.js";
import { login, register, uniqueUsername } from "./helpers.js";

// The size and touch of a phone, in whichever engine the project runs. The
// device's own browser choice is dropped, because a file cannot change it.
const { defaultBrowserType: _engine, ...phone } = devices["iPhone 15"]!;
test.use(phone);

/** Content wider than the screen is content a phone reader has to hunt for. */
async function expectNoSidewaysScroll(page: Page): Promise<void> {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  ).toBeLessThanOrEqual(0);
}

test("a phone reader signs in, takes a quiz and finds the result", async ({ page }, testInfo) => {
  const username = uniqueUsername(testInfo, "phone");
  const password = "PhonePass123!";
  await register(page, username, password);
  await expectNoSidewaysScroll(page);
  await page.getByRole("button", { name: "Вийти", exact: true }).tap();
  await login(page, username, password);

  const attempt = await startAttempt(page, undefined, button => button.tap());
  await expectNoSidewaysScroll(page);
  await expect(page.locator(".timer-card strong")).toBeInViewport();
  await chooseFirstAnswer(page);
  await page.reload();
  await expect(page.getByRole("heading", { name: `Тест #${attempt.quizId}` })).toBeVisible();
  await expect(page.getByRole("checkbox").first()).toBeChecked();

  page.on("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Завершити тест" }).tap();
  await expect(page.getByRole("heading", { name: "Ваш результат" })).toBeVisible();
  await expectNoSidewaysScroll(page);

  await page.getByRole("link", { name: "Історія результатів" }).tap();
  await expect(page.locator(".result-row")).toHaveCount(1);
  const score = page.locator(".result-row .score-badge");
  await score.scrollIntoViewIfNeeded();
  await expect(score).toBeInViewport({ ratio: 1 });
  await expectNoSidewaysScroll(page);
});
