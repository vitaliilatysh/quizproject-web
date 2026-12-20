import { expect } from "@playwright/test";
import { authenticatedApi, login, register, submitAndExpectApiResponse, uniqueUsername } from "./helpers.js";
import { test } from "./role-fixtures.js";
import type { AdminUser } from "../src/types.js";

test("blocking ends a student's session and activation requires a fresh login", async ({
  page,
  administrator
}, testInfo) => {
  // Sort this private reader ahead of the suite's other accounts in the users panel.
  const username = uniqueUsername(testInfo, "aaaa");
  const password = "BlockedReader123!";
  await register(page, username, password);
  const previous = await authenticatedApi(page);
  expect(
    (
      await page.request.get(`${previous.apiUrl}/api/v1/users/me`, {
        headers: previous.headers
      })
    ).status()
  ).toBe(200);
  const refreshToken = await page.evaluate(
    () =>
      (JSON.parse(sessionStorage.getItem("quizproject.session")!) as { refreshToken: string }).refreshToken
  );

  await administrator.goto("/#/admin");
  const users = administrator.locator("section.admin-card").filter({
    has: administrator.getByRole("heading", { name: "Користувачі", exact: true })
  });
  const reader = users.locator(".admin-table__row").filter({ hasText: username });
  await expect(reader).toBeVisible();
  const rejected = page.waitForResponse(candidate => {
    const path = new URL(candidate.url()).pathname;
    return candidate.status() === 401 && ["/api/v1/users/me", "/api/v1/auth/refresh"].includes(path);
  });
  administrator.once("dialog", dialog => dialog.accept());
  const blockedResponse = administrator.waitForResponse(
    candidate =>
      /\/api\/v1\/admin\/users\/\d+\/status$/.test(new URL(candidate.url()).pathname) &&
      candidate.request().method() === "PATCH"
  );
  await reader.getByRole("button", { name: "Заблокувати", exact: true }).click();
  const blocked = await blockedResponse;
  expect(blocked.status()).toBe(200);
  const user = (await blocked.json()) as AdminUser;
  expect(user).toMatchObject({ username, status: "blocked" });
  await expect(reader.locator(".status-dot")).toHaveText("blocked");

  // Either the next protected read or a refresh already in flight detects revocation.
  await page.goto("/#/profile");
  expect((await rejected).status()).toBe(401);
  await expect(page).toHaveURL(/#\/login$/);
  await expect(page.getByTitle("Відкрити профіль")).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("quizproject.session"))).toBeNull();

  await page.getByLabel("Логін", { exact: true }).fill(username);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  const submit = page.getByRole("button", { name: "Увійти" });
  await submitAndExpectApiResponse(page, submit, "/api/v1/auth/login", 401);
  await expect(page.getByRole("alert")).toHaveText("Невірний логін або пароль.");
  await expect(submit).toBeEnabled();

  const activatedResponse = administrator.waitForResponse(
    candidate =>
      new URL(candidate.url()).pathname === `/api/v1/admin/users/${user.id}/status` &&
      candidate.request().method() === "PATCH"
  );
  await reader.getByRole("button", { name: "Активувати", exact: true }).click();
  const activated = await activatedResponse;
  expect(activated.status()).toBe(200);
  expect(await activated.json()).toMatchObject({ id: user.id, username, status: "active" });
  await expect(reader.locator(".status-dot")).toHaveText("active");

  // Activation permits a new login; it must not revive either old credential.
  expect(
    (
      await page.request.get(`${previous.apiUrl}/api/v1/users/me`, {
        headers: previous.headers
      })
    ).status()
  ).toBe(401);
  expect(
    (
      await page.request.post(`${previous.apiUrl}/api/v1/auth/refresh`, {
        data: { refreshToken }
      })
    ).status()
  ).toBe(401);
  await login(page, username, password, "#/profile");
  await expect(page.getByRole("heading", { name: "Endtoend Student" })).toBeVisible();
  await expect(page.getByText(`@${username}`, { exact: true })).toBeVisible();
  await expect(administrator.getByRole("heading", { name: "Адміністрування", exact: true })).toBeVisible();
});
