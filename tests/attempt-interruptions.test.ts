// What an attempt does when the connection breaks around its submission.
//
// Separate from app-flows.test.ts because two of these wait on real timers, and
// the runner's timeout applies to a file as a whole.
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";

import App from "../src/App.js";
import { resetServerClock } from "../src/clock.js";
import { seedSession, stubApi, type StubbedApi, type StubResponse } from "./support/api-stub.js";
import {
  act,
  click,
  closeBrowser,
  goTo,
  openBrowser,
  render,
  type Rendered,
  settle,
  settleUntil
} from "./support/dom.js";

const realFetch = globalThis.fetch;

beforeEach(() => openBrowser({ url: "http://localhost:4173/" }));
afterEach(() => {
  closeBrowser();
  resetServerClock();
  globalThis.fetch = realFetch;
  localStorage.clear();
});

async function open(
  hash: string,
  routes: Parameters<typeof stubApi>[0]
): Promise<{ view: Rendered<Record<string, never>>; stub: StubbedApi }> {
  const stub = stubApi({
    "GET /api/v1/quizzes": { body: [] },
    "GET /api/v1/quizzes/summary": { body: { totalQuizzes: 12, totalSubjects: 4 } },
    ...routes
  });
  const view = render(App);
  await settle();
  goTo(hash);
  await settle();
  return { view, stub };
}

const ATTEMPT_BODY = (attemptId: number) => () => ({
  body: {
    attemptId,
    quizId: 7,
    completed: false,
    expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
    questions: [{ id: 11, text: "Що таке JVM?", answers: [{ id: 101, text: "Віртуальна машина" }] }]
  }
});

// The API stores a completion before it answers, so an answer lost on the way
// back leaves a finished attempt the page still believes is open.
test("a refused resubmission shows the result the first one saved", async () => {
  seedSession("olena");
  sessionStorage.setItem("quizproject.answers.4", "[101]");
  let loads = 0;
  const { view, stub } = await open("#/attempt/4", {
    "GET /api/v1/attempts/4": () => {
      loads += 1;
      const { body } = ATTEMPT_BODY(4)();
      return { body: loads === 1 ? body : { ...body, completed: true, score: 50 } };
    },
    "POST /api/v1/attempts/4/complete": { status: 409, body: { message: "Already completed" } }
  });
  window.confirm = () => true;
  click(view.find(".attempt-submit button"));
  await settleUntil(() => view.query(".completion__score") !== null);

  assert.equal(view.find(".completion__score strong").textContent, "50");
  assert.doesNotMatch(view.text(), /Already completed/);
  assert.equal(sessionStorage.getItem("quizproject.answers.4"), null);
  assert.equal(stub.countOf("POST /api/v1/attempts/4/complete"), 1);
});

test("a refusal that cannot be checked is reported and keeps the answers", async () => {
  seedSession("olena");
  sessionStorage.setItem("quizproject.answers.4", "[101]");
  let loads = 0;
  const { view } = await open("#/attempt/4", {
    "GET /api/v1/attempts/4": () => {
      loads += 1;
      return loads === 1 ? ATTEMPT_BODY(4)() : { status: 503, body: { message: "Недоступно" } };
    },
    "POST /api/v1/attempts/4/complete": { status: 409, body: { message: "Відмовлено" } }
  });
  window.confirm = () => true;
  click(view.find(".attempt-submit button"));
  await settleUntil(() => loads === 2);
  await settle();

  assert.match(view.text(), /Відмовлено/);
  assert.equal(view.query(".completion__score"), null);
  assert.equal(sessionStorage.getItem("quizproject.answers.4"), "[101]");
});

test("a refusal still being checked when the reader signs out changes nothing afterwards", async () => {
  seedSession("olena");
  sessionStorage.setItem("quizproject.answers.4", "[101]");
  let loads = 0;
  let finish!: (response: StubResponse) => void;
  const pending = new Promise<StubResponse>(resolve => {
    finish = resolve;
  });
  const { view } = await open("#/attempt/4", {
    "GET /api/v1/attempts/4": () => {
      loads += 1;
      return loads === 1 ? ATTEMPT_BODY(4)() : pending;
    },
    "POST /api/v1/attempts/4/complete": { status: 409, body: { message: "Відмовлено" } },
    "POST /api/v1/auth/logout": { status: 204, body: null }
  });
  window.confirm = () => true;
  click(view.find(".attempt-submit button"));
  await settleUntil(() => loads === 2);
  const signOut = view.findAll("button").find(button => /Вийти/.test(button.textContent ?? ""));
  click(signOut);
  finish({ body: { ...ATTEMPT_BODY(4)().body, completed: true, score: 50 } });
  await settle();

  assert.doesNotMatch(view.text(), /Відмовлено|Результат збережено/);
  assert.equal(sessionStorage.getItem("quizproject.answers.4"), "[101]");
});

// Real timers: 2.5 seconds is already inside the automatic submission's lead,
// so the first try leaves at once and the retries follow a second apart.
const closingAttempt = () => ({
  ...ATTEMPT_BODY(4)().body,
  expiresAt: new Date(Date.now() + 2_500).toISOString()
});

// In short steps, because act holds re-renders back until it returns, and each
// retry is scheduled by the render that follows a failure.
async function wait(milliseconds: number): Promise<void> {
  const until = Date.now() + milliseconds;
  while (Date.now() < until) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
  }
}

test("an automatic submission that fails is sent again, paced, before the deadline", async () => {
  seedSession("olena");
  sessionStorage.setItem("quizproject.answers.4", "[101]");
  let submissions = 0;
  const { view, stub } = await open("#/attempt/4", {
    "GET /api/v1/attempts/4": { body: closingAttempt() },
    "POST /api/v1/attempts/4/complete": () => {
      submissions += 1;
      if (submissions === 1) throw new TypeError("Failed to fetch");
      return { body: { attemptId: 4, quizId: 7, score: 100 } };
    }
  });
  await settleUntil(() => submissions > 0);
  await settle();
  assert.equal(submissions, 1, "a failure was answered with an immediate retry");
  assert.equal(sessionStorage.getItem("quizproject.answers.4"), "[101]");

  await wait(1_300);
  assert.equal(submissions, 2);
  assert.deepEqual(stub.lastOf("POST /api/v1/attempts/4/complete")?.body, { answerIds: [101] });
  assert.match(view.text(), /Ваш результат/);
});

test("when every retry fails, the deadline asks whether one was saved after all", async () => {
  seedSession("olena");
  sessionStorage.setItem("quizproject.answers.4", "[101]");
  const body = closingAttempt();
  let submissions = 0;
  const { view, stub } = await open("#/attempt/4", {
    "GET /api/v1/attempts/4": () => ({
      body: submissions === 0 ? body : { ...body, completed: true, score: 100 }
    }),
    "POST /api/v1/attempts/4/complete": () => {
      submissions += 1;
      throw new TypeError("Failed to fetch");
    }
  });
  await wait(3_600);

  assert.ok(submissions >= 2 && submissions <= 3, `${submissions} submissions were sent`);
  assert.equal(stub.countOf("GET /api/v1/attempts/4"), 2);
  assert.match(view.text(), /Ваш результат/);
  assert.equal(sessionStorage.getItem("quizproject.answers.4"), null);
});
