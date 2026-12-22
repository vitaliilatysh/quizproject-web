import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import {
  authenticatedApi,
  BASELINE_QUIZ_ID,
  BASELINE_QUIZ_NAME,
  register,
  uniqueUsername
} from "./helpers.js";
import type { Attempt, AttemptCompletion, Result } from "../src/types.js";

export async function startAttempt(
  page: Page,
  quizName = BASELINE_QUIZ_NAME,
  activate: (button: Locator) => Promise<void> = button => button.click()
): Promise<Attempt> {
  const card = page.locator(".quiz-card").filter({ hasText: quizName });
  await expect(card).toBeVisible();
  const [response] = await Promise.all([
    page.waitForResponse(
      candidate =>
        /^\/api\/v1\/quizzes\/\d+\/attempts$/.test(new URL(candidate.url()).pathname) &&
        candidate.request().method() === "POST"
    ),
    activate(card.getByRole("button", { name: "Розпочати тест" }))
  ]);
  expect(response.status()).toBe(201);
  const attempt = (await response.json()) as Attempt;
  await expect(page).toHaveURL(url => url.hash === `#/attempt/${attempt.attemptId}`);
  await expect(page.getByRole("heading", { name: `Тест #${attempt.quizId}` })).toBeVisible();
  return attempt;
}

export async function chooseFirstAnswer(page: Page): Promise<string> {
  const option = page.locator("label.answer-option").first();
  await option.click();
  const checkbox = option.getByRole("checkbox");
  await expect(checkbox).toBeChecked();
  return checkbox.inputValue();
}

export async function draft(page: Page, attemptId: number): Promise<string | null> {
  return page.evaluate(id => sessionStorage.getItem(`quizproject.answers.${id}`), attemptId);
}

export async function completeEmptyAttempt(page: Page): Promise<AttemptCompletion> {
  let session = await authenticatedApi(page);
  const started = await page.request.post(`${session.apiUrl}/api/v1/quizzes/${BASELINE_QUIZ_ID}/attempts`, {
    headers: session.headers
  });
  expect(started.status()).toBe(201);
  const { attemptId } = (await started.json()) as Attempt;
  session = await authenticatedApi(page);
  const completed = await page.request.post(`${session.apiUrl}/api/v1/attempts/${attemptId}/complete`, {
    headers: session.headers,
    data: { answerIds: [] }
  });
  expect(completed.status()).toBe(200);
  return (await completed.json()) as AttemptCompletion;
}

export async function readOwnResults(page: Page): Promise<Result[]> {
  const session = await authenticatedApi(page);
  const response = await page.request.get(`${session.apiUrl}/api/v1/results/me?page=0&size=100`, {
    headers: session.headers
  });
  expect(response.status()).toBe(200);
  return (await response.json()) as Result[];
}

export async function seedResultHistory(page: Page, testInfo: TestInfo): Promise<Result[]> {
  await register(page, uniqueUsername(testInfo, "pages"), "PaginationPass123!");
  for (let index = 0; index < 21; index += 1) await completeEmptyAttempt(page);
  const rows = await readOwnResults(page);
  expect(rows).toHaveLength(21);
  return rows;
}
