import { expect, type Locator, type Response } from "@playwright/test";

export interface PageResult<T> {
  rows: T[];
  number: number;
  total: number;
  pages: number;
}

export async function readPage<T>(
  response: Response,
  number: number,
  expectedTotal?: number
): Promise<PageResult<T>> {
  expect(response.status()).toBe(200);
  const query = new URL(response.url()).searchParams;
  expect(query.get("page")).toBe(String(number));
  expect(query.get("size")).toBe("20");
  const headers = response.headers();
  expect(headers["x-page-number"]).toBe(String(number));
  expect(headers["x-page-size"]).toBe("20");
  const total = Number(headers["x-total-count"]);
  expect(Number.isSafeInteger(total)).toBe(true);
  expect(total).toBeGreaterThanOrEqual(0);
  if (expectedTotal !== undefined) expect(total).toBe(expectedTotal);
  const pages = Math.ceil(total / 20);
  expect(headers["x-total-pages"]).toBe(String(pages));
  const rows = (await response.json()) as T[];
  expect(rows).toHaveLength(Math.max(0, Math.min(20, total - number * 20)));
  return { rows, number, total, pages };
}

export async function expectPager(scope: Locator, label: string, page: PageResult<unknown>): Promise<void> {
  if (page.pages <= 1) {
    await expect(scope.locator(".pager")).toHaveCount(0);
    return;
  }
  await expect(scope.locator(".pager__status")).toHaveText(
    `${label} ${page.number * 20 + 1}–${Math.min((page.number + 1) * 20, page.total)} з ${page.total}`
  );
  const previous = scope.getByRole("button", { name: "Назад", exact: true });
  const next = scope.getByRole("button", { name: "Далі", exact: true });
  if (page.number === 0) await expect(previous).toBeDisabled();
  else await expect(previous).toBeEnabled();
  if (page.number === page.pages - 1) await expect(next).toBeDisabled();
  else await expect(next).toBeEnabled();
}
