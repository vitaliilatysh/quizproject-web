import { expect } from "@playwright/test";
import { adminQuizRow, adminSection } from "./admin-helpers.js";
import { uniqueSuffix } from "./helpers.js";
import { readPage } from "./pagination-helpers.js";
import { test } from "./role-fixtures.js";
import type { AdminQuiz } from "../src/types.js";

test("an administrator traverses quiz pages and edits questions beyond the first twenty rows", async ({
  administrator: page,
  timedQuiz
}, testInfo) => {
  const suffix = uniqueSuffix(testInfo);
  const names = Array.from({ length: 21 }, (_, index) => `Page ${suffix} ${index}`);
  for (const name of names) await timedQuiz(name, 5, `Question ${name}`);
  const target = names.at(-1)!;
  const firstResponse = page.waitForResponse(
    response => new URL(response.url()).pathname === "/api/v1/admin/quizzes"
  );
  await page.goto("/#/admin");
  const first = await readPage<AdminQuiz>(await firstResponse, 0);
  expect(first.total).toBeGreaterThanOrEqual(21);
  expect(first.rows.some(quiz => quiz.name === target)).toBe(false);
  const unrelated: string[] = [];
  page.on("request", request => {
    if (/\/api\/v1\/admin\/(subjects|levels|users|results)$/.test(new URL(request.url()).pathname))
      unrelated.push(request.url());
  });
  const row = await adminQuizRow(page, target);
  await expect(row).toBeVisible();
  expect(unrelated).toEqual([]);
  const quizzes = adminSection(page, "Тести");
  await expect(quizzes.getByRole("button", { name: "Назад", exact: true })).toBeEnabled();
  const questions = adminSection(page, "Запитання");
  await questions.locator("select.admin-quiz-select").selectOption({ label: target });
  await expect(questions.locator("article strong")).toHaveText(`Question ${target}`);
  await questions.getByRole("button", { name: "Редагувати", exact: true }).click();
  await expect(questions.getByLabel("Текст запитання")).toHaveValue(`Question ${target}`);
  const previousResponse = page.waitForResponse(
    response => new URL(response.url()).pathname === "/api/v1/admin/quizzes"
  );
  await quizzes.getByRole("button", { name: "Назад", exact: true }).click();
  expect((await previousResponse).status()).toBe(200);
  await expect(questions.getByLabel("Текст запитання")).toHaveValue("");
  expect(unrelated).toEqual([]);
});
