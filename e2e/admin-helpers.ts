import { expect, type Locator, type Page, type Request, type Response } from "@playwright/test";
import type { ApiErrorBody } from "../src/types.js";

export function adminSection(page: Page, title: string): Locator {
  return page.locator("section.admin-card").filter({
    has: page.getByRole("heading", { name: title, exact: true })
  });
}

async function collectionRow(
  page: Page,
  title: string,
  resource: string,
  field: string,
  name: string
): Promise<Locator> {
  const panel = adminSection(page, title);
  await expect(panel).toBeVisible();
  const row = panel.locator(".admin-table__row").filter({ has: page.getByText(name, { exact: true }) });
  const move = async (direction: "Назад" | "Далі") => {
    const button = panel.getByRole("button", { name: direction, exact: true });
    await expect(button, `Find the owned fixture ${name}`).toBeEnabled();
    const loaded = page.waitForResponse(
      candidate => new URL(candidate.url()).pathname === `/api/v1/admin/${resource}`
    );
    await button.click();
    const response = await loaded;
    expect(response.status()).toBe(200);
    const rows = (await response.json()) as Record<string, unknown>[];
    await expect(panel.locator(".admin-table__row > div > strong")).toHaveText(
      rows.map(value => String(value[field]))
    );
  };
  const previous = panel.getByRole("button", { name: "Назад", exact: true });
  while (!(await row.count()) && (await previous.isVisible()) && (await previous.isEnabled()))
    await move("Назад");
  while (!(await row.count())) await move("Далі");
  await expect(row).toBeVisible();
  return row;
}

export const adminUserRow = (page: Page, username: string): Promise<Locator> =>
  collectionRow(page, "Користувачі", "users", "username", username);

export const adminQuizRow = (page: Page, name: string): Promise<Locator> =>
  collectionRow(page, "Тести", "quizzes", "name", name);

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
