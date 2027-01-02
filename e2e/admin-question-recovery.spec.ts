import { expect, type Page } from "@playwright/test";
import { adminQuizRow, adminSection } from "./admin-helpers.js";
import { BASELINE_QUIZ_ID, BASELINE_QUIZ_NAME, login } from "./helpers.js";
import { holdNextResponse, settleReleasedResponse } from "./held-response.js";
import { test } from "./role-fixtures.js";

const path = () => `/api/v1/admin/quizzes/${BASELINE_QUIZ_ID}/questions`;
const otherQuiz = () => BASELINE_QUIZ_NAME.replace(/0$/, "1");

async function selectQuiz(page: Page, name: string): Promise<void> {
  await adminQuizRow(page, name);
  await adminSection(page, "Запитання").locator("select.admin-quiz-select").selectOption({ label: name });
}

async function openQuestions(page: Page): Promise<void> {
  await page.goto("/#/admin");
  await selectQuiz(page, BASELINE_QUIZ_NAME);
  await expect(adminSection(page, "Запитання").locator("article strong")).toHaveText([
    "Fixture question 1",
    "Fixture question 2",
    "Fixture question 3"
  ]);
  await selectQuiz(page, otherQuiz());
  await expect(adminSection(page, "Запитання").locator("article strong")).toHaveText("Fixture question 1");
}

test("a questions outage names its correlation id and recovers after an explicit quiz reselection", async ({
  administrator: page
}) => {
  await openQuestions(page);
  let loads = 0;
  await page.route(
    url => url.pathname === path(),
    async route => {
      loads += 1;
      if (loads === 1) {
        await route.fulfill({
          status: 503,
          headers: { "X-Correlation-ID": "questions-outage" },
          json: { status: 503, message: "Questions are temporarily unavailable", path: path() }
        });
      } else await route.continue();
    }
  );
  await selectQuiz(page, BASELINE_QUIZ_NAME);
  const questions = adminSection(page, "Запитання");
  await expect(questions.locator(".alert--error")).toContainText("Questions are temporarily unavailable");
  await expect(questions.locator(".alert--error")).toContainText("questions-outage");
  await expect(questions.getByText("Завантаження запитань…", { exact: true })).toHaveCount(0);
  await expect(page.getByTitle("Відкрити профіль")).toContainText(process.env["E2E_ADMIN_USERNAME"]!);
  expect(loads).toBe(1);

  await selectQuiz(page, otherQuiz());
  await expect(questions.locator(".alert--error")).toHaveCount(0);
  await selectQuiz(page, BASELINE_QUIZ_NAME);
  await expect(questions.locator("article strong")).toHaveText([
    "Fixture question 1",
    "Fixture question 2",
    "Fixture question 3"
  ]);
  await expect(questions.locator(".alert--error")).toHaveCount(0);
  expect(loads).toBe(2);
});

test("a questions 401 ends the session and a fresh login returns to administration", async ({
  administrator: page
}) => {
  await openQuestions(page);
  await page.route(
    url => url.pathname === path(),
    route => route.fulfill({ status: 401, json: { status: 401, message: "Session expired", path: path() } }),
    { times: 1 }
  );
  await selectQuiz(page, BASELINE_QUIZ_NAME);
  await expect(page).toHaveURL(url => url.hash === "#/login");
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("quizproject.session"))).toBeNull();
  await expect(page.locator(".admin-card")).toHaveCount(0);
  await login(page, process.env["E2E_ADMIN_USERNAME"]!, process.env["E2E_ADMIN_PASSWORD"]!, "#/admin");
  await selectQuiz(page, BASELINE_QUIZ_NAME);
  await expect(adminSection(page, "Запитання").locator("article strong")).toHaveCount(3);
});

for (const outcome of ["success", "401"] as const) {
  test(`a late questions ${outcome} for the previous quiz cannot replace the selected quiz or end its session`, async ({
    administrator: page
  }) => {
    await openQuestions(page);
    const held = await holdNextResponse(page, path(), outcome === "401" ? 401 : undefined);
    try {
      await selectQuiz(page, BASELINE_QUIZ_NAME);
      expect((await held.started).status()).toBe(200);
      const questions = adminSection(page, "Запитання");
      await expect(questions.getByText("Завантаження запитань…", { exact: true })).toBeVisible();
      await selectQuiz(page, otherQuiz());
      await expect(questions.locator("article strong")).toHaveText("Fixture question 1");
      held.release();
      await held.finished;
      await settleReleasedResponse(page);
      await expect(questions.locator("select.admin-quiz-select option:checked")).toHaveText(otherQuiz());
      await expect(questions.locator("article strong")).toHaveText("Fixture question 1");
      await expect(questions.locator(".alert--error")).toHaveCount(0);
      await expect(page).toHaveURL(url => url.hash === "#/admin");
      await expect(page.getByTitle("Відкрити профіль")).toContainText(process.env["E2E_ADMIN_USERNAME"]!);
    } finally {
      held.release();
    }
  });
}
