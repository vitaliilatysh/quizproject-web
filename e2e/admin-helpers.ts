import { expect, type Locator, type Page, type Request, type Response } from "@playwright/test";
import type { AdminUser, ApiErrorBody } from "../src/types.js";

export function adminSection(page: Page, title: string): Locator {
  return page.locator("section.admin-card").filter({
    has: page.getByRole("heading", { name: title, exact: true })
  });
}

export async function adminUserRow(page: Page, username: string): Promise<Locator> {
  const panel = adminSection(page, "Користувачі");
  await expect(panel).toBeVisible();
  const row = panel.locator(".admin-table__row").filter({ has: page.getByText(username, { exact: true }) });
  while (!(await row.count())) {
    const next = panel.getByRole("button", { name: "Далі", exact: true });
    await expect(next, `Find the owned test account ${username}`).toBeEnabled();
    const loaded = page.waitForResponse(
      candidate => new URL(candidate.url()).pathname === "/api/v1/admin/users"
    );
    await next.click();
    const response = await loaded;
    expect(response.status()).toBe(200);
    const users = (await response.json()) as AdminUser[];
    await expect(panel.locator(".admin-table__row > div > strong")).toHaveText(
      users.map(user => user.username)
    );
  }
  await expect(row).toBeVisible();
  return row;
}

export async function expectAdminError(page: Page, response: Response): Promise<void> {
  const body = (await response.json()) as ApiErrorBody;
  expect(body.message).toBeTruthy();
  await expect(page.locator(".toast--error").last()).toContainText(body.message);
}

export async function cancelAdminAction(
  page: Page,
  button: Locator,
  path: string,
  method: "DELETE" | "PATCH",
  verify: () => Promise<void>
): Promise<void> {
  let writes = 0;
  const observe = (request: Request): void => {
    if (new URL(request.url()).pathname === path && request.method() === method) writes += 1;
  };
  page.on("request", observe);
  try {
    page.once("dialog", dialog => dialog.dismiss());
    await button.click();
    await verify();
    expect(writes).toBe(0);
  } finally {
    page.off("request", observe);
  }
}
