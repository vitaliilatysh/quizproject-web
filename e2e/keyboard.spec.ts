import { expect, test, type Locator, type Page } from "./coverage-fixtures.js";
import { startAttempt } from "./attempt-helpers.js";
import { register, uniqueUsername } from "./helpers.js";

/** Tab until the target has focus, as a reader without a pointer would. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let presses = 0; presses < 60; presses += 1) {
    if (await target.evaluate(element => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("The control was not reached with the Tab key.");
}

test("the skip link moves to the content without leaving the page", async ({ page }) => {
  await page.goto("/#/quizzes");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const title = await page.title();
  await page.keyboard.press("Tab");
  await expect(page.locator(".skip-link")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main")).toBeFocused();
  await expect(page).toHaveURL(url => url.hash === "#/quizzes");
  expect(await page.title()).toBe(title);
});

test("a reader signs in and finishes a quiz with the keyboard alone", async ({ page }, testInfo) => {
  const username = uniqueUsername(testInfo, "keys");
  const password = "KeyboardPass1!";
  await register(page, username, password);
  await page.getByRole("button", { name: "Вийти", exact: true }).click();
  await page.goto("/#/login");

  await tabTo(page, page.getByLabel("Логін", { exact: true }));
  await page.keyboard.type(username);
  await page.keyboard.press("Tab");
  await page.keyboard.type(password);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#\/quizzes$/);

  const attempt = await startAttempt(page, undefined, async button => {
    await tabTo(page, button);
    await page.keyboard.press("Enter");
  });

  const answer = page.getByRole("checkbox").first();
  await tabTo(page, answer);
  await page.keyboard.press("Space");
  await expect(answer).toBeChecked();
  // The native box is invisible, so the outline is all that shows where focus is.
  await expect(page.locator("label.answer-option").first()).toHaveCSS("outline-style", "solid");

  page.on("dialog", dialog => dialog.accept());
  await tabTo(page, page.getByRole("button", { name: "Завершити тест" }));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Ваш результат" })).toBeVisible();
  await expect(page).toHaveURL(url => url.hash === `#/attempt/${attempt.attemptId}`);
});
