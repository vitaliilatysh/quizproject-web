import { expect } from "@playwright/test";
import { chooseFirstAnswer, draft, startAttempt } from "./attempt-helpers.js";
import { login, register, submitAndExpectApiResponse, uniqueUsername } from "./helpers.js";
import { test } from "./role-fixtures.js";
import type { AttemptCompletion } from "../src/types.js";

test("an attempt finished on one device shows its result on the other", async ({
  page,
  secondDevice
}, testInfo) => {
  const username = uniqueUsername(testInfo, "devices");
  const password = "TwoDevices1!";
  await register(page, username, password);
  const attempt = await startAttempt(page);
  await chooseFirstAnswer(page);

  // The other device has the same attempt open, with a different draft.
  await login(secondDevice, username, password);
  await secondDevice.goto(`/#/attempt/${attempt.attemptId}`);
  await expect(secondDevice.getByRole("heading", { name: `Тест #${attempt.quizId}` })).toBeVisible();
  await secondDevice.locator("label.answer-option").nth(1).click();

  const path = `/api/v1/attempts/${attempt.attemptId}/complete`;
  page.on("dialog", dialog => dialog.accept());
  secondDevice.on("dialog", dialog => dialog.accept());
  const completed = await submitAndExpectApiResponse(
    page,
    page.getByRole("button", { name: "Завершити тест" }),
    path,
    200
  );
  const { score } = (await completed.json()) as AttemptCompletion;

  await submitAndExpectApiResponse(
    secondDevice,
    secondDevice.getByRole("button", { name: "Завершити тест" }),
    path,
    409
  );
  await expect(secondDevice.getByRole("heading", { name: "Ваш результат" })).toBeVisible();
  await expect(secondDevice.locator(".completion__score")).toHaveText(`${score}%`);
  await expect.poll(() => draft(secondDevice, attempt.attemptId)).toBeNull();

  // One attempt, one result, whichever device asks.
  await secondDevice.getByRole("link", { name: "Історія результатів" }).click();
  await expect(secondDevice.locator(".result-row")).toHaveCount(1);
});

test("changing the password signs the reader's other device out", async ({
  page,
  secondDevice
}, testInfo) => {
  const username = uniqueUsername(testInfo, "pwdev");
  const password = "OldDevice123!";
  const changed = "NewDevice123!";
  await register(page, username, password);
  await login(secondDevice, username, password);

  await page.getByTitle("Відкрити профіль").click();
  await page.getByLabel("Поточний пароль", { exact: true }).fill(password);
  await page.getByLabel("Новий пароль", { exact: true }).fill(changed);
  await page.getByLabel("Повторіть новий пароль", { exact: true }).fill(changed);
  await submitAndExpectApiResponse(
    page,
    page.getByRole("button", { name: "Оновити пароль" }),
    "/api/v1/users/me/password",
    204,
    "PUT"
  );

  // Whichever comes first there, the next protected read or a silent refresh,
  // is refused.
  await secondDevice.goto("/#/profile");
  await expect(secondDevice).toHaveURL(/#\/login$/);
  await expect(secondDevice.getByTitle("Відкрити профіль")).toHaveCount(0);
  expect(await secondDevice.evaluate(() => sessionStorage.getItem("quizproject.session"))).toBeNull();

  await secondDevice.getByLabel("Логін", { exact: true }).fill(username);
  await secondDevice.getByLabel("Пароль", { exact: true }).fill(password);
  await submitAndExpectApiResponse(
    secondDevice,
    secondDevice.getByRole("button", { name: "Увійти" }),
    "/api/v1/auth/login",
    401
  );
  await login(secondDevice, username, changed, "#/profile");
});
