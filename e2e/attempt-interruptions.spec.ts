import { expect } from "@playwright/test";
import { chooseFirstAnswer, draft, startAttempt } from "./attempt-helpers.js";
import { login, register, uniqueUsername } from "./helpers.js";
import { test } from "./timed-quiz.js";
import type { AttemptCompletion } from "../src/types.js";

// Connections that break after the server has acted, or at the one moment
// nobody is there to try again. In each case the API is the real one: only the
// delivery of a request or a response is cut.

test("a completion whose response was lost still leads to the saved result", async ({ page }, testInfo) => {
  await register(page, uniqueUsername(testInfo, "lostdone"), "LostResponse1!");
  const attempt = await startAttempt(page);
  await chooseFirstAnswer(page);

  const statuses: number[] = [];
  let saved: AttemptCompletion | undefined;
  await page.route(`**/api/v1/attempts/${attempt.attemptId}/complete`, async route => {
    const response = await route.fetch();
    statuses.push(response.status());
    if (statuses.length > 1) return route.fulfill({ response });
    saved = (await response.json()) as AttemptCompletion;
    await route.abort("connectionreset");
  });
  page.on("dialog", dialog => dialog.accept());
  const submit = page.getByRole("button", { name: "Завершити тест" });
  await submit.click();
  await expect(page.locator(".toast--error")).toBeVisible();
  await expect(submit).toBeEnabled();

  // The API has the result already, so the second submission is refused. The
  // reader must be shown that result rather than the refusal.
  await submit.click();
  await expect(page.getByRole("heading", { name: "Ваш результат" })).toBeVisible();
  expect(statuses).toEqual([200, 409]);
  await expect(page.locator(".completion__score")).toHaveText(`${saved!.score}%`);
  await expect.poll(() => draft(page, attempt.attemptId)).toBeNull();
});

test("an automatic submission that fails is sent again before the deadline", async ({
  page,
  timedQuiz
}, testInfo) => {
  // Like attempt-deadline.spec.ts, this waits out the shortest real limit.
  test.setTimeout(150_000);
  const name = `Retry ${uniqueUsername(testInfo, "rt")}`;
  await timedQuiz(name, 1, "Чи повториться автоматичне надсилання?");
  await register(page, uniqueUsername(testInfo, "autoretry"), "AutoRetryPass1!");
  await page.getByPlaceholder("Пошук за назвою або предметом").fill(name);
  const attempt = await startAttempt(page, name);
  const answerId = Number(await chooseFirstAnswer(page));

  const submissions: unknown[] = [];
  let release!: () => void;
  const resubmitted = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route(`**/api/v1/attempts/${attempt.attemptId}/complete`, async route => {
    submissions.push(route.request().postDataJSON());
    if (submissions.length === 1) return route.abort("connectionreset");
    release();
    await route.continue();
  });
  // This stack's tokens live fifteen seconds, and installing a refreshed one
  // re-arms the submission timer by accident. Production's live fifteen minutes,
  // so the retry has to happen without that help.
  await page.route("**/api/v1/auth/refresh", async route => {
    if (submissions.length === 1) await resubmitted;
    await route.continue();
  });

  // Nobody presses anything, before the failure or after it.
  await expect(page.getByRole("heading", { name: "Ваш результат" })).toBeVisible({ timeout: 90_000 });
  await expect(page.locator(".completion__score")).toHaveText("100%");
  expect(submissions).toEqual([{ answerIds: [answerId] }, { answerIds: [answerId] }]);
});

test("a refresh whose response was lost does not cost the reader the attempt or its answers", async ({
  page
}, testInfo) => {
  // Timers only: the client's retry waits thirty seconds the API need not spend.
  await page.clock.install();
  const username = uniqueUsername(testInfo, "lostref");
  const password = "LostRefresh1!";
  await register(page, username, password);
  const attempt = await startAttempt(page);
  const saved = JSON.stringify([Number(await chooseFirstAnswer(page))]);
  await expect.poll(() => draft(page, attempt.attemptId)).toBe(saved);

  const statuses: number[] = [];
  await page.route("**/api/v1/auth/refresh", async route => {
    const response = await route.fetch();
    statuses.push(response.status());
    // The API has rotated the token; the browser never learns the new one.
    if (statuses.length === 1) await route.abort("connectionreset");
    else await route.fulfill({ response });
  });
  await page.clock.runFor(16_000);
  await expect.poll(() => statuses).toEqual([200]);
  await page.clock.runFor(31_000);
  await expect.poll(() => statuses.length).toBeGreaterThan(1);

  // The API may treat the replayed token as theft and end the session, or
  // tolerate it. The promise tested here holds for both: at worst the reader
  // signs in again, and the attempt is waiting with its answers.
  if (statuses[1] === 401) {
    await expect(page).toHaveURL(/#\/login$/);
    await login(page, username, password, `#/attempt/${attempt.attemptId}`);
  }
  await expect(page.getByRole("heading", { name: `Тест #${attempt.quizId}` })).toBeVisible();
  await expect(page.locator("label.answer-option").first().getByRole("checkbox")).toBeChecked();
  expect(await draft(page, attempt.attemptId)).toBe(saved);
});
