import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import App from "../src/App.js";
import { seedSession, stubApi, type StubHandler } from "./support/api-stub.js";
import {
  act,
  click,
  closeBrowser,
  deferred,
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

async function open(results: StubHandler = { body: [] }) {
  const subjects = [{ id: 1, name: "IT" }];
  const api = stubApi({
    "GET /api/v1/quizzes": { body: [] },
    "GET /api/v1/quizzes/summary": { body: { totalQuizzes: 0, totalSubjects: 0 } },
    "GET /api/v1/admin/subjects": { body: subjects },
    "GET /api/v1/admin/levels": { body: [] },
    "GET /api/v1/admin/quizzes": { body: [] },
    "GET /api/v1/admin/users": { body: [] },
    "GET /api/v1/admin/results": results,
    "POST /api/v1/admin/subjects": () => {
      const subject = { id: 2, name: "New" };
      subjects.push(subject);
      return { status: 201, body: subject };
    }
  });
  seedSession("root", { roles: ["ROLE_ADMIN"] });
  const view = render(App);
  goTo("#/admin");
  await settleUntil(
    () => view.findAll("input[type=datetime-local]").length === 2 || location.hash === "#/login"
  );
  const dates = () => view.findAll<HTMLInputElement>("input[type=datetime-local]");
  const unrelated = () =>
    api.calls.filter(call => call.path.startsWith("/api/v1/admin/") && call.path !== "/api/v1/admin/results")
      .length;
  return { view, api, dates, unrelated };
}

for (const outcome of ["refresh", "logout"] as const) {
  test(`a mutation queued behind a result read respects ${outcome}`, async () => {
    const pending = deferred<{ body: unknown[] }>();
    let calls = 0;
    const { view, api, dates } = await open(() => (++calls === 2 ? pending.promise : { body: [] }));
    type(dates()[0], "2026-12-22T12:00");
    await settle();
    assert.equal(calls, 2);
    type(view.find("input[placeholder='Новий предмет']"), "New");
    await submit(view.find("form.admin-inline-form"));
    assert.equal(api.countOf("POST /api/v1/admin/subjects"), 1);
    assert.equal(api.countOf("GET /api/v1/admin/subjects"), 1);
    if (outcome === "logout") click(view.findAll("button").find(button => button.textContent === "Вийти"));
    await act(async () => pending.resolve({ body: [] }));
    await settle();
    if (outcome === "refresh") {
      assert.equal(api.countOf("GET /api/v1/admin/subjects"), 2);
      assert.deepEqual(
        view.findAll(".admin-list__row strong").map(row => row.textContent),
        ["IT", "New"]
      );
    } else {
      assert.equal(api.countOf("GET /api/v1/admin/subjects"), 1);
      assert.equal(sessionStorage.getItem("quizproject.session"), null);
    }
  });
}

test("an invalid range stays editable, avoids a request and recovers without reloading other sections", async () => {
  const { view, api, dates, unrelated } = await open();
  type(dates()[0], "2026-12-22T12:00");
  await settle();
  const mark = unrelated();
  const count = api.countOf("GET /api/v1/admin/results");
  type(dates()[1], "2026-12-21T12:00");
  await settle();
  assert.match(view.text(), /Дата «Від» має бути не пізніше/);
  assert.equal(dates().length, 2);
  assert.ok(view.query("input[placeholder='Новий предмет']"));
  assert.equal(api.countOf("GET /api/v1/admin/results"), count);
  click(view.findAll("button").find(button => button.textContent === "Повторити"));
  await settle();
  assert.equal(api.countOf("GET /api/v1/admin/results"), count);
  type(dates()[1], "2026-12-23T12:00");
  await settle();
  assert.doesNotMatch(view.text(), /Дата «Від» має бути не пізніше/);
  assert.equal(api.countOf("GET /api/v1/admin/results"), count + 1);
  assert.equal(unrelated(), mark);
});

test("a result outage leaves CRUD available and a section retry restores only results", async () => {
  let failing = true;
  const { view, api, unrelated } = await open(() =>
    failing ? { status: 503, body: { message: "Results unavailable" } } : { body: [] }
  );
  assert.match(view.text(), /Results unavailable/);
  assert.doesNotMatch(view.text(), /Панель недоступна/);
  type(view.find("input[placeholder='Новий предмет']"), "New");
  await submit(view.find("form.admin-inline-form"));
  await settle();
  assert.equal(api.countOf("POST /api/v1/admin/subjects"), 1);
  assert.match(view.text(), /Results unavailable/);
  const mark = unrelated();
  failing = false;
  click(view.findAll("button").find(button => button.textContent === "Повторити"));
  await settle();
  assert.doesNotMatch(view.text(), /Results unavailable/);
  assert.equal(unrelated(), mark);
});

test("a result authentication failure still ends the protected session", async () => {
  const { view } = await open({ status: 401, body: { message: "Expired" } });
  assert.equal(location.hash, "#/login");
  assert.equal(sessionStorage.getItem("quizproject.session"), null);
  assert.doesNotMatch(view.text(), /Адміністрування/);
});

for (const outcome of ["success", "error"] as const) {
  test(`a late range ${outcome} cannot replace the corrected range`, async () => {
    const pending = deferred<{ body: unknown; status?: number }>();
    let calls = 0;
    const { view, api, dates } = await open(() => (++calls === 2 ? pending.promise : { body: [] }));
    type(dates()[0], "2026-12-21T12:00");
    await settle();
    type(dates()[0], "2026-12-22T12:00");
    await settle();
    assert.equal(calls, 2);
    await act(async () =>
      pending.resolve(
        outcome === "error"
          ? { status: 500, body: { message: "Obsolete failure" } }
          : {
              body: [
                {
                  attemptId: 7,
                  username: "Obsolete",
                  quizName: "Old",
                  score: 0,
                  completedAt: "2026-12-21T13:00:00Z"
                }
              ]
            }
      )
    );
    await settle();
    assert.equal(calls, 3);
    assert.doesNotMatch(view.text(), /Obsolete/);
    assert.ok(api.lastOf("GET /api/v1/admin/results")?.query.get("from")?.startsWith("2026-12-22"));
  });
}
