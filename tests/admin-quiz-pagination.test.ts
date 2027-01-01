import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import App from "../src/App.js";
import { seedSession, stubApi } from "./support/api-stub.js";
import {
  click,
  closeBrowser,
  goTo,
  openBrowser,
  render,
  settle,
  settleUntil,
  submit,
  type
} from "./support/dom.js";

const realFetch = globalThis.fetch;
beforeEach(() => openBrowser());
afterEach(() => {
  closeBrowser();
  globalThis.fetch = realFetch;
});

async function open(count = 21, failures = { remaining: 0 }) {
  const quizzes = Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    name: `Quiz ${index + 1}`,
    subject: "IT",
    subjectId: 1,
    levelId: 1,
    complexity: "low",
    timeToPassMinutes: 5,
    totalQuestions: 1
  }));
  const api = stubApi({
    "GET /api/v1/quizzes": { body: [] },
    "GET /api/v1/quizzes/summary": { body: { totalQuizzes: 0, totalSubjects: 0 } },
    "GET /api/v1/admin/subjects": { body: [{ id: 1, name: "IT" }] },
    "GET /api/v1/admin/levels": { body: [{ id: 1, name: "low" }] },
    "GET /api/v1/admin/users": { body: [] },
    "GET /api/v1/admin/results": { body: [] },
    "GET /api/v1/admin/quizzes": call => {
      assert.equal(call.query.get("size"), "20");
      const page = Number(call.query.get("page"));
      if (page === 1 && failures.remaining > 0) {
        failures.remaining -= 1;
        return { status: 503, body: { message: "Quiz page unavailable" } };
      }
      return {
        body: quizzes.slice(page * 20, (page + 1) * 20),
        headers: {
          "X-Page-Number": String(page),
          "X-Page-Size": "20",
          "X-Total-Count": String(quizzes.length),
          "X-Total-Pages": String(Math.ceil(quizzes.length / 20))
        }
      };
    },
    ...Object.fromEntries([1, 21].map(id => [`GET /api/v1/admin/quizzes/${id}/questions`, { body: [] }])),
    "DELETE /api/v1/admin/quizzes/21": () => {
      quizzes.pop();
      return { body: {} };
    },
    "POST /api/v1/admin/quizzes": () => {
      const quiz = { ...quizzes[0]!, id: 21, name: "Created" };
      quizzes.push(quiz);
      return { status: 201, body: quiz };
    }
  });
  seedSession("root", { roles: ["ROLE_ADMIN"] });
  const view = render(App);
  goTo("#/admin");
  await settleUntil(() => view.findAll("section.admin-card").length === 5);
  const panel = () =>
    view
      .findAll<HTMLElement>("section.admin-card")
      .find(node => node.querySelector("h2")?.textContent === "Тести")!;
  const next = () => panel().querySelectorAll<HTMLButtonElement>(".pager button")[1]!;
  const previous = () => panel().querySelectorAll<HTMLButtonElement>(".pager button")[0]!;
  const rows = () => [...panel().querySelectorAll(".admin-table__row strong")].map(node => node.textContent);
  const pages = () =>
    api.calls
      .filter(call => call.path === "/api/v1/admin/quizzes" && call.method === "GET")
      .map(call => call.query.get("page"));
  return { view, api, panel, next, previous, rows, pages };
}

test("quiz pages preserve totals, isolate requests, and move the question editor to a visible quiz", async () => {
  const { view, api, panel, next, previous, rows, pages } = await open();
  assert.equal(rows().length, 20);
  assert.match(view.find(".admin-stats").textContent!, /Тести21/);
  assert.match(panel().textContent!, /Тести 1–20 з 21/);
  assert.equal(previous().disabled, true);
  const unrelated = () =>
    api.calls.filter(call => /\/admin\/(subjects|levels|users|results)$/.test(call.path)).length;
  const before = unrelated();
  type(view.find("textarea"), "An unfinished question");
  click(next());
  await settleUntil(() => rows()[0] === "Quiz 21");
  assert.deepEqual(rows(), ["Quiz 21"]);
  assert.equal(view.find<HTMLSelectElement>("select.admin-quiz-select").value, "21");
  assert.equal(view.find<HTMLTextAreaElement>("textarea").value, "");
  assert.equal(next().disabled, true);
  assert.equal(unrelated(), before);
  click(previous());
  await settleUntil(() => rows()[0] === "Quiz 1");
  assert.deepEqual(pages(), ["0", "1", "0"]);
  assert.equal(unrelated(), before);
});

test("archiving the only quiz on the last page returns to the preceding page", async () => {
  const { view, panel, next, rows, pages } = await open();
  click(next());
  await settleUntil(() => rows()[0] === "Quiz 21");
  window.confirm = () => true;
  click(
    [...panel().querySelectorAll<HTMLButtonElement>("button")].find(
      button => button.textContent === "Архівувати"
    )
  );
  await settleUntil(() => rows().length === 20);
  assert.deepEqual(pages(), ["0", "1", "1", "0"]);
  assert.equal(panel().querySelector(".pager"), null);
  assert.equal(view.find<HTMLSelectElement>("select.admin-quiz-select").value, "1");
});

test("creating a quiz after a full page opens the new last page", async () => {
  const { panel, rows, pages } = await open(20);
  type(panel().querySelector<HTMLInputElement>('input[maxlength="50"]')!, "Created");
  await submit(panel().querySelector("form")!);
  await settleUntil(() => rows()[0] === "Created");
  assert.deepEqual(rows(), ["Created"]);
  assert.deepEqual(pages(), ["0", "0", "1"]);
  await settle();
});

test("a failed quiz page waits for an explicit retry instead of requesting itself again", async () => {
  const { view, next, rows, pages } = await open(21, { remaining: 1 });
  click(next());
  await settle();
  assert.deepEqual(pages(), ["0", "1"]);
  assert.match(view.text(), /Quiz page unavailable/);
  click(view.findAll("button").find(button => button.textContent === "Повторити"));
  await settleUntil(() => rows()[0] === "Quiz 21");
  assert.deepEqual(pages(), ["0", "1", "1"]);
});
