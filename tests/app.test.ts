import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";

import App from "../src/App.js";
import { resetServerClock } from "../src/clock.js";
import { loginResponse, seedSession, stubApi, type StubCall, type StubResponse } from "./support/api-stub.js";
import {
  act,
  click,
  closeBrowser,
  goTo,
  openBrowser,
  render,
  type Rendered,
  settle,
  settleUntil,
  submit,
  type
} from "./support/dom.js";

const realFetch = globalThis.fetch;

beforeEach(() => openBrowser({ url: "http://localhost:4173/" }));
afterEach(() => {
  closeBrowser();
  resetServerClock();
  globalThis.fetch = realFetch;
});

const ANSWERS = (attemptId: number): string => `quizproject.answers.${attemptId}`;

async function signIn(
  view: Rendered<Record<string, never>>,
  username: string,
  password = "Password1!"
): Promise<void> {
  type(view.find("input[name=username]"), username);
  type(view.find("input[name=password]"), password);
  await act(async () => {
    view.find("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
}

// Built when the request arrives, not when the stub is declared. The API stamps
// an attempt's deadline as it hands the attempt over, and a body frozen at
// declaration time would instead start the clock before the app has even
// rendered — spending the window on setup and leaving the deadline test to race
// its own preamble on a slow machine.
const attemptBody =
  (attemptId: number, { minutes = 30 }: { minutes?: number } = {}) =>
  () => ({
    body: {
      attemptId,
      quizId: 7,
      completed: false,
      expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
      questions: [
        {
          id: 11,
          text: "Що таке JVM?",
          answers: [
            { id: 101, text: "Віртуальна машина" },
            { id: 102, text: "Компілятор" }
          ]
        }
      ]
    }
  });

const CATALOGUE = {
  "GET /api/v1/quizzes": { body: [] },
  "GET /api/v1/quizzes/summary": { body: { totalQuizzes: 0, totalSubjects: 0 } }
};

function delayedResponse() {
  let resolve!: (response: StubResponse) => void;
  const promise = new Promise<StubResponse>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

for (const scenario of [
  { label: "saving the current URL", url: "http://localhost:8081", external: false, clears: false },
  {
    label: "saving an equivalent normalized URL",
    url: " http://LOCALHOST:8081///?ignored=yes#fragment ",
    external: false,
    clears: false
  },
  {
    label: "an equivalent URL saved by another tab",
    url: "http://LOCALHOST:8081///?ignored=yes#fragment",
    external: true,
    clears: false
  },
  { label: "saving a different API", url: "https://other.example.com", external: false, clears: true },
  {
    label: "a different API saved by another tab",
    url: "https://other.example.com",
    external: true,
    clears: true
  }
]) {
  test(`attempt drafts: ${scenario.label}`, async () => {
    const api = stubApi({ ...CATALOGUE, "GET /api/v1/attempts/4": attemptBody(4) });
    seedSession("olena");
    goTo("#/attempt/4");
    const view = render(App);
    await settle();
    click(view.at<HTMLInputElement>("input[type=checkbox]", 0));
    await settle();
    assert.equal(sessionStorage.getItem(ANSWERS(4)), JSON.stringify([101]));
    goTo("#/settings");
    await settle();

    if (scenario.external) {
      localStorage.setItem("quizproject.apiUrl", scenario.url);
      await act(async () => {
        window.dispatchEvent(Object.assign(new window.Event("storage"), { key: "quizproject.apiUrl" }));
      });
      await settle();
    } else {
      type(view.find("input[name=apiUrl]"), scenario.url);
      await submit(view.find("form"));
    }

    assert.equal(sessionStorage.getItem(ANSWERS(4)), scenario.clears ? null : JSON.stringify([101]));
    if (scenario.clears) {
      assert.equal(
        sessionStorage.getItem("quizproject.session"),
        null,
        "the old API session survived the change"
      );
    } else {
      assert.ok(sessionStorage.getItem("quizproject.session"), "an equivalent API URL ended the session");
    }
    if (!scenario.clears) {
      goTo("#/attempt/4");
      await settle();
      assert.equal(view.at<HTMLInputElement>("input[type=checkbox]", 0).checked, true);
      assert.equal(api.countOf("GET /api/v1/attempts/4"), 1, "the unchanged API discarded the attempt cache");
    }
  });
}

for (const page of ["profile", "results", "admin"] as const) {
  test(`${page}: relogin with the same username rejects an old 401 and loads fresh data`, async () => {
    const outgoing = delayedResponse();
    const incoming = delayedResponse();
    let loads = 0;
    const path = {
      profile: "GET /api/v1/users/me",
      results: "GET /api/v1/results/me",
      admin: "GET /api/v1/admin/subjects"
    }[page];
    const api = stubApi({
      ...CATALOGUE,
      "POST /api/v1/auth/login": loginResponse("olena", { roles: ["ROLE_ADMIN"] }),
      "POST /api/v1/auth/logout": { body: {} },
      "GET /api/v1/results/me/summary": { body: { totalAttempts: 0, averageScore: 0, bestScore: 0 } },
      "GET /api/v1/admin/levels": { body: [] },
      "GET /api/v1/admin/quizzes": { body: [] },
      "GET /api/v1/admin/users": { body: [] },
      "GET /api/v1/admin/results": { body: [] },
      [path]: () => (++loads === 1 ? outgoing.promise : incoming.promise)
    });
    seedSession("olena", { roles: ["ROLE_ADMIN"] });
    goTo(`#/${page}`);
    const view = render(App);
    await settle();
    assert.equal(api.countOf(path), 1);
    click(view.findAll("button").find(button => button.textContent === "Вийти"));
    await settle();
    goTo("#/login");
    await signIn(view, "olena");
    goTo(`#/${page}`);
    await settle();
    assert.equal(api.countOf(path), 2, "the new session did not start its own load");
    await act(async () => {
      outgoing.resolve({ status: 401, body: { message: "OLD SESSION" } });
      await settle();
    });
    assert.equal(window.location.hash, `#/${page}`);
    assert.notEqual(sessionStorage.getItem("quizproject.session"), null);
    assert.equal(api.countOf(path), 2);
    await act(async () => {
      incoming.resolve({
        body:
          page === "profile"
            ? {
                username: "olena",
                firstName: "Олена",
                lastName: "Нова",
                role: "admin",
                status: "active",
                registeredAt: "2026-01-01T00:00:00Z",
                lastLoginAt: null
              }
            : []
      });
      await settle();
    });
    assert.doesNotMatch(view.text(), /OLD SESSION|Сесія завершилась/);
  });
}

for (const status of [200, 503]) {
  for (const returnToFirst of [false, true]) {
    test(`load: an old ${status} response cannot release the next reader's request (${returnToFirst ? "A -> B -> A" : "A -> B"})`, async () => {
      const outgoing = delayedResponse();
      const incoming = delayedResponse();
      let loads = 0;
      const path = "GET /api/v1/attempts/4";
      const api = stubApi({
        ...CATALOGUE,
        "POST /api/v1/auth/login": call => loginResponse((call.body as { username: string }).username),
        [path]: () => (++loads === 1 ? outgoing.promise : incoming.promise)
      });
      seedSession("olena");
      goTo("#/attempt/4");
      const view = render(App);
      await settle();
      assert.equal(api.countOf(path), 1);

      goTo("#/login");
      await signIn(view, "borys");
      if (returnToFirst) {
        goTo("#/login");
        await signIn(view, "olena");
      }
      goTo("#/attempt/4");
      await settle();
      assert.equal(api.countOf(path), 2);

      await act(async () => {
        outgoing.resolve({
          status,
          body: status === 200 ? attemptBody(4)().body : { message: "Outgoing load failed" }
        });
        await settle();
      });
      assert.equal(api.countOf(path), 2, "the old finally block released the incoming load's guard");
      assert.match(view.text(), /Готуємо запитання/, "the old response replaced the incoming loader");

      await act(async () => {
        incoming.resolve(attemptBody(4)());
        await settle();
      });
      assert.match(view.text(), /Що таке JVM/);
      assert.doesNotMatch(view.text(), /Outgoing load failed/);
    });
  }
}

// Resolve the outgoing request only after the next reader has their own request
// in flight. Returning to the first account also matters: matching the login
// alone would accept a response from before the intervening handover.
for (const operation of ["start", "complete"] as const) {
  for (const status of [200, 401, 503]) {
    for (const returnToFirst of [false, true]) {
      test(`${operation}: an old ${status} response stays invalid after ${returnToFirst ? "A -> B -> A" : "A -> B"}`, async () => {
        const outgoing = delayedResponse();
        const incoming = delayedResponse();
        const path =
          operation === "start" ? "POST /api/v1/quizzes/7/attempts" : "POST /api/v1/attempts/4/complete";
        let mutations = 0;
        const api = stubApi({
          ...CATALOGUE,
          "GET /api/v1/quizzes": {
            body: [
              {
                id: 7,
                name: "Java",
                subject: "Програмування",
                complexity: "medium",
                totalQuestions: 1,
                timeToPassMinutes: 30
              }
            ]
          },
          "GET /api/v1/attempts/4": attemptBody(4),
          "POST /api/v1/auth/login": call => loginResponse((call.body as { username: string }).username),
          [path]: () => (++mutations === 1 ? outgoing.promise : incoming.promise)
        });

        const route = operation === "start" ? "#/quizzes" : "#/attempt/4";
        seedSession("olena");
        goTo(route);
        const view = render(App);
        await settle();
        window.confirm = () => true;
        const selector = operation === "start" ? ".quiz-card button" : ".attempt-submit button";
        click(view.find(selector));
        await settle();
        assert.equal(api.countOf(path), 1);

        goTo("#/login");
        await signIn(view, "borys");
        if (returnToFirst) {
          goTo("#/login");
          await signIn(view, "olena");
        }
        goTo(route);
        await settle();
        if (operation === "complete") {
          click(view.at<HTMLInputElement>("input[type=checkbox]", 1));
          await settle();
        }
        click(view.find(selector));
        await settle();
        assert.equal(api.countOf(path), 2, "the incoming reader could not start their own request");

        await act(async () => {
          outgoing.resolve({
            status,
            body:
              status !== 200
                ? { message: "Outgoing attempt request failed" }
                : operation === "start"
                  ? attemptBody(4)().body
                  : { attemptId: 4, score: 100 }
          });
          await settle();
        });

        const stored = JSON.parse(String(sessionStorage.getItem("quizproject.session")));
        assert.equal(stored.username, returnToFirst ? "olena" : "borys");
        assert.equal(window.location.hash, route, "the outgoing request changed the current route");
        assert.doesNotMatch(view.text(), /Outgoing attempt request failed|Сесія завершилась|Ваш результат/);
        assert.equal(
          view.find<HTMLButtonElement>(selector).disabled,
          true,
          "the outgoing request cleared the incoming request's busy state"
        );
        if (operation === "complete") {
          assert.equal(sessionStorage.getItem(ANSWERS(4)), JSON.stringify([102]));
          assert.equal(view.at<HTMLInputElement>("input[type=checkbox]", 1).checked, true);
          // Submitting the form again must still hit the incoming request's
          // duplicate guard, even after the outgoing finally block has run.
          act(() => {
            view.find("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
          });
          await settle();
          assert.equal(api.countOf(path), 2, "the outgoing request released the incoming guard");
        }

        await act(async () => {
          incoming.resolve({
            body: operation === "start" ? attemptBody(5)().body : { attemptId: 4, score: 80 }
          });
          await settle();
        });
        if (operation === "start") {
          assert.equal(window.location.hash, "#/attempt/5");
          assert.match(view.text(), /Тест #7/);
        } else {
          assert.match(view.text(), /Ваш результат/);
          assert.equal(view.find(".completion__score strong").textContent, "80");
          assert.equal(sessionStorage.getItem(ANSWERS(4)), null);
        }
      });
    }
  }
}

// The bug this pins had a fix, and then the fix had a bug, so both directions
// are here. Handing the tab to a different person must drop what the last one
// left; a session simply expiring must not, because the reader is coming back.
test("signing in as somebody else drops the previous reader's answers", async () => {
  stubApi({
    ...CATALOGUE,
    "POST /api/v1/auth/login": loginResponse("borys")
  });

  seedSession("olena");
  sessionStorage.setItem(ANSWERS(4), JSON.stringify([101, 102]));

  const view = render(App);
  await settle();

  // Olena's own session is still the one in the tab, so her draft stands.
  assert.notEqual(
    sessionStorage.getItem(ANSWERS(4)),
    null,
    "the draft was cleared before anyone else signed in"
  );

  goTo("#/login");
  await signIn(view, "borys");

  assert.equal(sessionStorage.getItem(ANSWERS(4)), null, "Borys can still see the answers Olena selected");
});

// Three pages of fifteen, each row naming the page it came from, so a test can
// tell which page is on screen without counting rows.
const PAGED_RESULTS = {
  "GET /api/v1/results/me": (call: StubCall): StubResponse => {
    const page = Number(call.query.get("page"));
    return {
      body: [
        {
          attemptId: 100 + page,
          quizId: 7,
          quizName: `Page ${page}`,
          score: 50,
          completedAt: "2026-01-01T00:00:00Z"
        }
      ],
      headers: {
        "X-Page-Number": String(page),
        "X-Page-Size": "20",
        "X-Total-Count": "45",
        "X-Total-Pages": "3"
      }
    };
  },
  "GET /api/v1/results/me/summary": { body: { totalAttempts: 45, averageScore: 61.4, bestScore: 97 } }
};

const nextPage = (view: Rendered<Record<string, never>>): void =>
  click(view.findAll<HTMLButtonElement>(".pager button").find(button => button.textContent === "Далі"));

test("turning a page asks for that page alone, and keeps the totals it has", async () => {
  const api = stubApi({ ...CATALOGUE, ...PAGED_RESULTS });
  seedSession("olena");
  const view = render(App);
  await settle();
  goTo("#/results");
  await settle();

  const first = api.lastOf("GET /api/v1/results/me");
  assert.deepEqual([first?.query.get("page"), first?.query.get("size")], ["0", "20"]);
  assert.match(view.text(), /Page 0/);

  nextPage(view);
  await settle();

  assert.equal(api.lastOf("GET /api/v1/results/me")?.query.get("page"), "1");
  assert.match(view.text(), /Page 1/);
  assert.equal(api.countOf("GET /api/v1/results/me/summary"), 1, "turning a page asked for the totals again");
  assert.equal(view.at(".result-summary strong", 0).textContent, "45", "the totals changed with the page");
});

// A finished attempt is the newest, and the list is newest first: it is on the
// first page, and it moved the totals. Staying on page two would show neither.
test("finishing an attempt sends the results back to the page that shows it", async () => {
  const api = stubApi({
    ...CATALOGUE,
    ...PAGED_RESULTS,
    "GET /api/v1/attempts/4": attemptBody(4),
    "POST /api/v1/attempts/4/complete": { body: { attemptId: 4, score: 100 } }
  });
  seedSession("olena");
  window.confirm = () => true;
  const view = render(App);
  await settle();
  goTo("#/results");
  await settle();
  nextPage(view);
  await settle();
  assert.equal(api.lastOf("GET /api/v1/results/me")?.query.get("page"), "1");

  goTo("#/attempt/4");
  await settle();
  click(view.at<HTMLInputElement>("input[type=checkbox]", 0));
  click(view.find(".attempt-submit button"));
  await settle();
  goTo("#/results");
  await settle();

  assert.equal(
    api.lastOf("GET /api/v1/results/me")?.query.get("page"),
    "0",
    "the reader was left on page two"
  );
  assert.equal(api.countOf("GET /api/v1/results/me/summary"), 2, "the totals the attempt changed were kept");
});

// Three pages become one between two requests: an administrator deleted a quiz,
// and its attempts with it. Page two comes back empty and says so. That must not
// strand the reader on "no history yet" with no pager, under 45 that are now 20.
test("a page that emptied under the reader falls back to one that exists", async () => {
  let shrunk = false;
  const api = stubApi({
    ...CATALOGUE,
    "GET /api/v1/results/me": (call: StubCall): StubResponse => {
      const page = Number(call.query.get("page"));
      const total = shrunk ? 20 : 45;
      const rows =
        page * 20 < total
          ? [
              {
                attemptId: 100 + page,
                quizId: 7,
                quizName: `Page ${page}`,
                score: 50,
                completedAt: "2026-01-01T00:00:00Z"
              }
            ]
          : [];
      return {
        body: rows,
        headers: {
          "X-Page-Number": String(page),
          "X-Page-Size": "20",
          "X-Total-Count": String(total),
          "X-Total-Pages": String(Math.ceil(total / 20))
        }
      };
    },
    "GET /api/v1/results/me/summary": () => ({
      body: { totalAttempts: shrunk ? 20 : 45, averageScore: 50, bestScore: 50 }
    })
  });
  seedSession("olena");
  const view = render(App);
  await settle();
  goTo("#/results");
  await settle();

  shrunk = true;
  nextPage(view);
  await settle(6);

  assert.doesNotMatch(view.text(), /Історія ще порожня/, "the reader was told their history is empty");
  assert.match(view.text(), /Page 0/, "the reader was not taken to a page that exists");
  assert.equal(
    view.at(".result-summary strong", 0).textContent,
    "20",
    "the totals from before the deletion stayed"
  );
  assert.equal(api.countOf("GET /api/v1/results/me/summary"), 2);
});

test("a session that expires keeps the reader's answers for their return", async () => {
  stubApi({
    ...CATALOGUE,
    "GET /api/v1/results/me": { status: 401, body: { message: "expired" } },
    "GET /api/v1/results/me/summary": { status: 401, body: { message: "expired" } }
  });

  seedSession("olena");
  sessionStorage.setItem(ANSWERS(4), JSON.stringify([101, 102]));

  const view = render(App);
  await settle();

  goTo("#/results");
  await settle();

  // The 401 signs her out and sends her to the form — with the draft intact,
  // because she is the one coming back to it.
  assert.equal(sessionStorage.getItem("quizproject.session"), null, "the expired session was kept");
  assert.equal(window.location.hash, "#/login");
  assert.equal(
    sessionStorage.getItem(ANSWERS(4)),
    JSON.stringify([101, 102]),
    "an interrupted reader lost the answers they had already chosen"
  );
  assert.match(view.text(), /З поверненням/);
});

test("a restored expired access token is refreshed before protected data loads", async () => {
  const api = stubApi({
    ...CATALOGUE,
    "POST /api/v1/auth/refresh": loginResponse("olena"),
    "GET /api/v1/attempts/4": attemptBody(4)
  });

  // readSession deliberately restores this session because its refresh token
  // still lives. The attempt loader must not race that refresh with a bearer
  // token the backend is guaranteed to reject.
  seedSession("olena", { expiresInMs: -1_000 });
  goTo("#/attempt/4");
  const view = render(App);
  await settle(5);

  const protectedSequence = api.calls
    .filter(call => ["POST /api/v1/auth/refresh", "GET /api/v1/attempts/4"].includes(call.key))
    .map(call => call.key);
  assert.deepEqual(protectedSequence.slice(0, 2), ["POST /api/v1/auth/refresh", "GET /api/v1/attempts/4"]);
  assert.match(view.text(), /Тест #7/);
});

test("account data also waits for a restored session to refresh", async () => {
  const api = stubApi({
    ...CATALOGUE,
    "POST /api/v1/auth/refresh": loginResponse("olena"),
    "GET /api/v1/results/me": { body: [] },
    "GET /api/v1/results/me/summary": { body: { totalAttempts: 0, averageScore: 0, bestScore: 0 } }
  });

  seedSession("olena", { expiresInMs: -1_000 });
  goTo("#/results");
  const view = render(App);
  await settle(5);

  assert.deepEqual(
    api.calls
      .filter(call => ["POST /api/v1/auth/refresh", "GET /api/v1/results/me"].includes(call.key))
      .map(call => call.key)
      .slice(0, 2),
    ["POST /api/v1/auth/refresh", "GET /api/v1/results/me"]
  );
  // The totals are an account read too, and go out on the same refreshed token.
  const keys = api.calls.map(call => call.key);
  assert.ok(
    keys.indexOf("GET /api/v1/results/me/summary") > keys.indexOf("POST /api/v1/auth/refresh"),
    "the summary was asked for on the expired token"
  );
  assert.match(view.text(), /Історія ще порожня/);
});

test("signing out is not a handover either", async () => {
  const api = stubApi({
    ...CATALOGUE,
    "POST /api/v1/auth/logout": { body: {} }
  });

  seedSession("olena");
  sessionStorage.setItem(ANSWERS(4), JSON.stringify([101]));

  const view = render(App);
  await settle();

  click(view.findAll("button").find(button => button.textContent === "Вийти"));
  await settle();

  assert.equal(sessionStorage.getItem("quizproject.session"), null);
  assert.match(api.lastOf("POST /api/v1/auth/logout")?.authorization ?? "", /^Bearer /);
  assert.equal(
    sessionStorage.getItem(ANSWERS(4)),
    JSON.stringify([101]),
    "signing out threw away a draft the same reader can still come back to"
  );
});

test("a handover drops the attempt the API would refuse to reload", async () => {
  const api = stubApi({
    ...CATALOGUE,
    "GET /api/v1/attempts/4": attemptBody(4),
    "POST /api/v1/auth/login": loginResponse("borys")
  });

  seedSession("olena");
  const view = render(App);
  await settle();

  goTo("#/attempt/4");
  await settle();
  assert.equal(api.countOf("GET /api/v1/attempts/4"), 1);
  assert.match(view.text(), /Що таке JVM/);

  goTo("#/login");
  await signIn(view, "borys");

  // Cached under Olena, the attempt would have been rendered to Borys without a
  // request — the route effect skips loading whatever is already in hand.
  goTo("#/attempt/4");
  await settle();
  assert.equal(
    api.countOf("GET /api/v1/attempts/4"),
    2,
    "the second reader was shown the first reader's attempt from cache"
  );
});

// The token this app holds is refreshed silently, and the reader is very likely
// to be mid-quiz when it happens — under the fifteen-second TTL the E2E suite
// runs with, every few seconds. Each refresh mints a new session object for the
// same person, so the account-handover effect is keyed on the login rather than
// on the session: keyed on the session, every refresh would read as a different
// reader taking over the tab, and would throw away the answers of the one still
// sitting in front of it.
//
// Driven through the app's own timer and request rather than by poking state,
// because what is under test is what setSession then triggers. It costs the
// two seconds the short-lived token leaves it, which is why it is the only test
// here that waits on a clock. Watched from the catalogue rather than the
// attempt page: a
// wrongly-cleared attempt is immediately refetched, and the refetch would mask
// exactly the clearing this is looking for.
test("a refreshed token is not a different reader", async () => {
  const refreshed = loginResponse("olena");
  const api = stubApi({
    ...CATALOGUE,
    "POST /api/v1/auth/refresh": refreshed
  });

  // Expiring inside the refresh margin, so the timer takes half of what is left.
  seedSession("olena", { expiresInMs: 4_000 });
  const before = JSON.parse(String(sessionStorage.getItem("quizproject.session"))).accessToken;
  sessionStorage.setItem(ANSWERS(4), JSON.stringify([101, 102]));

  const view = render(App);
  await settle();
  goTo("#/quizzes");
  await settle();

  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 5600));
  });
  await settle();

  assert.equal(
    api.countOf("POST /api/v1/auth/refresh"),
    1,
    "the refresh never ran, so this test proves nothing about it"
  );
  assert.deepEqual(api.lastOf("POST /api/v1/auth/refresh")?.body, { refreshToken: "refresh-olena" });
  assert.equal(api.lastOf("POST /api/v1/auth/refresh")?.authorization, null);

  // The request alone is not the transition under test. Were the app to stop
  // installing what came back, everything below would still hold — same login,
  // same draft, same name on screen — and this test would pass without the
  // session ever having been replaced. So: the stored token is the new one.
  const after = JSON.parse(String(sessionStorage.getItem("quizproject.session")));
  assert.notEqual(after.accessToken, before, "the refreshed token was never installed");
  assert.equal(after.accessToken, (refreshed.body as { accessToken: string }).accessToken);
  assert.equal(after.refreshToken, (refreshed.body as { refreshToken: string }).refreshToken);
  assert.equal(after.username, "olena", "the refresh did not leave a usable session behind");
  assert.equal(
    sessionStorage.getItem(ANSWERS(4)),
    JSON.stringify([101, 102]),
    "a silent token refresh threw away the reader's draft"
  );
  assert.match(view.text(), /olena/, "the refresh signed the reader out");
});

// Weaker than it looks, and worth saying so: a plain re-render cannot reproduce
// the bug this guards the ground of. That one was a race — the controlled Set
// was rebuilt inline, so a click landing during a concurrent re-render was
// reverted before React committed it — and a Set rebuilt with the same contents
// still renders the same ticks, so no assertion on the DOM can tell the two
// apart. What this does pin is that the tick is held in state and survives
// renders it did not cause; the race itself stays covered by the E2E suite.
test("a ticked answer survives renders it did not cause", async () => {
  stubApi({
    ...CATALOGUE,
    "GET /api/v1/attempts/4": attemptBody(4)
  });

  seedSession("olena");
  const view = render(App);
  await settle();
  goTo("#/attempt/4");
  await settle();

  click(view.at<HTMLInputElement>("input[type=checkbox]", 0));
  view.rerender({});
  view.rerender({});
  await settle();

  assert.equal(view.at<HTMLInputElement>("input[type=checkbox]", 0).checked, true);
});

// Leaving the attempt and coming back mounts the page afresh, with no selection
// in state: the ticks have to come back off what was written down.
test("a reader who navigates away and back finds the page as they left it", async () => {
  stubApi({
    ...CATALOGUE,
    "GET /api/v1/attempts/4": attemptBody(4)
  });

  seedSession("olena");
  const view = render(App);
  await settle();
  goTo("#/attempt/4");
  await settle();

  click(view.at<HTMLInputElement>("input[type=checkbox]", 1));
  await settle();

  goTo("#/quizzes");
  await settle();
  assert.equal(view.findAll("input[type=checkbox]").length, 0);

  goTo("#/attempt/4");
  await settle();
  assert.equal(view.at<HTMLInputElement>("input[type=checkbox]", 0).checked, false);
  assert.equal(
    view.at<HTMLInputElement>("input[type=checkbox]", 1).checked,
    true,
    "the answer chosen before leaving was lost"
  );
});

test("a ticked answer is written down, and unticking takes it back", async () => {
  stubApi({
    ...CATALOGUE,
    "GET /api/v1/attempts/4": attemptBody(4)
  });

  seedSession("olena");
  const view = render(App);
  await settle();
  goTo("#/attempt/4");
  await settle();

  click(view.at<HTMLInputElement>("input[type=checkbox]", 0));
  await settle();
  assert.deepEqual(JSON.parse(String(sessionStorage.getItem(ANSWERS(4)))), [101]);

  click(view.at<HTMLInputElement>("input[type=checkbox]", 1));
  await settle();
  assert.deepEqual(JSON.parse(String(sessionStorage.getItem(ANSWERS(4)))), [101, 102]);

  click(view.at<HTMLInputElement>("input[type=checkbox]", 0));
  await settle();
  assert.deepEqual(JSON.parse(String(sessionStorage.getItem(ANSWERS(4)))), [102]);
});

test("a reader who reopens a paused attempt finds their answers still ticked", async () => {
  stubApi({
    ...CATALOGUE,
    "GET /api/v1/attempts/4": attemptBody(4)
  });

  seedSession("olena");
  sessionStorage.setItem(ANSWERS(4), JSON.stringify([102]));

  const view = render(App);
  await settle();
  goTo("#/attempt/4");
  await settle();

  assert.equal(view.at<HTMLInputElement>("input[type=checkbox]", 0).checked, false);
  assert.equal(
    view.at<HTMLInputElement>("input[type=checkbox]", 1).checked,
    true,
    "a saved answer was not restored"
  );
});

test("submitting asks first, and does not submit when the answer is no", async () => {
  const api = stubApi({
    ...CATALOGUE,
    "GET /api/v1/attempts/4": attemptBody(4),
    "POST /api/v1/attempts/4/complete": { body: { attemptId: 4, score: 100 } }
  });

  seedSession("olena");
  const view = render(App);
  await settle();
  goTo("#/attempt/4");
  await settle();
  click(view.at<HTMLInputElement>("input[type=checkbox]", 0));

  const asked: string[] = [];
  window.confirm = (message?: string) => {
    asked.push(message ?? "");
    return false;
  };
  click(view.find(".attempt-submit button"));
  await settle();

  assert.equal(asked.length, 1);
  assert.match(String(asked[0]), /1 вибраних відповідей/, "the reader was not told what they were sending");
  assert.equal(
    api.countOf("POST /api/v1/attempts/4/complete"),
    0,
    "the attempt was submitted after the reader said no"
  );

  window.confirm = () => true;
  click(view.find(".attempt-submit button"));
  await settle();

  assert.equal(api.countOf("POST /api/v1/attempts/4/complete"), 1);
  assert.deepEqual(api.lastOf("POST /api/v1/attempts/4/complete")?.body, { answerIds: [101] });
  assert.match(view.text(), /Ваш результат/);
  assert.equal(sessionStorage.getItem(ANSWERS(4)), null, "a submitted draft was left behind");
});

// The deadline submits without asking: there is nobody there to answer, and a
// dialog would hold the answers until the attempt expired — the thing automatic
// submission exists to prevent.
test("the deadline submits by itself, and does not stop to ask", async () => {
  const api = stubApi({
    ...CATALOGUE,
    "GET /api/v1/attempts/4": attemptBody(4, { minutes: 0.08 }),
    "POST /api/v1/attempts/4/complete": { body: { attemptId: 4, score: 100 } }
  });

  seedSession("olena");
  // Counted rather than thrown from: this runs inside a timer, and an exception
  // there escapes the test that caused it and lands on whichever one is running
  // when it surfaces.
  let asked = 0;
  window.confirm = () => {
    asked += 1;
    return true;
  };

  const view = render(App);
  await settle();
  goTo("#/attempt/4");
  await settle();
  click(view.at<HTMLInputElement>("input[type=checkbox]", 0));
  assert.equal(api.countOf("POST /api/v1/attempts/4/complete"), 0, "it submitted before the deadline");

  // 4.8 seconds of quiz from the moment the API handed it over, less the
  // three-second head start: the timer is due 1.8s after the fetch, and only a
  // settle and a click stand between the two. Waiting past it rather than up to
  // it, so a slow machine is late rather than wrong.
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 2400));
  });
  await settle();

  assert.equal(asked, 0, "the deadline stopped to ask a question nobody was there to answer");
  assert.equal(
    api.countOf("POST /api/v1/attempts/4/complete"),
    1,
    "the deadline passed and the attempt stayed open"
  );
  assert.deepEqual(
    api.lastOf("POST /api/v1/attempts/4/complete")?.body,
    { answerIds: [101] },
    "the answer chosen before the deadline did not go with it"
  );
  assert.match(view.text(), /Ваш результат/);
});

test("a guarded route sends a stranger to sign in, and remembers where they were", async () => {
  stubApi(CATALOGUE);

  const view = render(App);
  await settle();

  goTo("#/results");
  await settle();

  assert.equal(window.location.hash, "#/login");
  assert.match(view.text(), /З поверненням/);
  assert.equal(sessionStorage.getItem("quizproject.returnTo"), "#/results");
});

test("signing in returns the reader to the page that turned them away", async () => {
  stubApi({
    ...CATALOGUE,
    "POST /api/v1/auth/login": loginResponse("olena"),
    "GET /api/v1/results/me": { body: [] },
    "GET /api/v1/results/me/summary": { body: { totalAttempts: 0, averageScore: 0, bestScore: 0 } }
  });

  const view = render(App);
  await settle();

  goTo("#/results");
  await settle();
  await signIn(view, "olena");

  assert.equal(window.location.hash, "#/results");
  assert.equal(
    sessionStorage.getItem("quizproject.returnTo"),
    null,
    "the remembered page was not consumed, so the next sign-in would go there too"
  );
});

test("the administration screen is offered to an administrator and refused to a reader", async () => {
  stubApi(CATALOGUE);

  seedSession("olena", { roles: ["ROLE_USER"] });
  const view = render(App);
  await settle();
  assert.equal(view.findAll("a").filter(a => a.textContent === "Адміністрування").length, 0);
  view.unmount();

  seedSession("root", { roles: ["ROLE_USER", "ROLE_ADMIN"] });
  const admin = render(App);
  await settle();
  assert.equal(admin.findAll("a").filter(a => a.textContent === "Адміністрування").length, 1);
});

test("a bad attempt number is refused without asking the API about it", async () => {
  const api = stubApi(CATALOGUE);

  seedSession("olena");
  const view = render(App);
  await settle();

  goTo("#/attempt/nonsense");
  await settle();

  assert.match(view.text(), /Некоректний номер спроби/);
  assert.equal(
    api.calls.filter(call => call.path.startsWith("/api/v1/attempts")).length,
    0,
    "the API was asked about an attempt that cannot exist"
  );
});

// A failure belongs to the reader who provoked it, and the handover has to take
// it with them. use-account-data cleared the two collections and left the two
// error strings standing — and the load effects will not ask again while one is
// set, so the next reader inherited both the message and the empty screen.
test("a handover drops the failure the previous reader was looking at", async () => {
  let results = 0;
  const api = stubApi({
    ...CATALOGUE,
    "POST /api/v1/auth/logout": { body: {} },
    "POST /api/v1/auth/login": (call: { body: unknown }) =>
      loginResponse(String((call.body as { username: string }).username)),
    "GET /api/v1/results/me": () => {
      results += 1;
      return results === 1
        ? { status: 503, body: { message: "Сервіс недоступний." } }
        : {
            body: [
              { attemptId: 5, quizId: 1, quizName: "Java", score: 80, completedAt: "2026-01-01T00:00:00Z" }
            ]
          };
    },
    "GET /api/v1/results/me/summary": { body: { totalAttempts: 0, averageScore: 0, bestScore: 0 } }
  });

  seedSession("olena");
  const view = render(App);
  await settle();
  goTo("#/results");
  // Response parsing and React commits need not finish in three queue turns.
  // Observe the failure before handing the tab over, then observe the new result.
  await settleUntil(() => view.text().includes("Сервіс недоступний"));
  assert.match(view.text(), /Сервіс недоступний/, "olena saw no failure to begin with");

  click(view.findAll("button").find(button => button.textContent === "Вийти"));
  await settleUntil(() => view.query("input[name=username]") !== null);
  await signIn(view, "borys");
  await settleUntil(() => view.query(".account-name")?.textContent === "borys");
  goTo("#/results");
  await settleUntil(() => view.findAll(".result-row").some(row => row.textContent?.includes("Java")));

  assert.doesNotMatch(
    view.text(),
    /Сервіс недоступний/,
    "borys was shown the failure of a request olena made"
  );
  assert.equal(
    api.countOf("GET /api/v1/results/me"),
    2,
    "borys's own results were never asked for, because olena's error was still standing"
  );
  assert.match(view.text(), /Java/);
});

// The handover ran as a passive effect declared after the features' load
// effects. When the sign-in and the move to a protected page landed in one
// render, the results effect started the incoming reader's request first, the
// handover then reset it, and the loading flag went true -> false inside one
// batch. No dependency changed, so nothing asked again, and the stale-generation
// response was discarded: an empty history until the tab was reloaded. Both
// updates are forced into one render here; under CPU load they met by chance.
test("a sign-in that lands on the results page in the same render still loads them", async () => {
  const api = stubApi({
    ...CATALOGUE,
    "POST /api/v1/auth/logout": { body: {} },
    "POST /api/v1/auth/login": (call: { body: unknown }) => {
      // The route changes before the session does, in the same task.
      window.location.hash = "#/results";
      window.dispatchEvent(new window.HashChangeEvent("hashchange"));
      return loginResponse(String((call.body as { username: string }).username));
    },
    "GET /api/v1/results/me": {
      body: [{ attemptId: 5, quizId: 1, quizName: "Java", score: 80, completedAt: "2026-01-01T00:00:00Z" }]
    },
    "GET /api/v1/results/me/summary": { body: { totalAttempts: 1, averageScore: 80, bestScore: 80 } }
  });

  seedSession("olena");
  const view = render(App);
  await settle();
  click(view.findAll("button").find(button => button.textContent === "Вийти"));
  await settle();
  goTo("#/login");
  await settleUntil(() => view.query("input[name=username]") !== null);
  await signIn(view, "borys");
  await settleUntil(() => view.findAll(".result-row").some(row => row.textContent?.includes("Java")));

  assert.equal(view.query(".account-name")?.textContent, "borys");
  assert.equal(api.countOf("GET /api/v1/results/me"), 1, "borys's results were asked for more than once");
  assert.notEqual(
    api.lastOf("GET /api/v1/results/me")?.authorization ?? null,
    api.lastOf("POST /api/v1/auth/logout")?.authorization ?? null,
    "borys's results were asked for with olena's credentials"
  );
});

// The in-flight guards are refs, so reset() does not clear them by clearing
// state — and it used to leave them holding the outgoing reader's attempt id.
// The incoming reader's load then returned at the guard without asking for
// anything, and nothing retried: the effect's condition was already satisfied,
// its dependencies do not change again, and the loading screen offers no retry
// button. The reader sat on a spinner until they reloaded the tab.
test("a handover does not leave the next reader waiting on a request that is not theirs", async () => {
  let refuseOlenasRequest!: (reason: unknown) => void;
  const olenasRequest = new Promise<never>((_resolve, reject) => {
    refuseOlenasRequest = reject;
  });
  let asked = 0;

  const api = stubApi({
    ...CATALOGUE,
    "POST /api/v1/auth/login": loginResponse("borys"),
    "POST /api/v1/auth/logout": { body: {} },
    "GET /api/v1/attempts/4": () => {
      asked += 1;
      return asked === 1 ? olenasRequest : attemptBody(4)();
    }
  });

  seedSession("olena");
  goTo("#/attempt/4");
  const view = render(App);
  await settle();

  // Olena's request is still out. Borys takes the tab over.
  click(view.findAll("button").find(button => button.textContent === "Вийти"));
  await settle();
  goTo("#/login");
  await settle();
  await signIn(view, "borys");
  goTo("#/attempt/4");
  await settle();

  assert.equal(
    api.countOf("GET /api/v1/attempts/4"),
    2,
    "borys's attempt was never requested, because olena's was still counted as in flight"
  );
  assert.match(view.text(), /Що таке JVM/, "borys was left on the spinner olena's request owns");

  // Only now does the API refuse what Olena asked for.
  await act(async () => {
    refuseOlenasRequest(new TypeError("network down"));
    await settle();
  });
  await settle();

  assert.match(view.text(), /Що таке JVM/, "olena's failure replaced the attempt borys was reading");
  assert.doesNotMatch(view.text(), /з’єднатися з API/, "olena's failure was reported onto borys's screen");
});

// The test above lost this race now and then: whether the sign-in's session and
// its return-to route reached React in one commit depended on whether the
// hashchange beat the render. When it did, the attempt was asked for once on the
// outgoing reader's behalf, thrown away, and asked for again after the handover.
// Moving the route from inside the session write makes that ordering certain.
test("a sign-in that lands together with its return-to route asks for the attempt once", async () => {
  let asked = 0;
  const api = stubApi({
    ...CATALOGUE,
    "POST /api/v1/auth/login": loginResponse("borys"),
    "POST /api/v1/auth/logout": { body: {} },
    // Olena's request stays out, as in the test above, so nothing is cached
    // for attempt 4 when Borys arrives.
    "GET /api/v1/attempts/4": () => {
      asked += 1;
      return asked === 1 ? new Promise<never>(() => {}) : attemptBody(4)();
    }
  });

  seedSession("olena");
  goTo("#/attempt/4");
  const view = render(App);
  await settleUntil(() => api.countOf("GET /api/v1/attempts/4") === 1);

  click(view.findAll("button").find(button => button.textContent === "Вийти"));
  await settleUntil(() => view.query("input[name=username]") !== null);
  // The moment the sign-in writes Borys's session, the route moves to the
  // attempt in the same tick, before React has rendered the session. That is
  // the ordering the test above met when its hashchange beat the render.
  const storage = globalThis.sessionStorage;
  globalThis.sessionStorage = new Proxy(storage, {
    get(target, name) {
      if (name === "setItem") {
        return (key: string, value: string) => {
          target.setItem(key, value);
          if (key === "quizproject.session" && value.includes("borys")) {
            window.location.hash = "#/attempt/4";
            window.dispatchEvent(new window.Event("hashchange"));
          }
        };
      }
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  try {
    await signIn(view, "borys");
  } finally {
    globalThis.sessionStorage = storage;
  }
  await settleUntil(
    () => view.query(".account-name")?.textContent === "borys" && /Що таке JVM/.test(view.text())
  );

  assert.equal(
    api.countOf("GET /api/v1/attempts/4"),
    2,
    "borys's attempt was requested before the handover and then again after it"
  );
});
