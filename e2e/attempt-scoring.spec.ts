import { expect, test, type Locator, type Page } from "./coverage-fixtures.js";
import { startAttempt } from "./attempt-helpers.js";
import { BASELINE_QUIZ_ID, register, submitAndExpectApiResponse, uniqueUsername } from "./helpers.js";
import type { Attempt, Result, ResultSummary } from "../src/types.js";

async function selectAnswers(
  page: Page,
  completeQuestions: number[],
  partialFirst = false,
  extraWrong = false
): Promise<number[]> {
  const questions = page.locator(".question-card");
  await expect(questions).toHaveCount(3);
  const selected: number[] = [];
  async function choose(option: Locator): Promise<void> {
    await option.click();
    const checkbox = option.getByRole("checkbox");
    await expect(checkbox).toBeChecked();
    selected.push(Number(await checkbox.inputValue()));
  }
  for (const index of completeQuestions) {
    const options = questions
      .nth(index)
      .locator("label.answer-option")
      .filter({ has: page.getByText("correct", { exact: true }) });
    for (const option of await options.all()) await choose(option);
  }
  if (partialFirst)
    await choose(
      questions
        .first()
        .locator("label.answer-option")
        .filter({ has: page.getByText("correct", { exact: true }) })
        .first()
    );
  if (extraWrong)
    await choose(
      questions
        .first()
        .locator("label.answer-option")
        .filter({ has: page.getByText("no", { exact: true }) })
        .first()
    );
  return selected;
}

async function complete(page: Page, attempt: Attempt, selected: number[], score: number): Promise<void> {
  page.once("dialog", dialog => dialog.accept());
  const response = await submitAndExpectApiResponse(
    page,
    page.getByRole("button", { name: "Завершити тест" }),
    `/api/v1/attempts/${attempt.attemptId}/complete`,
    200
  );
  const payload = response.request().postDataJSON() as { answerIds: number[] };
  expect(payload.answerIds.toSorted((a, b) => a - b)).toEqual(selected.toSorted((a, b) => a - b));
  expect(await response.json()).toMatchObject({
    attemptId: attempt.attemptId,
    quizId: BASELINE_QUIZ_ID,
    score
  });
  await expect(page.locator(".completion__score")).toHaveText(`${score}%`);
}

async function expectHistory(
  page: Page,
  rows: Array<{ attemptId: number; score: number }>,
  summary: ResultSummary,
  displayedAverage: number
): Promise<void> {
  const list = page.waitForResponse(candidate => new URL(candidate.url()).pathname === "/api/v1/results/me");
  const totals = page.waitForResponse(
    candidate => new URL(candidate.url()).pathname === "/api/v1/results/me/summary"
  );
  await page.getByRole("link", { name: "Історія результатів", exact: true }).click();
  const response = await list;
  expect(response.status()).toBe(200);
  expect(response.headers()["x-total-count"]).toBe(String(rows.length));
  const results = (await response.json()) as Result[];
  expect(results.map(row => ({ attemptId: row.attemptId, score: row.score }))).toEqual(rows);
  const aggregate = await totals;
  expect(aggregate.status()).toBe(200);
  expect(await aggregate.json()).toEqual(summary);
  await expect(page.locator(".result-row small")).toHaveText(
    rows.map(row => `Тест #${BASELINE_QUIZ_ID} · Спроба #${row.attemptId}`)
  );
  await expect(page.locator(".result-row .score-badge")).toHaveText(rows.map(row => `${row.score}%`));
  await expect(page.locator(".result-summary strong")).toHaveText([
    String(summary.totalAttempts),
    `${displayedAverage}%`,
    `${summary.bestScore}%`
  ]);
}

for (const scenario of [
  {
    name: "an incomplete answer set earns no credit for that question",
    full: [1],
    partial: true,
    extra: false,
    score: 33
  },
  {
    name: "two fully correct questions out of three yield 66 percent",
    full: [0, 1],
    partial: false,
    extra: false,
    score: 66
  },
  {
    name: "an extra wrong option invalidates an otherwise correct answer set",
    full: [0, 1, 2],
    partial: false,
    extra: true,
    score: 66
  }
]) {
  test(scenario.name, async ({ page }, testInfo) => {
    await register(page, uniqueUsername(testInfo, "grade"), "GradedReader123!");
    const attempt = await startAttempt(page);
    const selected = await selectAnswers(page, scenario.full, scenario.partial, scenario.extra);
    await complete(page, attempt, selected, scenario.score);
    await expectHistory(
      page,
      [{ attemptId: attempt.attemptId, score: scenario.score }],
      {
        totalAttempts: 1,
        averageScore: scenario.score,
        bestScore: scenario.score
      },
      scenario.score
    );
    await page.reload();
    await expect(page.locator(".result-row .score-badge")).toHaveText(`${scenario.score}%`);
    await expect(page.locator(".result-summary strong")).toHaveText([
      "1",
      `${scenario.score}%`,
      `${scenario.score}%`
    ]);
  });
}

test("retaking the same quiz creates fresh answers, separate results and a rounded mixed-score average", async ({
  page
}, testInfo) => {
  await register(page, uniqueUsername(testInfo, "again"), "RetakeReader123!");
  const first = await startAttempt(page);
  await complete(page, first, await selectAnswers(page, [0, 1, 2]), 100);
  let documentLoads = 0;
  page.on("domcontentloaded", () => {
    documentLoads += 1;
  });
  await expectHistory(
    page,
    [{ attemptId: first.attemptId, score: 100 }],
    {
      totalAttempts: 1,
      averageScore: 100,
      bestScore: 100
    },
    100
  );
  await page.goto("/#/quizzes");
  const second = await startAttempt(page);
  expect(second.attemptId).not.toBe(first.attemptId);
  expect(second.quizId).toBe(first.quizId);
  for (const checkbox of await page.getByRole("checkbox").all()) await expect(checkbox).not.toBeChecked();
  await complete(page, second, await selectAnswers(page, [2]), 33);
  await expectHistory(
    page,
    [
      { attemptId: second.attemptId, score: 33 },
      { attemptId: first.attemptId, score: 100 }
    ],
    { totalAttempts: 2, averageScore: 66.5, bestScore: 100 },
    67
  );
  expect(documentLoads).toBe(0);
  await page.goto(`/#/attempt/${first.attemptId}`);
  await expect(page.locator(".completion__score")).toHaveText("100%");
  const persisted = page.waitForResponse(
    candidate => new URL(candidate.url()).pathname === `/api/v1/attempts/${first.attemptId}`
  );
  await page.reload();
  const response = await persisted;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ attemptId: first.attemptId, completed: true, score: 100 });
  await expect(page.locator(".completion__score")).toHaveText("100%");
});
