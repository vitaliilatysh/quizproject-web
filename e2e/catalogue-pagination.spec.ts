import { randomUUID } from "node:crypto";
import { expect, test as base, type Page } from "./coverage-fixtures.js";
import { register, uniqueUsername } from "./helpers.js";
import { expectPager, readPage } from "./pagination-helpers.js";
import type { Level, Quiz, TokenResponse } from "../src/types.js";

interface CatalogueFixture {
  search: string;
  quizzes: Array<{ id: number; name: string; hard: boolean }>;
}

// The whole group is private to this worker. Other tests can change the public
// catalogue without changing the 21 rows selected by its unique subject name.
const test = base.extend<{}, { catalogue: CatalogueFixture }>({
  catalogue: [
    async ({ playwright }, use) => {
      const username = process.env["E2E_ADMIN_USERNAME"];
      const password = process.env["E2E_ADMIN_PASSWORD"];
      if (!username || !password) throw new Error("E2E administrator credentials are required");
      const api = await playwright.request.newContext({
        baseURL: process.env["E2E_API_URL"] || process.env["E2E_WEB_URL"] || "http://127.0.0.1:4173"
      });
      let headers: Record<string, string> = {};
      let expires = 0;
      async function authorize(): Promise<Record<string, string>> {
        if (Date.now() + 3000 >= expires) {
          const response = await api.post("/api/v1/auth/login", { data: { username, password } });
          expect(response.status()).toBe(200);
          const token = (await response.json()) as TokenResponse;
          headers = { Authorization: `Bearer ${token.accessToken}` };
          expires = Date.now() + token.expiresIn * 1000;
        }
        return headers;
      }
      const search = `Pager ${randomUUID().slice(0, 8)}`;
      const quizzes: CatalogueFixture["quizzes"] = [];
      let subjectId: number | undefined;
      try {
        const subject = await api.post("/api/v1/admin/subjects", {
          headers: await authorize(),
          data: { name: search }
        });
        expect(subject.status()).toBe(201);
        subjectId = ((await subject.json()) as { id: number }).id;
        const response = await api.get("/api/v1/admin/levels", { headers: await authorize() });
        expect(response.status()).toBe(200);
        const levels = (await response.json()) as Level[];
        const easy = levels.find(level => level.name.toLowerCase() === "low");
        const hard = levels.find(level => level.name.toLowerCase() === "advanced");
        expect(easy).toBeDefined();
        expect(hard).toBeDefined();
        for (let index = 0; index < 21; index += 1) {
          const name = `${search} ${String(index).padStart(2, "0")}`;
          const difficult = index >= 11;
          const created = await api.post("/api/v1/admin/quizzes", {
            headers: await authorize(),
            data: { name, subjectId, levelId: difficult ? hard!.id : easy!.id, timeToPassMinutes: 5 }
          });
          expect(created.status()).toBe(201);
          const { id } = (await created.json()) as { id: number };
          quizzes.push({ id, name, hard: difficult });
          const question = await api.post(`/api/v1/admin/quizzes/${id}/questions`, {
            headers: await authorize(),
            data: {
              text: "Paging fixture",
              answers: [
                { text: "Yes", correct: true },
                { text: "No", correct: false },
                { text: "Later", correct: false },
                { text: "Never", correct: false }
              ]
            }
          });
          expect(question.status()).toBe(201);
        }
        await use({ search, quizzes });
      } finally {
        try {
          for (const quiz of quizzes)
            expect(
              (await api.delete(`/api/v1/admin/quizzes/${quiz.id}`, { headers: await authorize() })).status()
            ).toBe(204);
          if (subjectId !== undefined && quizzes.length === 0)
            expect(
              (
                await api.delete(`/api/v1/admin/subjects/${subjectId}`, { headers: await authorize() })
              ).status()
            ).toBe(204);
        } finally {
          await api.dispose();
        }
      }
    },
    { scope: "worker" }
  ]
});

async function loadCatalogue(
  page: Page,
  number: number,
  search: string,
  quizzes: CatalogueFixture["quizzes"],
  navigate: () => Promise<unknown>,
  hard = false
) {
  const pending = page.waitForResponse(candidate => {
    const url = new URL(candidate.url());
    return (
      url.pathname === "/api/v1/quizzes" &&
      url.searchParams.get("page") === String(number) &&
      url.searchParams.get("search") === search &&
      (hard
        ? url.searchParams.getAll("complexity").includes("advanced")
        : !url.searchParams.has("complexity"))
    );
  });
  await navigate();
  const response = await pending;
  if (hard)
    expect(new URL(response.url()).searchParams.getAll("complexity")).toEqual(["high", "advanced", "hard"]);
  const loaded = await readPage<Quiz>(response, number, quizzes.length);
  const expected = quizzes.slice(number * 20, number * 20 + 20);
  expect(loaded.rows.map(quiz => quiz.id)).toEqual(expected.map(quiz => quiz.id));
  expect(loaded.rows.map(quiz => quiz.name)).toEqual(expected.map(quiz => quiz.name));
  await expect(page.locator(".quiz-card").getByRole("heading")).toHaveText(expected.map(quiz => quiz.name));
  await expect(page.locator(".catalog-count")).toHaveText(new RegExp(`^${quizzes.length}\\s`));
  await expectPager(page.locator("section.catalog-section"), "Тести", loaded);
  return loaded;
}

for (const role of ["guest", "student"] as const) {
  test(`${role} navigates the real first and last catalogue pages`, async ({ page, catalogue }, testInfo) => {
    if (role === "student") await register(page, uniqueUsername(testInfo, "cat"), "CatalogueReader123!");
    else await page.goto("/#/quizzes");
    await loadCatalogue(page, 0, catalogue.search, catalogue.quizzes, () =>
      page.getByPlaceholder("Пошук за назвою або предметом").fill(catalogue.search)
    );
    const next = page.getByRole("button", { name: "Далі", exact: true });
    const previous = page.getByRole("button", { name: "Назад", exact: true });
    const last = await loadCatalogue(page, 1, catalogue.search, catalogue.quizzes, () => next.click());
    expect(last.rows).toHaveLength(1);
    await loadCatalogue(page, 0, catalogue.search, catalogue.quizzes, () => previous.click());
  });
}

for (const criterion of ["search", "difficulty"] as const) {
  test(`changing catalogue ${criterion} on page two resets the page and totals`, async ({
    page,
    catalogue
  }, testInfo) => {
    await register(page, uniqueUsername(testInfo, "filter"), "CatalogueFilter123!");
    await loadCatalogue(page, 0, catalogue.search, catalogue.quizzes, () =>
      page.getByPlaceholder("Пошук за назвою або предметом").fill(catalogue.search)
    );
    await loadCatalogue(page, 1, catalogue.search, catalogue.quizzes, () =>
      page.getByRole("button", { name: "Далі", exact: true }).click()
    );
    if (criterion === "search") {
      const first = catalogue.quizzes[0]!;
      await loadCatalogue(page, 0, first.name, [first], () =>
        page.getByPlaceholder("Пошук за назвою або предметом").fill(first.name)
      );
    } else {
      await loadCatalogue(
        page,
        0,
        catalogue.search,
        catalogue.quizzes.filter(quiz => quiz.hard),
        () => page.getByRole("button", { name: "Просунуті", exact: true }).click(),
        true
      );
    }
  });
}
