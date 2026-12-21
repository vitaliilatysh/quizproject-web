import { expect } from "@playwright/test";
import { adminSection } from "./admin-helpers.js";
import { chooseFirstAnswer, draft, startAttempt } from "./attempt-helpers.js";
import {
  authenticatedApi,
  register,
  submitAndExpectApiResponse,
  uniqueSuffix,
  uniqueUsername
} from "./helpers.js";
import { test } from "./role-fixtures.js";
import type { AdminQuestion, Attempt } from "../src/types.js";

for (const change of ["edit", "delete"] as const) {
  test(`a question ${change} preserves the issued attempt, answers and original score`, async ({
    page,
    administrator,
    timedQuiz
  }, testInfo) => {
    const suffix = uniqueSuffix(testInfo);
    const name = `Snapshot ${suffix}`;
    const original = `Original question ${suffix}`;
    const revised = `Revised question ${suffix}`;
    const quiz = await timedQuiz(name, 5, original);
    await register(page, uniqueUsername(testInfo, "snap"), "SnapshotReader123!");
    await page.getByPlaceholder("Пошук за назвою або предметом").fill(name);
    const attempt = await startAttempt(page, name);
    expect(attempt.questions).toHaveLength(1);
    const answer = await chooseFirstAnswer(page);
    const saved = JSON.stringify([Number(answer)]);
    await expect.poll(() => draft(page, attempt.attemptId)).toBe(saved);

    await administrator.goto("/#/admin");
    const questions = adminSection(administrator, "Запитання");
    const loaded = administrator.waitForResponse(
      candidate => new URL(candidate.url()).pathname === `/api/v1/admin/quizzes/${quiz.id}/questions`
    );
    await questions.locator("select.admin-quiz-select").selectOption({ label: name });
    const response = await loaded;
    expect(response.status()).toBe(200);
    const stored = (await response.json()) as AdminQuestion[];
    expect(stored).toHaveLength(1);
    const question = stored[0]!;
    const row = questions.locator("article").filter({ hasText: original });
    if (change === "edit") {
      await row.getByRole("button", { name: "Редагувати", exact: true }).click();
      await questions.getByLabel("Текст запитання").fill(revised);
      const texts = questions.locator(".admin-answer-grid input:not([type='checkbox'])");
      const correct = questions.locator(".admin-answer-grid input[type='checkbox']");
      for (let index = 0; index < 4; index += 1) {
        await texts.nth(index).fill(`Revised option ${index + 1}`);
        await correct.nth(index).uncheck();
      }
      await correct.nth(1).check();
      const updated = await submitAndExpectApiResponse(
        administrator,
        questions.getByRole("button", { name: "Зберегти запитання", exact: true }),
        `/api/v1/admin/questions/${question.id}`,
        200,
        "PUT"
      );
      expect(await updated.json()).toMatchObject({ id: question.id, text: revised });
      const edited = questions.locator("article").filter({ hasText: revised });
      await expect(edited.locator("li.is-correct")).toHaveText("Revised option 2 ✓");
    } else {
      administrator.once("dialog", dialog => dialog.accept());
      await submitAndExpectApiResponse(
        administrator,
        row.getByRole("button", { name: "Видалити", exact: true }),
        `/api/v1/admin/questions/${question.id}`,
        204,
        "DELETE"
      );
      await expect(row).toHaveCount(0);
      const admin = await authenticatedApi(administrator);
      const remaining = await administrator.request.get(
        `${admin.apiUrl}/api/v1/admin/quizzes/${quiz.id}/questions`,
        { headers: admin.headers }
      );
      expect(remaining.status()).toBe(200);
      expect(await remaining.json()).toEqual([]);
    }

    const restored = page.waitForResponse(
      candidate => new URL(candidate.url()).pathname === `/api/v1/attempts/${attempt.attemptId}`
    );
    await page.reload();
    const issued = await restored;
    expect(issued.status()).toBe(200);
    expect(((await issued.json()) as Attempt).questions).toEqual(attempt.questions);
    await expect(page.locator(".question-card")).toContainText(original);
    await expect(page.locator("label.answer-option").first()).toContainText("Так");
    await expect(page.locator("label.answer-option").first().getByRole("checkbox")).toBeChecked();
    expect(await draft(page, attempt.attemptId)).toBe(saved);
    page.once("dialog", dialog => dialog.accept());
    const completed = await submitAndExpectApiResponse(
      page,
      page.getByRole("button", { name: "Завершити тест" }),
      `/api/v1/attempts/${attempt.attemptId}/complete`,
      200
    );
    expect(completed.request().postDataJSON()).toEqual({ answerIds: [Number(answer)] });
    expect(await completed.json()).toMatchObject({ attemptId: attempt.attemptId, score: 100 });
    await expect(page.locator(".completion__score")).toHaveText("100%");
    await page.reload();
    await expect(page.locator(".completion__score")).toHaveText("100%");
    await page.getByRole("link", { name: "Історія результатів", exact: true }).click();
    const result = page.locator(".result-row").filter({ hasText: name });
    await expect(result).toContainText(`Спроба #${attempt.attemptId}`);
    await expect(result.locator(".score-badge")).toHaveText("100%");

    if (change === "edit") {
      await page.goto("/#/quizzes");
      await page.getByPlaceholder("Пошук за назвою або предметом").fill(name);
      const next = await startAttempt(page, name);
      expect(next.attemptId).not.toBe(attempt.attemptId);
      await expect(page.locator(".question-card")).toContainText(revised);
      await expect(page.locator("label.answer-option")).toHaveText([
        "Revised option 1",
        "Revised option 2",
        "Revised option 3",
        "Revised option 4"
      ]);
      for (const checkbox of await page.getByRole("checkbox").all()) await expect(checkbox).not.toBeChecked();
      await page.locator("label.answer-option").nth(1).click();
      await expect(page.locator("label.answer-option").nth(1).getByRole("checkbox")).toBeChecked();
      page.once("dialog", dialog => dialog.accept());
      await submitAndExpectApiResponse(
        page,
        page.getByRole("button", { name: "Завершити тест" }),
        `/api/v1/attempts/${next.attemptId}/complete`,
        200
      );
      await expect(page.locator(".completion__score")).toHaveText("100%");
    } else {
      const reader = await authenticatedApi(page);
      expect(
        (
          await page.request.post(`${reader.apiUrl}/api/v1/quizzes/${quiz.id}/attempts`, {
            headers: reader.headers
          })
        ).status()
      ).toBe(409);
    }
  });
}
