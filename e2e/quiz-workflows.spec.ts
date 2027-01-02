import { expect, test } from "./coverage-fixtures.js";
import {
  BASELINE_QUIZ_ID,
  BASELINE_QUIZ_NAME,
  login,
  register,
  uniqueSuffix,
  uniqueUsername
} from "./helpers.js";

const ADMIN_USERNAME = process.env["E2E_ADMIN_USERNAME"] ?? "";
const ADMIN_PASSWORD = process.env["E2E_ADMIN_PASSWORD"] ?? "";

test("registration, profile and password change work end to end", async ({ page }, testInfo) => {
  const username = uniqueUsername(testInfo, "acct");
  const initialPassword = "StartPass123!";
  const changedPassword = "ChangedPass123!";

  await register(page, username, initialPassword);
  await page.getByTitle("Відкрити профіль").click();

  await expect(page.getByRole("heading", { name: "Endtoend Student" })).toBeVisible();
  await expect(page.getByText(`@${username}`, { exact: true })).toBeVisible();

  await page.getByLabel("Поточний пароль").fill(initialPassword);
  await page.getByLabel("Новий пароль", { exact: true }).fill(changedPassword);
  await page.getByLabel("Повторіть новий пароль").fill(changedPassword);
  await page.getByRole("button", { name: "Оновити пароль" }).click();

  await expect(page).toHaveURL(/#\/login$/);
  await login(page, username, changedPassword);
  await expect(page.getByTitle("Відкрити профіль")).toContainText(username);
});

test("student completes a quiz and sees the persisted result", async ({ page }, testInfo) => {
  const username = uniqueUsername(testInfo, "quiz");
  await register(page, username, "QuizPass123!");

  const testCard = page.locator(".quiz-card").filter({ hasText: BASELINE_QUIZ_NAME });
  await expect(testCard).toBeVisible();
  await testCard.getByRole("button", { name: "Розпочати тест" }).click();
  await expect(page.getByRole("heading", { name: `Тест #${BASELINE_QUIZ_ID}` })).toBeVisible();

  const correctAnswers = page.locator("label.answer-option").filter({
    has: page.getByText("correct", { exact: true })
  });
  await expect(correctAnswers).toHaveCount(6);
  // The label is the hit target, not the input: styles.css gives
  // `.answer-option input` pointer-events: none and draws the box as a sibling
  // span, so a reader can only ever toggle an answer by clicking the label,
  // which forwards the activation. check({ force: true }) on the input drove the
  // one element the stylesheet declares undrivable, and `force` switched off the
  // stability check that would have objected — so a click point computed just
  // before the countdown above re-rendered was dispatched at stale coordinates,
  // hit something that forwards nothing, and toggled nothing. Playwright then
  // reported "Clicking the checkbox did not change its state", which is what
  // this suite failed with on 2026-09-24. attempt-selection.spec.ts already
  // clicked the label; this was the one place that did not.
  for (let index = 0; index < 6; index += 1) {
    const option = correctAnswers.nth(index);
    await option.click();
    await expect(option.getByRole("checkbox")).toBeChecked();
  }

  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Завершити тест" }).click();
  await expect(page.locator(".completion__score")).toHaveText("100%");

  // A fresh reader with exactly one attempt at 100%, so both halves of the
  // results contract have a known answer against the real backend. The list
  // must be asked for one page and answer with page headers the browser can
  // read — they reach it only through Access-Control-Expose-Headers, which curl
  // never needs — and the totals must come from /summary and agree with them.
  const listResponse = page.waitForResponse(
    response => new URL(response.url()).pathname === "/api/v1/results/me"
  );
  const summaryResponse = page.waitForResponse(
    response => new URL(response.url()).pathname === "/api/v1/results/me/summary"
  );
  await page.getByRole("link", { name: "Історія результатів" }).click();
  const result = page.locator(".result-row").filter({ hasText: BASELINE_QUIZ_NAME });
  await expect(result).toContainText("100%");

  const list = await listResponse;
  expect(list.status()).toBe(200);
  const params = new URL(list.url()).searchParams;
  expect([params.get("page"), params.get("size")], "the list was not asked for one page").toEqual([
    "0",
    "20"
  ]);
  expect(list.headers()["x-total-count"], "the page headers did not reach the browser").toBe("1");

  const summary = await summaryResponse;
  expect(summary.status()).toBe(200);
  expect(await summary.json()).toEqual({ totalAttempts: 1, averageScore: 100, bestScore: 100 });
  await expect(page.locator(".result-summary strong")).toHaveText(["1", "100%", "100%"]);
});

test("administrator can edit catalogue content, archive quizzes and remove unused subjects", async ({
  page
}, testInfo) => {
  test.skip(!ADMIN_USERNAME || !ADMIN_PASSWORD, "E2E administrator credentials are required");
  await login(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await page.getByRole("link", { name: "Адміністрування" }).click();
  await expect(page.getByRole("heading", { name: "Адміністрування" })).toBeVisible();

  const suffix = uniqueSuffix(testInfo);
  const subjectName = `E2E ${suffix}`;
  const renamedSubject = `E2E updated ${suffix}`;
  const quizName = `E2E quiz ${suffix}`;
  const updatedQuizName = `E2E quiz updated ${suffix}`;
  const questionText = `E2E question ${suffix}?`;
  const updatedQuestionText = `E2E question updated ${suffix}?`;

  const subjects = page.locator("section.admin-card").filter({
    has: page.getByRole("heading", { name: "Предмети", exact: true })
  });
  await subjects.getByPlaceholder("Новий предмет").fill(subjectName);
  await subjects.getByRole("button", { name: "Додати" }).click();
  let subjectRow = subjects.locator(".admin-list__row").filter({ hasText: subjectName });
  await expect(subjectRow).toBeVisible();

  page.once("dialog", dialog => dialog.accept(renamedSubject));
  await subjectRow.getByRole("button", { name: "Перейменувати" }).click();
  subjectRow = subjects.locator(".admin-list__row").filter({ hasText: renamedSubject });
  await expect(subjectRow).toBeVisible();

  const quizzes = page.locator("section.admin-card").filter({
    has: page.getByRole("heading", { name: "Тести", exact: true })
  });
  await quizzes.getByRole("combobox").first().selectOption({ label: renamedSubject });
  await quizzes.getByLabel("Назва", { exact: true }).fill(quizName);
  await quizzes.getByLabel("Хвилин", { exact: true }).fill("7");
  await quizzes.getByRole("button", { name: "Створити тест" }).click();

  let quizRow = quizzes.locator(".admin-table__row").filter({ hasText: quizName });
  await expect(quizRow).toBeVisible();
  await quizRow.getByRole("button", { name: "Редагувати" }).click();
  await quizzes.getByLabel("Назва", { exact: true }).fill(updatedQuizName);
  await quizzes.getByRole("button", { name: "Зберегти" }).click();
  quizRow = quizzes.locator(".admin-table__row").filter({ hasText: updatedQuizName });
  await expect(quizRow).toBeVisible();

  const questions = page.locator("section.admin-card").filter({
    has: page.getByRole("heading", { name: "Запитання", exact: true })
  });
  await questions.locator("select.admin-quiz-select").selectOption({ label: updatedQuizName });
  await questions.getByLabel("Текст запитання").fill(questionText);
  const answerInputs = questions.locator(".admin-answer-grid input:not([type='checkbox'])");
  await expect(answerInputs).toHaveCount(4);
  for (let index = 0; index < 4; index += 1) {
    await answerInputs.nth(index).fill(`Answer ${index + 1}`);
  }
  const correctCheckboxes = questions.locator(".admin-answer-grid input[type='checkbox']");
  await expect(correctCheckboxes).toHaveCount(4);
  await correctCheckboxes.first().check();
  await questions.getByRole("button", { name: "Додати запитання" }).click();

  let question = questions.locator("article").filter({ hasText: questionText });
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Редагувати" }).click();
  await questions.getByLabel("Текст запитання").fill(updatedQuestionText);
  await questions.getByRole("button", { name: "Зберегти запитання" }).click();
  question = questions.locator("article").filter({ hasText: updatedQuestionText });
  await expect(question).toBeVisible();

  page.once("dialog", dialog => dialog.accept());
  await question.getByRole("button", { name: "Видалити" }).click();
  await expect(question).toHaveCount(0);

  page.once("dialog", dialog => dialog.accept());
  await quizRow.getByRole("button", { name: "Архівувати" }).click();
  await expect(quizzes.locator(".admin-table__row").filter({ hasText: updatedQuizName })).toHaveCount(0);

  // A subject referenced by an archived quiz is retained. Exercise removal on
  // an unused subject instead, so catalogue history stays intact.
  const unusedSubject = `E2E unused ${suffix}`;
  await subjects.getByPlaceholder("Новий предмет").fill(unusedSubject);
  await subjects.getByRole("button", { name: "Додати" }).click();
  const unusedRow = subjects.locator(".admin-list__row").filter({ hasText: unusedSubject });
  await expect(unusedRow).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await unusedRow.getByRole("button", { name: "Видалити" }).click();
  await expect(unusedRow).toHaveCount(0);
});
