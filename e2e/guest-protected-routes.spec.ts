import { expect, test } from "./coverage-fixtures.js";
import { BASELINE_QUIZ_ID, login, registerViaApi, uniqueUsername } from "./helpers.js";
import type { Attempt } from "../src/types.js";

for (const target of ["profile", "results", "attempt"] as const) {
  test(`a guest cannot open ${target} and returns to it after login`, async ({
    page,
    request,
    baseURL
  }, testInfo) => {
    const username = uniqueUsername(testInfo, "guard");
    const password = "RouteGuard123!";
    const apiUrl = process.env["E2E_API_URL"] || baseURL!;
    const tokens = await registerViaApi(request, apiUrl, username, password);
    let attempt: Attempt | null = null;
    if (target === "attempt") {
      const started = await request.post(`${apiUrl}/api/v1/quizzes/${BASELINE_QUIZ_ID}/attempts`, {
        headers: { Authorization: `Bearer ${tokens.accessToken}` }
      });
      expect(started.status()).toBe(201);
      attempt = (await started.json()) as Attempt;
    }
    const hash = target === "attempt" ? `#/attempt/${attempt!.attemptId}` : `#/${target}`;
    const apiPath =
      target === "attempt"
        ? `/api/v1/attempts/${attempt!.attemptId}`
        : target === "profile"
          ? "/api/v1/users/me"
          : "/api/v1/results/me";
    let privateReads = 0;
    page.on("request", candidate => {
      if (/^\/api\/v1\/(?:users\/me|results\/me|attempts\/)/.test(new URL(candidate.url()).pathname))
        privateReads += 1;
    });

    await page.goto(`/${hash}`);
    await expect(page).toHaveURL(/#\/login$/);
    await expect(page.getByRole("heading", { name: "З поверненням" })).toBeVisible();
    await expect(page.getByTitle("Відкрити профіль")).toHaveCount(0);
    await expect(page.locator(".question-card, .result-row")).toHaveCount(0);
    expect(privateReads).toBe(0);
    expect(await page.evaluate(() => sessionStorage.getItem("quizproject.session"))).toBeNull();
    expect((await request.get(`${apiUrl}${apiPath}`)).status()).toBe(401);
    if (target === "results")
      expect((await request.get(`${apiUrl}/api/v1/results/me/summary`)).status()).toBe(401);
    if (target === "attempt")
      expect((await request.post(`${apiUrl}${apiPath}/complete`, { data: { answerIds: [] } })).status()).toBe(
        401
      );

    const granted = page.waitForResponse(candidate => new URL(candidate.url()).pathname === apiPath);
    const totals =
      target === "results"
        ? page.waitForResponse(
            candidate => new URL(candidate.url()).pathname === "/api/v1/results/me/summary"
          )
        : null;
    await login(page, username, password, hash);
    const response = await granted;
    expect(response.status()).toBe(200);
    await expect(page.getByTitle("Відкрити профіль")).toContainText(username);
    if (target === "profile") {
      await expect(page.getByRole("heading", { name: "Endtoend Student" })).toBeVisible();
      await expect(page.getByText(`@${username}`, { exact: true })).toBeVisible();
    } else if (target === "results") {
      expect(await response.json()).toEqual([]);
      const summary = await totals!;
      expect(summary.status()).toBe(200);
      expect(await summary.json()).toEqual({ totalAttempts: 0, averageScore: 0, bestScore: 0 });
      await expect(page.getByRole("heading", { name: "Історія ще порожня" })).toBeVisible();
      await expect(page.locator(".result-summary strong")).toHaveText(["0", "0%", "0%"]);
    } else {
      await expect(
        page.getByRole("heading", { name: `Тест #${attempt!.quizId}`, exact: true })
      ).toBeVisible();
      await expect(page.locator(".question-card")).toHaveCount(attempt!.questions.length);
    }
  });
}
