import { expect } from "@playwright/test";
import { login, registerViaApi, uniqueUsername } from "./helpers.js";
import { test } from "./role-fixtures.js";

for (const transition of ["logout", "direct login"] as const) {
  test(`an ADMIN to USER handover through ${transition} clears protected administrator data`, async ({
    administrator,
    request,
    baseURL
  }, testInfo) => {
    const page = administrator;
    const username = uniqueUsername(testInfo, "down");
    const password = "StudentHandover123!";
    await registerViaApi(request, process.env["E2E_API_URL"] || baseURL!, username, password);
    await page.goto("/#/profile");
    await expect(page.getByText(`@${process.env["E2E_ADMIN_USERNAME"]}`, { exact: true })).toBeVisible();
    const users = page.waitForResponse(
      candidate => new URL(candidate.url()).pathname === "/api/v1/admin/users"
    );
    const results = page.waitForResponse(
      candidate => new URL(candidate.url()).pathname === "/api/v1/admin/results"
    );
    await page.goto("/#/admin");
    expect((await users).status()).toBe(200);
    expect((await results).status()).toBe(200);
    const usersPanel = page.locator("section.admin-card").filter({
      has: page.getByRole("heading", { name: "Користувачі", exact: true })
    });
    await expect(usersPanel.locator(".admin-table__row").first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Усі результати", exact: true })).toBeVisible();

    let documentLoads = 0;
    page.on("domcontentloaded", () => {
      documentLoads += 1;
    });
    if (transition === "logout") {
      // Keep the loaded admin cache, then sign out from the public catalogue.
      await page.goto("/#/quizzes");
      await expect(page.getByRole("heading", { name: "Каталог тестів", exact: true })).toBeVisible();
      const ended = page.waitForResponse(
        candidate =>
          new URL(candidate.url()).pathname === "/api/v1/auth/logout" &&
          candidate.request().method() === "POST"
      );
      await page.getByRole("button", { name: "Вийти", exact: true }).click();
      expect((await ended).status()).toBe(204);
      await expect(page.getByTitle("Відкрити профіль")).toHaveCount(0);
      await expect(page).toHaveURL(url => url.hash === "#/");
    }
    await login(page, username, password);
    await expect(page.getByRole("link", { name: "Адміністрування", exact: true })).toHaveCount(0);
    await page.getByTitle("Відкрити профіль").click();
    await expect(page.getByRole("heading", { name: "Endtoend Student" })).toBeVisible();
    await expect(page.getByText(`@${username}`, { exact: true })).toBeVisible();
    await expect(page.getByText(`@${process.env["E2E_ADMIN_USERNAME"]}`, { exact: true })).toHaveCount(0);

    const refused = page.waitForResponse(
      candidate => new URL(candidate.url()).pathname === "/api/v1/admin/subjects"
    );
    await page.goto("/#/admin");
    expect((await refused).status()).toBe(403);
    await expect(page.getByRole("heading", { name: "Панель недоступна", exact: true })).toBeVisible();
    await expect(
      page.getByText("Для цієї сторінки потрібна роль адміністратора.", { exact: true })
    ).toBeVisible();
    await expect(page.locator(".admin-card, .admin-table__row, .admin-stats")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Створити тест", exact: true })).toHaveCount(0);
    await expect(page.getByTitle("Відкрити профіль")).toContainText(username);
    const personalResults = page.waitForResponse(
      candidate => new URL(candidate.url()).pathname === "/api/v1/results/me"
    );
    await page.goto("/#/results");
    const personal = await personalResults;
    expect(personal.status()).toBe(200);
    expect(await personal.json()).toEqual([]);
    await expect(page.getByRole("heading", { name: "Історія ще порожня" })).toBeVisible();
    await expect(page.locator(".result-summary strong")).toHaveText(["0", "0%", "0%"]);
    expect(documentLoads).toBe(0);
  });
}
