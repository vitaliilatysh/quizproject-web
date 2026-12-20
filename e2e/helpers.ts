import { randomBytes } from "node:crypto";
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
  type Response,
  type TestInfo
} from "@playwright/test";
import type { TokenResponse } from "../src/types.js";

export const BASELINE_QUIZ_NAME = process.env["E2E_QUIZ_NAME"] ?? "";
export const BASELINE_QUIZ_ID = Number(process.env["E2E_QUIZ_ID"]);

export function uniqueSuffix(testInfo: TestInfo): string {
  return `${testInfo.retry}${randomBytes(5).toString("hex")}`;
}

export function uniqueUsername(testInfo: TestInfo, prefix: string): string {
  // Keep the random suffix and retry intact within the API's 15-character limit.
  const suffix = uniqueSuffix(testInfo);
  return `${prefix.slice(0, 15 - suffix.length)}${suffix}`;
}

/** Seed a private account without authenticating the browser that will exercise its route guards. */
export async function registerViaApi(
  request: APIRequestContext,
  apiUrl: string,
  username: string,
  password: string
): Promise<TokenResponse> {
  const response = await request.post(`${apiUrl}/api/v1/auth/register`, {
    data: { username, password, firstName: "Endtoend", lastName: "Student" }
  });
  expect(response.status()).toBe(201);
  return (await response.json()) as TokenResponse;
}

export async function submitAndExpectApiResponse(
  page: Page,
  button: Locator,
  path: string,
  expectedStatus: number,
  method: "POST" | "PUT" | "PATCH" | "DELETE" = "POST"
): Promise<Response> {
  const [response] = await Promise.all([
    page.waitForResponse(
      candidate => new URL(candidate.url()).pathname === path && candidate.request().method() === method
    ),
    button.click()
  ]);
  if (response.status() !== expectedStatus) {
    throw new Error(`${path} returned ${response.status()}: ${await response.text()}`);
  }
  return response;
}

export async function fillRegistration(
  page: Page,
  username: string,
  password: string,
  confirmation = password
): Promise<void> {
  await page.getByLabel("Ім’я", { exact: true }).fill("Endtoend");
  await page.getByLabel("Прізвище", { exact: true }).fill("Student");
  await page.getByLabel("Логін", { exact: true }).fill(username);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByLabel("Повторіть пароль", { exact: true }).fill(confirmation);
}

/** Read only this test reader's credentials; the app may refresh them during setup. */
export async function authenticatedApi(page: Page): Promise<{
  apiUrl: string;
  headers: { Authorization: string };
}> {
  return page.evaluate(() => {
    const value = sessionStorage.getItem("quizproject.session");
    if (!value) throw new Error("An authenticated test session is required.");
    const { apiUrl, accessToken } = JSON.parse(value) as { apiUrl: string; accessToken: string };
    return { apiUrl, headers: { Authorization: `Bearer ${accessToken}` } };
  });
}

export async function register(page: Page, username: string, password: string): Promise<void> {
  await page.goto("/#/signup");
  await fillRegistration(page, username, password);
  await submitAndExpectApiResponse(
    page,
    page.getByRole("button", { name: "Створити обліковий запис" }),
    "/api/v1/auth/register",
    201
  );
  await expect(page).toHaveURL(/#\/quizzes$/);
}

export async function login(
  page: Page,
  username: string,
  password: string,
  expectedHash = "#/quizzes"
): Promise<void> {
  await page.goto("/#/login");
  await page.getByLabel("Логін", { exact: true }).fill(username);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await submitAndExpectApiResponse(
    page,
    page.getByRole("button", { name: "Увійти" }),
    "/api/v1/auth/login",
    200
  );
  await expect(page).toHaveURL(url => url.hash === expectedHash);
}
