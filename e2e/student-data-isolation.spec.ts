import { expect, test } from "./coverage-fixtures.js";
import { chooseFirstAnswer, startAttempt } from "./attempt-helpers.js";
import {
  authenticatedApi,
  BASELINE_QUIZ_ID,
  login,
  register,
  submitAndExpectApiResponse,
  uniqueUsername
} from "./helpers.js";
import type { Result } from "../src/types.js";

test("a student cannot complete another reader's attempt and its owner can still finish it", async ({
  page
}, testInfo) => {
  const owner = uniqueUsername(testInfo, "own");
  const password = "AttemptOwner123!";
  await register(page, owner, password);
  const attempt = await startAttempt(page);
  const answer = await chooseFirstAnswer(page);
  const path = `/api/v1/attempts/${attempt.attemptId}`;
  const payload = { answerIds: [Number(answer)] };

  await register(page, uniqueUsername(testInfo, "other"), "OtherReader123!");
  const other = await authenticatedApi(page);
  expect((await page.request.get(`${other.apiUrl}${path}`, { headers: other.headers })).status()).toBe(404);
  expect(
    (
      await page.request.post(`${other.apiUrl}${path}/complete`, {
        headers: other.headers,
        data: payload
      })
    ).status()
  ).toBe(404);
  await page.goto(`/#/attempt/${attempt.attemptId}`);
  await expect(page.getByRole("heading", { name: "Спроба недоступна" })).toBeVisible();
  await expect(page.locator(".question-card")).toHaveCount(0);

  await login(page, owner, password);
  const own = await authenticatedApi(page);
  const unchanged = await page.request.get(`${own.apiUrl}${path}`, { headers: own.headers });
  expect(unchanged.status()).toBe(200);
  expect(await unchanged.json()).toMatchObject({
    attemptId: attempt.attemptId,
    completed: false,
    score: null
  });
  await page.goto(`/#/attempt/${attempt.attemptId}`);
  await expect(page.getByRole("heading", { name: `Тест #${attempt.quizId}`, exact: true })).toBeVisible();
  const option = page.locator("label.answer-option").first();
  if (!(await option.getByRole("checkbox").isChecked())) await option.click();
  page.once("dialog", dialog => dialog.accept());
  const completed = await submitAndExpectApiResponse(
    page,
    page.getByRole("button", { name: "Завершити тест" }),
    `${path}/complete`,
    200
  );
  expect(completed.request().postDataJSON()).toEqual(payload);
  await expect(page.getByRole("heading", { name: "Ваш результат" })).toBeVisible();
});

test("switching readers without reloading isolates result rows, empty history and summary totals", async ({
  page
}, testInfo) => {
  const first = uniqueUsername(testInfo, "histA");
  const second = uniqueUsername(testInfo, "histB");
  const password = "PrivateHistory123!";

  async function expectHistory(attemptId: number | null, score = 0): Promise<void> {
    const list = page.waitForResponse(
      candidate => new URL(candidate.url()).pathname === "/api/v1/results/me"
    );
    const summary = page.waitForResponse(
      candidate => new URL(candidate.url()).pathname === "/api/v1/results/me/summary"
    );
    await page.goto("/#/results");
    const response = await list;
    expect(response.status()).toBe(200);
    const rows = (await response.json()) as Result[];
    expect(rows.map(row => ({ attemptId: row.attemptId, score: row.score }))).toEqual(
      attemptId === null ? [] : [{ attemptId, score }]
    );
    const totals = await summary;
    expect(totals.status()).toBe(200);
    expect(await totals.json()).toEqual({
      totalAttempts: attemptId === null ? 0 : 1,
      averageScore: score,
      bestScore: score
    });
    await expect(page.locator(".result-row small")).toHaveText(
      attemptId === null ? [] : [`Тест #${BASELINE_QUIZ_ID} · Спроба #${attemptId}`]
    );
    await expect(page.locator(".result-summary strong")).toHaveText([
      attemptId === null ? "0" : "1",
      `${score}%`,
      `${score}%`
    ]);
    if (attemptId === null)
      await expect(page.getByRole("heading", { name: "Історія ще порожня" })).toBeVisible();
    else await expect(page.locator(".result-row .score-badge")).toHaveText(`${score}%`);
  }

  await register(page, first, password);
  const firstAttempt = await startAttempt(page);
  page.once("dialog", dialog => dialog.accept());
  await submitAndExpectApiResponse(
    page,
    page.getByRole("button", { name: "Завершити тест" }),
    `/api/v1/attempts/${firstAttempt.attemptId}/complete`,
    200
  );
  await expect(page.locator(".completion__score")).toHaveText("0%");
  await expectHistory(firstAttempt.attemptId);

  let documentLoads = 0;
  page.on("domcontentloaded", () => {
    documentLoads += 1;
  });
  await register(page, second, password);
  await expectHistory(null);
  await page.goto("/#/quizzes");
  const secondAttempt = await startAttempt(page);
  const correct = page
    .locator("label.answer-option")
    .filter({ has: page.getByText("correct", { exact: true }) });
  await expect(correct).toHaveCount(6);
  for (const option of await correct.all()) {
    await option.click();
    await expect(option.getByRole("checkbox")).toBeChecked();
  }
  page.once("dialog", dialog => dialog.accept());
  await submitAndExpectApiResponse(
    page,
    page.getByRole("button", { name: "Завершити тест" }),
    `/api/v1/attempts/${secondAttempt.attemptId}/complete`,
    200
  );
  await expect(page.locator(".completion__score")).toHaveText("100%");
  await expectHistory(secondAttempt.attemptId, 100);

  await login(page, first, password);
  await expectHistory(firstAttempt.attemptId);
  expect(documentLoads).toBe(0);
});
