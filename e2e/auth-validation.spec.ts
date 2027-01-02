import { expect, test } from "./coverage-fixtures.js";
import { fillRegistration, login, register, submitAndExpectApiResponse, uniqueUsername } from "./helpers.js";

test("registration blocks invalid fields and passwords before sending one corrected request", async ({
  page
}, testInfo) => {
  let registrations = 0;
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/v1/auth/register" && request.method() === "POST")
      registrations += 1;
  });
  await page.goto("/#/signup");
  await fillRegistration(page, "tiny", "short");
  const submit = page.getByRole("button", { name: "Створити обліковий запис" });
  await submit.click();
  expect(
    await page
      .getByLabel("Логін", { exact: true })
      .evaluate(input => (input as HTMLInputElement).validity.tooShort)
  ).toBe(true);
  expect(
    await page
      .getByLabel("Пароль", { exact: true })
      .evaluate(input => (input as HTMLInputElement).validity.tooShort)
  ).toBe(true);

  const username = uniqueUsername(testInfo, "valid");
  await fillRegistration(page, username, "StartPass123!", "OtherPass123!");
  await submit.click();
  await expect(page.getByRole("alert")).toHaveText("Паролі не збігаються.");
  await fillRegistration(page, username, "Bad Space123!");
  await submit.click();
  await expect(page.getByRole("alert")).toHaveText("Пароль не повинен містити пробіли.");
  expect(registrations).toBe(0);

  await fillRegistration(page, username, "ValidPass123!");
  await submitAndExpectApiResponse(page, submit, "/api/v1/auth/register", 201);
  await expect(page).toHaveURL(/#\/quizzes$/);
  await expect(page.getByTitle("Відкрити профіль")).toContainText(username);
  expect(registrations).toBe(1);
});

test("an occupied username shows the API conflict and can be corrected in the same form", async ({
  page
}, testInfo) => {
  const existing = uniqueUsername(testInfo, "dupe");
  await register(page, existing, "InitialPass123!");
  await page.getByRole("button", { name: "Вийти", exact: true }).click();
  await expect(page).toHaveURL(url => url.hash === "#/");
  await page.goto("/#/signup");
  await fillRegistration(page, existing, "OtherPass123!");
  const submit = page.getByRole("button", { name: "Створити обліковий запис" });
  await submitAndExpectApiResponse(page, submit, "/api/v1/auth/register", 409);
  await expect(page.getByRole("alert")).toHaveText("Цей логін уже зайнятий. Оберіть інший.");
  await expect(page).toHaveURL(/#\/signup$/);
  await expect(submit).toBeEnabled();

  const corrected = uniqueUsername(testInfo, "free");
  await page.getByLabel("Логін", { exact: true }).fill(corrected);
  await submitAndExpectApiResponse(page, submit, "/api/v1/auth/register", 201);
  await expect(page).toHaveURL(/#\/quizzes$/);
  await expect(page.getByTitle("Відкрити профіль")).toContainText(corrected);
});

test("a wrong login password leaves the form usable for a successful retry", async ({ page }, testInfo) => {
  const username = uniqueUsername(testInfo, "login");
  await register(page, username, "CorrectPass123!");
  await page.getByRole("button", { name: "Вийти", exact: true }).click();
  await expect(page).toHaveURL(url => url.hash === "#/");
  await page.goto("/#/login");
  await page.getByLabel("Логін", { exact: true }).fill(username);
  await page.getByLabel("Пароль", { exact: true }).fill("WrongPass123!");
  const submit = page.getByRole("button", { name: "Увійти", exact: true });
  await submitAndExpectApiResponse(page, submit, "/api/v1/auth/login", 401);
  await expect(page.getByRole("alert")).toHaveText("Невірний логін або пароль.");
  await expect(page).toHaveURL(/#\/login$/);
  await expect(page.getByTitle("Відкрити профіль")).toHaveCount(0);
  await expect(submit).toBeEnabled();

  await page.getByLabel("Пароль", { exact: true }).fill("CorrectPass123!");
  await submitAndExpectApiResponse(page, submit, "/api/v1/auth/login", 200);
  await expect(page).toHaveURL(/#\/quizzes$/);
  await expect(page.getByTitle("Відкрити профіль")).toContainText(username);
});

test("password validation and API refusals preserve the session until a corrected change succeeds", async ({
  page
}, testInfo) => {
  const username = uniqueUsername(testInfo, "pass");
  const current = "InitialPass123!";
  const changed = "UpdatedPass123!";
  await register(page, username, current);
  await page.getByTitle("Відкрити профіль").click();
  await expect(page.getByRole("heading", { name: "Endtoend Student" })).toBeVisible();
  const path = "/api/v1/users/me/password";
  let requests = 0;
  page.on("request", request => {
    if (new URL(request.url()).pathname === path && request.method() === "PUT") requests += 1;
  });
  const submit = page.getByRole("button", { name: "Оновити пароль" });
  const oldPassword = page.getByLabel("Поточний пароль", { exact: true });
  const newPassword = page.getByLabel("Новий пароль", { exact: true });
  const confirmation = page.getByLabel("Повторіть новий пароль", { exact: true });
  await oldPassword.fill(current);
  await newPassword.fill(changed);
  await confirmation.fill("DifferentPass123!");
  await submit.click();
  await expect(page.getByRole("alert")).toHaveText("Нові паролі не збігаються.");
  await newPassword.fill("Bad Space123!");
  await confirmation.fill("Bad Space123!");
  await submit.click();
  await expect(page.getByRole("alert")).toHaveText("Новий пароль не повинен містити пробіли.");
  expect(requests).toBe(0);

  await oldPassword.fill("WrongPass123!");
  await newPassword.fill(changed);
  await confirmation.fill(changed);
  await submitAndExpectApiResponse(page, submit, path, 400, "PUT");
  await expect(page.getByRole("alert")).toHaveText("Поточний пароль неправильний.");
  await expect(page.getByTitle("Відкрити профіль")).toContainText(username);
  await oldPassword.fill(current);
  await newPassword.fill(current);
  await confirmation.fill(current);
  await submitAndExpectApiResponse(page, submit, path, 409, "PUT");
  await expect(page.getByRole("alert")).toHaveText("Новий пароль має відрізнятися від поточного.");
  await expect(page).toHaveURL(/#\/profile$/);

  await newPassword.fill(changed);
  await confirmation.fill(changed);
  await submitAndExpectApiResponse(page, submit, path, 204, "PUT");
  await expect(page).toHaveURL(/#\/login$/);
  expect(requests).toBe(3);
  await login(page, username, changed);
});
