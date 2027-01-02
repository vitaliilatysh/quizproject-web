import { expect, test as base } from "./coverage-fixtures.js";
import type { TokenResponse } from "../src/types.js";

const API = process.env["E2E_API_URL"] || process.env["E2E_WEB_URL"] || "http://127.0.0.1:4173";
const ADMIN_USERNAME = process.env["E2E_ADMIN_USERNAME"] ?? "";
const ADMIN_PASSWORD = process.env["E2E_ADMIN_PASSWORD"] ?? "";

type CreateTimedQuiz = (name: string, minutes: number, question: string) => Promise<{ id: number }>;

export const test = base.extend<{ timedQuiz: CreateTimedQuiz }>({
  timedQuiz: async ({ request }, use) => {
    let headers: Record<string, string> = {};
    let expires = 0;
    async function authorize(): Promise<Record<string, string>> {
      if (Date.now() + 3000 >= expires) {
        const response = await request.post(`${API}/api/v1/auth/login`, {
          data: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD }
        });
        expect(response.status()).toBe(200);
        const token = (await response.json()) as TokenResponse;
        headers = { Authorization: `Bearer ${token.accessToken}` };
        expires = Date.now() + token.expiresIn * 1000;
      }
      return headers;
    }
    test.skip(!ADMIN_USERNAME || !ADMIN_PASSWORD, "E2E administrator credentials are required");
    const unusedSubjects = new Set<number>();
    const quizzes: number[] = [];
    try {
      await use(async (name, minutes, question) => {
        const subjectResponse = await request.post(`${API}/api/v1/admin/subjects`, {
          headers: await authorize(),
          data: { name }
        });
        expect(subjectResponse.status()).toBe(201);
        const subject = (await subjectResponse.json()) as { id: number };
        unusedSubjects.add(subject.id);
        const levelsResponse = await request.get(`${API}/api/v1/admin/levels`, {
          headers: await authorize()
        });
        expect(levelsResponse.status()).toBe(200);
        const levels = (await levelsResponse.json()) as Array<{ id: number }>;
        expect(levels.length).toBeGreaterThan(0);
        const quizResponse = await request.post(`${API}/api/v1/admin/quizzes`, {
          headers: await authorize(),
          data: { name, subjectId: subject.id, levelId: levels[0]!.id, timeToPassMinutes: minutes }
        });
        expect(quizResponse.status()).toBe(201);
        const quiz = (await quizResponse.json()) as { id: number };
        quizzes.push(quiz.id);
        unusedSubjects.delete(subject.id);
        const questionResponse = await request.post(`${API}/api/v1/admin/quizzes/${quiz.id}/questions`, {
          headers: await authorize(),
          data: {
            text: question,
            answers: [
              { text: "Так", correct: true },
              { text: "Ні", correct: false },
              { text: "Лише вручну", correct: false },
              { text: "Ніколи", correct: false }
            ]
          }
        });
        expect(questionResponse.status()).toBe(201);
        return quiz;
      });
    } finally {
      if (unusedSubjects.size || quizzes.length) {
        // The short access token expires during a one-minute deadline test.
        // Authenticate again to archive the owned quizzes. Their subjects and
        // attempt history stay in the disposable test database.
        for (const id of quizzes) {
          // A role-interaction test may already have archived its owned quiz through the UI.
          // Cleanup accepts that absence; every other failure remains an error.
          expect([204, 404]).toContain(
            (
              await request.delete(`${API}/api/v1/admin/quizzes/${id}`, { headers: await authorize() })
            ).status()
          );
        }
        for (const id of unusedSubjects) {
          expect(
            (await request.delete(`${API}/api/v1/admin/subjects/${id}`, { headers: await authorize() })).ok()
          ).toBe(true);
        }
      }
    }
  }
});
