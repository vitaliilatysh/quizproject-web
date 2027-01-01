import { expect } from "@playwright/test";
import { adminQuizRow, adminSection, adminUserRow, expectAdminError } from "./admin-helpers.js";
import { authenticatedApi, submitAndExpectApiResponse, uniqueSuffix } from "./helpers.js";
import { test } from "./role-fixtures.js";
import type { AdminQuestion, Subject } from "../src/types.js";

test("an administrator cannot block their own account and keeps a usable session", async ({
  administrator
}) => {
  const page = administrator;
  const username = process.env["E2E_ADMIN_USERNAME"]!;
  await page.goto("/#/admin");
  const row = await adminUserRow(page, username);
  const session = await authenticatedApi(page);
  expect(
    (await page.request.get(`${session.apiUrl}/api/v1/admin/status`, { headers: session.headers })).status()
  ).toBe(200);
  page.once("dialog", dialog => dialog.accept());
  const refused = await submitAndExpectApiResponse(
    page,
    row.getByRole("button", { name: "Заблокувати", exact: true }),
    `/api/v1/admin/users/${(await row.locator("small").innerText()).slice(1)}/status`,
    409,
    "PATCH"
  );
  await expectAdminError(page, refused);
  await expect(row.locator(".status-dot")).toHaveText("active");
  await expect(page.getByTitle("Відкрити профіль")).toContainText(username);
  const retained = await authenticatedApi(page);
  expect(
    (await page.request.get(`${retained.apiUrl}/api/v1/admin/status`, { headers: retained.headers })).status()
  ).toBe(200);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Адміністрування", exact: true })).toBeVisible();
  await expect((await adminUserRow(page, username)).locator(".status-dot")).toHaveText("active");
});

test("a duplicate subject preserves its name draft and can be corrected", async ({
  administrator,
  timedQuiz
}, testInfo) => {
  const page = administrator;
  const suffix = uniqueSuffix(testInfo);
  const existing = `Subject ${suffix}`;
  const corrected = `New ${suffix}`;
  await timedQuiz(existing, 5, "Owned subject fixture");
  await page.goto("/#/admin");
  const subjects = adminSection(page, "Предмети");
  const input = subjects.getByPlaceholder("Новий предмет");
  const submit = subjects.getByRole("button", { name: "Додати", exact: true });
  await input.fill(existing);
  const refused = await submitAndExpectApiResponse(page, submit, "/api/v1/admin/subjects", 409);
  await expectAdminError(page, refused);
  await expect(input).toHaveValue(existing);
  await expect(submit).toBeEnabled();
  await expect(subjects.locator(".admin-list__row").filter({ hasText: existing })).toHaveCount(1);
  await input.fill(corrected);
  const accepted = await submitAndExpectApiResponse(page, submit, "/api/v1/admin/subjects", 201);
  const subject = (await accepted.json()) as Subject;
  const row = subjects.locator(".admin-list__row").filter({ hasText: corrected });
  await expect(row).toBeVisible();
  await expect(input).toHaveValue("");
  page.once("dialog", dialog => dialog.accept());
  await submitAndExpectApiResponse(
    page,
    row.getByRole("button", { name: "Видалити", exact: true }),
    `/api/v1/admin/subjects/${subject.id}`,
    204,
    "DELETE"
  );
  await expect(row).toHaveCount(0);
});

test("a duplicate quiz name preserves the edit and succeeds after correction", async ({
  administrator,
  timedQuiz
}, testInfo) => {
  const page = administrator;
  const suffix = uniqueSuffix(testInfo);
  const existing = `Quiz ${suffix}`;
  const original = `Other ${suffix}`;
  const corrected = `Fixed ${suffix}`;
  await timedQuiz(existing, 5, "First owned quiz");
  const quiz = await timedQuiz(original, 5, "Second owned quiz");
  await page.goto("/#/admin");
  const quizzes = adminSection(page, "Тести");
  const namedRow = (name: string) =>
    quizzes.locator(".admin-table__row").filter({
      has: page.locator("strong").filter({ hasText: name })
    });
  await (await adminQuizRow(page, original)).getByRole("button", { name: "Редагувати", exact: true }).click();
  const input = quizzes.getByLabel("Назва", { exact: true });
  const submit = quizzes.getByRole("button", { name: "Зберегти", exact: true });
  await input.fill(existing);
  const refused = await submitAndExpectApiResponse(
    page,
    submit,
    `/api/v1/admin/quizzes/${quiz.id}`,
    409,
    "PUT"
  );
  await expectAdminError(page, refused);
  await expect(input).toHaveValue(existing);
  await expect(quizzes.getByLabel("Хвилин", { exact: true })).toHaveValue("5");
  await expect(namedRow(original)).toBeVisible();
  await input.fill(corrected);
  await submitAndExpectApiResponse(page, submit, `/api/v1/admin/quizzes/${quiz.id}`, 200, "PUT");
  await expect(namedRow(corrected)).toBeVisible();
  await expect(namedRow(original)).toHaveCount(0);
  await expect(await adminQuizRow(page, existing)).toBeVisible();
  await expect(input).toHaveValue("");
});

for (const operation of ["create", "edit"] as const) {
  test(`question ${operation} rejects an empty correct-answer set and keeps the draft for correction`, async ({
    administrator,
    timedQuiz
  }, testInfo) => {
    const page = administrator;
    const suffix = uniqueSuffix(testInfo);
    const name = `Question ${suffix}`;
    const original = `Existing ${suffix}`;
    const corrected = `Updated ${suffix}`;
    const quiz = await timedQuiz(name, 5, original);
    await page.goto("/#/admin");
    const questions = adminSection(page, "Запитання");
    const loaded = page.waitForResponse(
      candidate => new URL(candidate.url()).pathname === `/api/v1/admin/quizzes/${quiz.id}/questions`
    );
    await adminQuizRow(page, name);
    await questions.locator("select.admin-quiz-select").selectOption({ label: name });
    const response = await loaded;
    expect(response.status()).toBe(200);
    const [question] = (await response.json()) as AdminQuestion[];
    if (operation === "edit")
      await questions
        .locator("article")
        .filter({ hasText: original })
        .getByRole("button", { name: "Редагувати", exact: true })
        .click();
    const text = questions.getByLabel("Текст запитання");
    const answers = questions.locator(".admin-answer-grid input:not([type='checkbox'])");
    const correct = questions.locator(".admin-answer-grid input[type='checkbox']");
    await text.fill(corrected);
    for (let index = 0; index < 4; index += 1) {
      await answers.nth(index).fill(`Option ${index + 1}`);
      await correct.nth(index).uncheck();
    }
    const path =
      operation === "create"
        ? `/api/v1/admin/quizzes/${quiz.id}/questions`
        : `/api/v1/admin/questions/${question!.id}`;
    const method = operation === "create" ? "POST" : "PUT";
    const submit = questions.getByRole("button", {
      name: operation === "create" ? "Додати запитання" : "Зберегти запитання",
      exact: true
    });
    const refused = await submitAndExpectApiResponse(page, submit, path, 400, method);
    await expectAdminError(page, refused);
    await expect(text).toHaveValue(corrected);
    for (let index = 0; index < 4; index += 1)
      await expect(answers.nth(index)).toHaveValue(`Option ${index + 1}`);
    await expect(questions.locator("article").filter({ hasText: corrected })).toHaveCount(0);
    await expect(questions.locator("article").filter({ hasText: original })).toBeVisible();
    await correct.nth(1).check();
    await submitAndExpectApiResponse(page, submit, path, operation === "create" ? 201 : 200, method);
    const accepted = questions.locator("article").filter({ hasText: corrected });
    await expect(accepted).toBeVisible();
    await expect(questions.locator("article")).toHaveCount(operation === "create" ? 2 : 1);
    await expect(accepted.locator("li.is-correct")).toHaveText("Option 2 ✓");
    await expect(text).toHaveValue("");
  });
}

test("deleting a used subject fails without blocking a valid subsequent deletion", async ({
  administrator,
  timedQuiz
}, testInfo) => {
  const page = administrator;
  const suffix = uniqueSuffix(testInfo);
  const used = `Used ${suffix}`;
  const unused = `Unused ${suffix}`;
  const quiz = await timedQuiz(used, 5, "Keep this quiz and its subject");
  await page.goto("/#/admin");
  const subjects = adminSection(page, "Предмети");
  const row = subjects.locator(".admin-list__row").filter({ hasText: used });
  await expect(row).toBeVisible();
  const id = (await row.locator(".admin-id").innerText()).slice(1);
  page.once("dialog", dialog => dialog.accept());
  const refused = await submitAndExpectApiResponse(
    page,
    row.getByRole("button", { name: "Видалити", exact: true }),
    `/api/v1/admin/subjects/${id}`,
    409,
    "DELETE"
  );
  await expectAdminError(page, refused);
  await expect(row).toBeVisible();
  const session = await authenticatedApi(page);
  expect((await page.request.get(`${session.apiUrl}/api/v1/quizzes/${quiz.id}`)).status()).toBe(200);
  await subjects.getByPlaceholder("Новий предмет").fill(unused);
  const created = await submitAndExpectApiResponse(
    page,
    subjects.getByRole("button", { name: "Додати", exact: true }),
    "/api/v1/admin/subjects",
    201
  );
  const subject = (await created.json()) as Subject;
  const removable = subjects.locator(".admin-list__row").filter({ hasText: unused });
  await expect(removable).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await submitAndExpectApiResponse(
    page,
    removable.getByRole("button", { name: "Видалити", exact: true }),
    `/api/v1/admin/subjects/${subject.id}`,
    204,
    "DELETE"
  );
  await expect(removable).toHaveCount(0);
  await expect(row).toBeVisible();
});
