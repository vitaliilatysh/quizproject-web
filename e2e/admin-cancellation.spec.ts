import { expect } from "@playwright/test";
import { adminSection, adminUserRow, cancelAdminAction } from "./admin-helpers.js";
import {
  authenticatedApi,
  register,
  submitAndExpectApiResponse,
  uniqueSuffix,
  uniqueUsername
} from "./helpers.js";
import { test } from "./role-fixtures.js";
import type { AdminQuestion, Subject } from "../src/types.js";

test("cancelling subject deletion sends no mutation and confirmation still works", async ({
  administrator
}, testInfo) => {
  const page = administrator;
  const name = `Cancel ${uniqueSuffix(testInfo)}`;
  await page.goto("/#/admin");
  const subjects = adminSection(page, "Предмети");
  await subjects.getByPlaceholder("Новий предмет").fill(name);
  const created = await submitAndExpectApiResponse(
    page,
    subjects.getByRole("button", { name: "Додати", exact: true }),
    "/api/v1/admin/subjects",
    201
  );
  const subject = (await created.json()) as Subject;
  const row = subjects.locator(".admin-list__row").filter({ hasText: name });
  const button = row.getByRole("button", { name: "Видалити", exact: true });
  const path = `/api/v1/admin/subjects/${subject.id}`;
  await cancelAdminAction(page, button, path, "DELETE", async () => {
    await page.reload();
    await expect(row).toBeVisible();
  });
  page.once("dialog", dialog => dialog.accept());
  await submitAndExpectApiResponse(page, button, path, 204, "DELETE");
  await expect(row).toHaveCount(0);
});

test("cancelling quiz archiving keeps the quiz available until confirmation", async ({
  administrator,
  timedQuiz
}, testInfo) => {
  const page = administrator;
  const name = `Archive ${uniqueSuffix(testInfo)}`;
  const quiz = await timedQuiz(name, 5, "Owned archive cancellation");
  await page.goto("/#/admin");
  const row = adminSection(page, "Тести").locator(".admin-table__row").filter({ hasText: name });
  const button = row.getByRole("button", { name: "Архівувати", exact: true });
  const path = `/api/v1/admin/quizzes/${quiz.id}`;
  await cancelAdminAction(page, button, path, "DELETE", async () => {
    const session = await authenticatedApi(page);
    expect((await page.request.get(`${session.apiUrl}/api/v1/quizzes/${quiz.id}`)).status()).toBe(200);
    await expect(row).toBeVisible();
  });
  page.once("dialog", dialog => dialog.accept());
  await submitAndExpectApiResponse(page, button, path, 204, "DELETE");
  await expect(row).toHaveCount(0);
});

test("cancelling question deletion preserves its stored answers until confirmation", async ({
  administrator,
  timedQuiz
}, testInfo) => {
  const page = administrator;
  const name = `Delete ${uniqueSuffix(testInfo)}`;
  const text = `Keep ${uniqueSuffix(testInfo)}`;
  const quiz = await timedQuiz(name, 5, text);
  await page.goto("/#/admin");
  const questions = adminSection(page, "Запитання");
  const loaded = page.waitForResponse(
    candidate => new URL(candidate.url()).pathname === `/api/v1/admin/quizzes/${quiz.id}/questions`
  );
  await questions.locator("select.admin-quiz-select").selectOption({ label: name });
  const response = await loaded;
  expect(response.status()).toBe(200);
  const [question] = (await response.json()) as AdminQuestion[];
  const row = questions.locator("article").filter({ hasText: text });
  const button = row.getByRole("button", { name: "Видалити", exact: true });
  const path = `/api/v1/admin/questions/${question!.id}`;
  await cancelAdminAction(page, button, path, "DELETE", async () => {
    const session = await authenticatedApi(page);
    const stored = await page.request.get(`${session.apiUrl}/api/v1/admin/quizzes/${quiz.id}/questions`, {
      headers: session.headers
    });
    expect(stored.status()).toBe(200);
    expect(await stored.json()).toEqual([question]);
    await expect(row).toBeVisible();
  });
  page.once("dialog", dialog => dialog.accept());
  await submitAndExpectApiResponse(page, button, path, 204, "DELETE");
  await expect(row).toHaveCount(0);
});

test("cancelling user blocking keeps the student's access until confirmation", async ({
  page,
  administrator
}, testInfo) => {
  const username = uniqueUsername(testInfo, "cancel");
  await register(page, username, "CancelBlocking123!");
  await administrator.goto("/#/admin");
  const row = await adminUserRow(administrator, username);
  const id = (await row.locator("small").innerText()).slice(1);
  const button = row.getByRole("button", { name: "Заблокувати", exact: true });
  const path = `/api/v1/admin/users/${id}/status`;
  await cancelAdminAction(administrator, button, path, "PATCH", async () => {
    const session = await authenticatedApi(page);
    const profile = await page.request.get(`${session.apiUrl}/api/v1/users/me`, { headers: session.headers });
    expect(profile.status()).toBe(200);
    expect(await profile.json()).toMatchObject({ username, status: "active" });
    await expect(row.locator(".status-dot")).toHaveText("active");
  });
  administrator.once("dialog", dialog => dialog.accept());
  await submitAndExpectApiResponse(administrator, button, path, 200, "PATCH");
  await expect(row.locator(".status-dot")).toHaveText("blocked");
});
