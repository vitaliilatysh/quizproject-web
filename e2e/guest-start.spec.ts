import { expect, test } from "./coverage-fixtures.js";
import {
  BASELINE_QUIZ_ID,
  BASELINE_QUIZ_NAME,
  fillRegistration,
  submitAndExpectApiResponse,
  uniqueUsername
} from "./helpers.js";
import type { Attempt } from "../src/types.js";

for (const authentication of ["login", "registration"] as const) {
  test(`a guest starts the selected quiz exactly once after ${authentication}`, async ({
    page,
    request,
    baseURL
  }, testInfo) => {
    const username = uniqueUsername(testInfo, "guest");
    const password = "GuestStart123!";
    if (authentication === "login") {
      const registered = await request.post(`${process.env["E2E_API_URL"] || baseURL}/api/v1/auth/register`, {
        data: { username, password, firstName: "Guest", lastName: "Reader" }
      });
      expect(registered.status()).toBe(201);
    }

    let starts = 0;
    page.on("request", candidate => {
      if (
        /^\/api\/v1\/quizzes\/\d+\/attempts$/.test(new URL(candidate.url()).pathname) &&
        candidate.method() === "POST"
      )
        starts += 1;
    });
    await page.goto("/#/quizzes");
    await page
      .locator(".quiz-card")
      .filter({ hasText: BASELINE_QUIZ_NAME })
      .getByRole("button", { name: "Розпочати тест" })
      .click();
    await expect(page).toHaveURL(/#\/login$/);
    await expect(page.getByRole("heading", { name: "З поверненням" })).toBeVisible();
    expect(starts).toBe(0);

    if (authentication === "login") {
      await page.getByLabel("Логін", { exact: true }).fill(username);
      await page.getByLabel("Пароль", { exact: true }).fill("WrongGuest123!");
      await submitAndExpectApiResponse(
        page,
        page.getByRole("button", { name: "Увійти" }),
        "/api/v1/auth/login",
        401
      );
      await expect(page.getByRole("alert")).toHaveText("Невірний логін або пароль.");
      expect(starts).toBe(0);
      await page.getByLabel("Пароль", { exact: true }).fill(password);
    } else {
      await page.getByRole("link", { name: "Зареєструватися", exact: true }).click();
      await fillRegistration(page, username, password);
    }

    const started = page.waitForResponse(
      candidate =>
        new URL(candidate.url()).pathname === `/api/v1/quizzes/${BASELINE_QUIZ_ID}/attempts` &&
        candidate.request().method() === "POST"
    );
    await submitAndExpectApiResponse(
      page,
      page.getByRole("button", { name: authentication === "login" ? "Увійти" : "Створити обліковий запис" }),
      `/api/v1/auth/${authentication === "login" ? "login" : "register"}`,
      authentication === "login" ? 200 : 201
    );
    const response = await started;
    expect(response.status()).toBe(201);
    const attempt = (await response.json()) as Attempt;
    expect(attempt.quizId).toBe(BASELINE_QUIZ_ID);
    await expect(page).toHaveURL(url => url.hash === `#/attempt/${attempt.attemptId}`);
    await expect(page.getByRole("heading", { name: `Тест #${BASELINE_QUIZ_ID}` })).toBeVisible();
    await expect(page.getByTitle("Відкрити профіль")).toContainText(username);
    expect(starts).toBe(1);

    await page.reload();
    await expect(page.getByRole("heading", { name: `Тест #${BASELINE_QUIZ_ID}` })).toBeVisible();
    await expect(page).toHaveURL(url => url.hash === `#/attempt/${attempt.attemptId}`);
    expect(starts).toBe(1);
  });
}
