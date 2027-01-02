import { expect, test } from "./coverage-fixtures.js";
import { fillRegistration, register, submitAndExpectApiResponse, uniqueUsername } from "./helpers.js";

// The one refusal here that is not the real API's. Its budget is counted per
// client address and shared by the whole run, so spending it for real would
// refuse the sign-ins of every other test. The answer below is the one
// RateLimitFilter writes; the backend's own tests hold it to that shape.
const refusal = {
  status: 429,
  headers: { "Retry-After": "37", "X-RateLimit-Limit": "5", "X-RateLimit-Remaining": "0" },
  json: { status: 429, error: "Too Many Requests", message: "Rate limit exceeded" }
};

test("a sign-in over the limit says when to retry and then works", async ({ page }, testInfo) => {
  const username = uniqueUsername(testInfo, "limit");
  const password = "RateLimit123!";
  await register(page, username, password);
  await page.getByRole("button", { name: "Вийти", exact: true }).click();
  await page.goto("/#/login");
  await page.route("**/api/v1/auth/login", route => route.fulfill(refusal), { times: 1 });
  await page.getByLabel("Логін", { exact: true }).fill(username);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  const submit = page.getByRole("button", { name: "Увійти", exact: true });
  await submitAndExpectApiResponse(page, submit, "/api/v1/auth/login", 429);
  await expect(page.getByRole("alert")).toHaveText("Забагато запитів. Спробуйте ще раз через 37 с.");
  await expect(page.getByLabel("Логін", { exact: true })).toHaveValue(username);

  await submitAndExpectApiResponse(page, submit, "/api/v1/auth/login", 200);
  await expect(page.getByTitle("Відкрити профіль")).toContainText(username);
});

test("a registration over the limit keeps the form for another try", async ({ page }, testInfo) => {
  const username = uniqueUsername(testInfo, "limreg");
  await page.goto("/#/signup");
  await page.route("**/api/v1/auth/register", route => route.fulfill(refusal), { times: 1 });
  await fillRegistration(page, username, "RateLimit123!");
  const submit = page.getByRole("button", { name: "Створити обліковий запис" });
  await submitAndExpectApiResponse(page, submit, "/api/v1/auth/register", 429);
  await expect(page.getByRole("alert")).toHaveText("Забагато запитів. Спробуйте ще раз через 37 с.");
  await submitAndExpectApiResponse(page, submit, "/api/v1/auth/register", 201);
  await expect(page).toHaveURL(/#\/quizzes$/);
});
