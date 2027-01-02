import { expect, test } from "./coverage-fixtures.js";
import { authenticatedApi, register, uniqueSuffix, uniqueUsername } from "./helpers.js";

test("a guest opening administration is sent to login and cannot read admin data", async ({ page }) => {
  const adminRequests: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/v1/admin/")) adminRequests.push(request.url());
  });
  await page.goto("/#/admin");
  await expect(page).toHaveURL(/#\/login$/);
  await expect(page.getByRole("heading", { name: "З поверненням" })).toBeVisible();
  expect(adminRequests).toEqual([]);
  await expect(page.getByRole("link", { name: "Адміністрування" })).toHaveCount(0);

  const apiUrl = process.env["E2E_API_URL"] || new URL(page.url()).origin;
  expect((await page.request.get(`${apiUrl}/api/v1/admin/users`)).status()).toBe(401);
});

test("a student receives admin read and write refusals without losing their session", async ({
  page
}, testInfo) => {
  const username = uniqueUsername(testInfo, "deny");
  await register(page, username, "AccessPass123!");
  await expect(page.getByRole("link", { name: "Адміністрування" })).toHaveCount(0);

  const refused = page.waitForResponse(
    response => new URL(response.url()).pathname === "/api/v1/admin/subjects"
  );
  await page.goto("/#/admin");
  expect((await refused).status()).toBe(403);
  await expect(page.getByRole("heading", { name: "Панель недоступна" })).toBeVisible();
  await expect(page.getByText("Для цієї сторінки потрібна роль адміністратора.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Створити тест" })).toHaveCount(0);
  await expect(page).toHaveURL(/#\/admin$/);

  const { apiUrl, headers } = await authenticatedApi(page);
  const mutation = await page.request.post(`${apiUrl}/api/v1/admin/subjects`, {
    headers,
    data: { name: `Denied ${uniqueSuffix(testInfo)}` }
  });
  expect(mutation.status()).toBe(403);
  await expect(page.getByTitle("Відкрити профіль")).toContainText(username);
  await page.getByTitle("Відкрити профіль").click();
  await expect(page.getByRole("heading", { name: "Endtoend Student" })).toBeVisible();
  await expect(page.getByText(`@${username}`, { exact: true })).toBeVisible();
});
