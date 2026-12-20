import { expect } from "@playwright/test";
import { chooseFirstAnswer, draft, startAttempt } from "./attempt-helpers.js";
import { authenticatedApi, register, submitAndExpectApiResponse, uniqueUsername } from "./helpers.js";
import { test } from "./role-fixtures.js";

test("archiving hides a quiz but preserves a student's active attempt and its result", async ({
  page,
  administrator,
  timedQuiz
}, testInfo) => {
  const name = `Archive ${uniqueUsername(testInfo, "quiz")}`;
  const question = "Чи можна завершити вже розпочату спробу після архівування?";
  const quiz = await timedQuiz(name, 5, question);
  await register(page, uniqueUsername(testInfo, "arch"), "ArchiveReader123!");
  await page.getByPlaceholder("Пошук за назвою або предметом").fill(name);
  const attempt = await startAttempt(page, name);
  const answer = await chooseFirstAnswer(page);
  const saved = JSON.stringify([Number(answer)]);
  await expect.poll(() => draft(page, attempt.attemptId)).toBe(saved);

  await administrator.goto("/#/admin");
  const quizzes = administrator.locator("section.admin-card").filter({
    has: administrator.getByRole("heading", { name: "Тести", exact: true })
  });
  const row = quizzes.locator(".admin-table__row").filter({ hasText: name });
  await expect(row).toBeVisible();
  administrator.once("dialog", dialog => dialog.accept());
  const archivedResponse = administrator.waitForResponse(
    candidate =>
      new URL(candidate.url()).pathname === `/api/v1/admin/quizzes/${quiz.id}` &&
      candidate.request().method() === "DELETE"
  );
  await row.getByRole("button", { name: "Архівувати", exact: true }).click();
  expect((await archivedResponse).status()).toBe(204);
  await expect(row).toHaveCount(0);

  await page.goto("/#/quizzes");
  await page.reload();
  const searched = page.waitForResponse(candidate => {
    const url = new URL(candidate.url());
    return url.pathname === "/api/v1/quizzes" && url.searchParams.get("search") === name;
  });
  await page.getByPlaceholder("Пошук за назвою або предметом").fill(name);
  const catalogue = await searched;
  expect(catalogue.status()).toBe(200);
  expect(await catalogue.json()).toEqual([]);
  await expect(page.getByRole("heading", { name: "Нічого не знайдено" })).toBeVisible();
  const session = await authenticatedApi(page);
  expect(
    (
      await page.request.post(`${session.apiUrl}/api/v1/quizzes/${quiz.id}/attempts`, {
        headers: session.headers
      })
    ).status()
  ).toBe(404);

  await page.goto(`/#/attempt/${attempt.attemptId}`);
  await expect(page.getByRole("heading", { name: `Тест #${quiz.id}`, exact: true })).toBeVisible();
  const restored = page.waitForResponse(
    candidate => new URL(candidate.url()).pathname === `/api/v1/attempts/${attempt.attemptId}`
  );
  await page.reload();
  expect((await restored).status()).toBe(200);
  await expect(page.getByRole("heading", { name: `Тест #${quiz.id}`, exact: true })).toBeVisible();
  await expect(page.locator(".question-card")).toContainText(question);
  await expect(page.locator("label.answer-option").first().getByRole("checkbox")).toBeChecked();
  expect(await draft(page, attempt.attemptId)).toBe(saved);
  page.once("dialog", dialog => dialog.accept());
  await submitAndExpectApiResponse(
    page,
    page.getByRole("button", { name: "Завершити тест" }),
    `/api/v1/attempts/${attempt.attemptId}/complete`,
    200
  );
  await expect(page.locator(".completion__score")).toHaveText("100%");

  await page.getByRole("link", { name: "Історія результатів", exact: true }).click();
  const result = page.locator(".result-row").filter({ hasText: name });
  await expect(result).toContainText("100%");
  await expect(result).toContainText(`Спроба #${attempt.attemptId}`);
  await page.reload();
  await expect(result).toContainText("100%");
  await expect(page.locator(".result-summary strong")).toHaveText(["1", "100%", "100%"]);
});
