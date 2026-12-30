import assert from "node:assert/strict";
import test from "node:test";
import { ApiError, QuizApi, normalizeBaseUrl, readPageMeta, toInstant, type FetchLike } from "../src/api.js";

/** One request as the fetch stub saw it. */
interface RecordedCall {
  url: string;
  options: RequestInit;
}

// `RequestInit.headers` is a union wide enough to be useless here; this client
// always sends a plain object, and these tests read it back as one.
const headersOf = (call: RecordedCall | undefined): Record<string, string | undefined> =>
  (call?.options.headers ?? {}) as Record<string, string | undefined>;

const bodyOf = (call: RecordedCall | undefined): string => String(call?.options.body ?? "");

test("public catalogue reads revalidate browser cache while protected reads use their default policy", async () => {
  const calls: RecordedCall[] = [];
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "token",
    fetchImpl: (url, options) => {
      calls.push({ url, options });
      return new Response("[]", { headers: { "content-type": "application/json" } });
    }
  });
  await api.catalogue.quizzes();
  await api.catalogue.catalogueSummary();
  await api.catalogue.quiz(7);
  assert.deepEqual(
    calls.map(call => call.options.cache),
    ["no-cache", "no-cache", "no-cache"]
  );
  await api.catalogue.results();
  assert.equal(calls.at(-1)?.options.cache, undefined);
});
import { resetServerClock, serverClockOffset, serverNow } from "../src/clock.js";
import { HOME_TEASER_SIZE } from "../src/utils.js";

test("normalizeBaseUrl validates and canonicalizes HTTP URLs", () => {
  assert.equal(
    normalizeBaseUrl(" https://api.example.com///?ignored=yes#fragment "),
    "https://api.example.com"
  );
  assert.throws(() => normalizeBaseUrl("ftp://example.com"), /HTTP/);
  assert.throws(() => normalizeBaseUrl(""), /порожнім/);
});

test("base URLs retain internal slashes while trimming long trailing runs", () => {
  const slashes = "/".repeat(20_000);
  const base = `https://api.example.com/prefix${slashes}api`;
  assert.equal(normalizeBaseUrl(`${base}${slashes}?discard=1#fragment`), base);
});

test("default fetch keeps the browser global as its receiver", async () => {
  const originalFetch = globalThis.fetch;
  let observedUrl: string | undefined;
  try {
    globalThis.fetch = async function (url) {
      assert.equal(this, globalThis);
      observedUrl = String(url);
      return new Response(JSON.stringify({ totalQuizzes: 12, totalSubjects: 4 }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    };

    const api = new QuizApi({ baseUrl: "https://api.example.com" });
    assert.equal(await api.catalogue.checkConnection(), undefined);
    assert.equal(observedUrl, "https://api.example.com/api/v1/quizzes/summary");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("quizzes requests the public catalogue without an auth header", async () => {
  let observed: RecordedCall | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com/",
    fetchImpl: async (url, options) => {
      observed = { url, options };
      return new Response(JSON.stringify([{ id: 1, name: "Java" }]), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  // The catalogue is paginated, so it reports items alongside page metadata.
  // Called with no criteria it still asks for the whole collection.
  const result = await api.catalogue.quizzes();
  assert.deepEqual(result.items, [{ id: 1, name: "Java" }]);
  assert.equal(result.page, null);
  assert.equal(observed?.url, "https://api.example.com/api/v1/quizzes");
  assert.equal(observed?.options.method, "GET");
  assert.equal(headersOf(observed)["Authorization"], undefined);
});

test("protected requests attach the short-lived bearer token", async () => {
  let observed: RecordedCall | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "signed-token",
    fetchImpl: async (url, options) => {
      observed = { url, options };
      return new Response(JSON.stringify({ attemptId: 42 }), {
        status: 201,
        headers: { "content-type": "application/json" }
      });
    }
  });

  assert.deepEqual(await api.catalogue.startAttempt(7), { attemptId: 42 });
  assert.equal(headersOf(observed)["Authorization"], "Bearer signed-token");
  assert.equal(observed?.options.method, "POST");
});

test("refresh exchanges an opaque refresh token without bearer authentication", async () => {
  let observed: RecordedCall | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "expiring-token",
    fetchImpl: async (url, options) => {
      observed = { url, options };
      return new Response(
        JSON.stringify({
          accessToken: "fresh-token",
          tokenType: "Bearer",
          expiresIn: 900,
          refreshToken: "rotated-refresh-token",
          refreshExpiresIn: 604_800
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
  });

  assert.deepEqual(await api.auth.refresh("opaque-refresh-token"), {
    accessToken: "fresh-token",
    tokenType: "Bearer",
    expiresIn: 900,
    refreshToken: "rotated-refresh-token",
    refreshExpiresIn: 604_800
  });
  assert.equal(observed?.url, "https://api.example.com/api/v1/auth/refresh");
  assert.equal(observed?.options.method, "POST");
  assert.equal(headersOf(observed)["Authorization"], undefined);
  assert.deepEqual(JSON.parse(bodyOf(observed)), { refreshToken: "opaque-refresh-token" });
});

test("logout fails before fetch when the session is absent", async () => {
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => null,
    fetchImpl: () => assert.fail("fetch must not be called")
  });
  await assert.rejects(
    api.auth.logout(),
    error => error instanceof ApiError && error.code === "AUTH_REQUIRED"
  );
});

test("logout revokes the authenticated backend session", async () => {
  let observed: RecordedCall | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "signed-token",
    fetchImpl: async (url, options) => {
      observed = { url, options };
      return new Response(null, { status: 204 });
    }
  });

  await api.auth.logout();
  assert.equal(observed?.url, "https://api.example.com/api/v1/auth/logout");
  assert.equal(observed?.options.method, "POST");
  assert.equal(headersOf(observed)["Authorization"], "Bearer signed-token");
});

test("completeAttempt serializes selected answer IDs", async () => {
  let body;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "token",
    fetchImpl: async (_url, options) => {
      body = options.body;
      return new Response(JSON.stringify({ score: 80 }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  await api.catalogue.completeAttempt(12, [2, 5]);
  assert.deepEqual(JSON.parse(String(body)), { answerIds: [2, 5] });
});

test("API errors preserve the backend message and status", async () => {
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          status: 409,
          error: "Conflict",
          message: "Attempt is already completed",
          path: "/api/v1/attempts/9/complete"
        }),
        { status: 409, headers: { "content-type": "application/json" } }
      )
  });

  await assert.rejects(api.request("/test"), error => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 409);
    assert.equal(error.message, "Attempt is already completed");
    return true;
  });
});

test("API errors capture the backend correlation ID for support diagnostics", async () => {
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          status: 500,
          error: "Internal Server Error",
          message: "Unexpected failure",
          path: "/api/v1/quizzes"
        }),
        {
          status: 500,
          headers: { "content-type": "application/json", "X-Correlation-ID": "abc123-request-id" }
        }
      )
  });

  await assert.rejects(api.request("/test"), error => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.correlationId, "abc123-request-id");
    return true;
  });
});

test("a refusal carries the wait the API asked for, when it is given in seconds", async () => {
  for (const [header, expected] of [
    ["37", 37],
    ["0", null],
    ["Tue, 22 Dec 2026 00:00:00 GMT", null],
    [null, null]
  ] as const) {
    const api = new QuizApi({
      baseUrl: "https://api.example.com",
      fetchImpl: async () =>
        new Response("{}", {
          status: 429,
          headers: {
            "content-type": "application/json",
            ...(header === null ? {} : { "Retry-After": header })
          }
        })
    });
    await assert.rejects(api.request("/test"), error => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.retryAfterSeconds, expected);
      return true;
    });
  }
});

test("API errors leave the correlation ID unset when the backend does not send one", async () => {
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          status: 409,
          error: "Conflict",
          message: "Attempt is already completed"
        }),
        { status: 409, headers: { "content-type": "application/json" } }
      )
  });

  await assert.rejects(api.request("/test"), error => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.correlationId, null);
    return true;
  });
});

test("protected requests fail before fetch when the session is absent", async () => {
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => null,
    fetchImpl: () => assert.fail("fetch must not be called")
  });
  await assert.rejects(
    api.catalogue.results(),
    error => error instanceof ApiError && error.code === "AUTH_REQUIRED"
  );
});

test("account lifecycle uses public registration and protected profile resources", async () => {
  const observed: RecordedCall[] = [];
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "account-token",
    fetchImpl: async (url, options) => {
      observed.push({ url, options });
      if (options.method === "PUT") return new Response(null, { status: 204 });
      return new Response(
        JSON.stringify(
          url.endsWith("/register")
            ? {
                accessToken: "jwt",
                tokenType: "Bearer",
                expiresIn: 900,
                refreshToken: "refresh",
                refreshExpiresIn: 604_800
              }
            : { username: "student" }
        ),
        {
          status: url.endsWith("/register") ? 201 : 200,
          headers: { "content-type": "application/json" }
        }
      );
    }
  });

  await api.auth.register({
    username: "student",
    firstName: "Test",
    lastName: "User",
    password: "secret123"
  });
  await api.auth.profile();
  await api.auth.changePassword("secret123", "updated123");

  assert.deepEqual(
    observed.map(call => [call.url, call.options.method]),
    [
      ["https://api.example.com/api/v1/auth/register", "POST"],
      ["https://api.example.com/api/v1/users/me", "GET"],
      ["https://api.example.com/api/v1/users/me/password", "PUT"]
    ]
  );
  assert.equal(headersOf(observed[0])["Authorization"], undefined);
  assert.equal(headersOf(observed[1])["Authorization"], "Bearer account-token");
  assert.deepEqual(JSON.parse(bodyOf(observed[2])), {
    currentPassword: "secret123",
    newPassword: "updated123"
  });
});

test("administration methods use protected REST resources and mutation verbs", async () => {
  const observed: RecordedCall[] = [];
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "admin-token",
    fetchImpl: async (url, options) => {
      observed.push({ url, options });
      return new Response(options.method === "DELETE" ? null : JSON.stringify({ id: 9 }), {
        status: options.method === "POST" ? 201 : options.method === "DELETE" ? 204 : 200,
        headers: options.method === "DELETE" ? {} : { "content-type": "application/json" }
      });
    }
  });

  await api.admin.adminStatus();
  await api.admin.adminSubjects();
  await api.admin.createSubject("Databases");
  await api.admin.updateSubject(9, "SQL");
  await api.admin.deleteSubject(9);
  await api.admin.adminLevels();
  await api.admin.adminQuizzes();
  await api.admin.createQuiz({ name: "SQL", subjectId: 1, levelId: 2, timeToPassMinutes: 10 });
  await api.admin.updateQuiz(9, { name: "SQL 2", subjectId: 1, levelId: 2, timeToPassMinutes: 12 });
  await api.admin.deleteQuiz(9);
  await api.admin.adminQuestions(9);
  await api.admin.createQuestion(9, { text: "Question", answers: [] });
  await api.admin.updateQuestion(8, { text: "Updated", answers: [] });
  await api.admin.deleteQuestion(8);
  await api.admin.adminUsers();
  await api.admin.updateUserStatus(3, "blocked");
  await api.admin.adminResults({ from: "2026-01-01T00:00:00Z", to: "2026-12-31T23:59:59Z" });

  assert.ok(observed.every(call => headersOf(call)["Authorization"] === "Bearer admin-token"));
  assert.deepEqual(
    observed.map(call => call.options.method),
    [
      "GET",
      "GET",
      "POST",
      "PUT",
      "DELETE",
      "GET",
      "GET",
      "POST",
      "PUT",
      "DELETE",
      "GET",
      "POST",
      "PUT",
      "DELETE",
      "GET",
      "PATCH",
      "GET"
    ]
  );
  // Date bounds are now normalised to a canonical instant before being sent,
  // so an already-absolute input comes back with explicit milliseconds. Same
  // point in time, and still valid ISO-8601 for the Instant the API binds to.
  assert.equal(
    observed.at(-1)?.url,
    "https://api.example.com/api/v1/admin/results?from=2026-01-01T00%3A00%3A00.000Z&to=2026-12-31T23%3A59%3A59.000Z"
  );
  assert.deepEqual(JSON.parse(bodyOf(observed[2])), { name: "Databases" });
});

test("readPageMeta parses the four pagination headers", () => {
  const meta = readPageMeta(
    new Headers({
      "X-Page-Number": "2",
      "X-Page-Size": "20",
      "X-Total-Count": "97",
      "X-Total-Pages": "5"
    })
  );
  assert.deepEqual(meta, { number: 2, size: 20, totalCount: 97, totalPages: 5 });
});

test("readPageMeta returns null when the response was not paginated", () => {
  assert.equal(readPageMeta(new Headers()), null);
  // A partial set means something is wrong upstream; treat it as unpaginated
  // rather than rendering controls from half-known state.
  assert.equal(readPageMeta(new Headers({ "X-Total-Count": "97" })), null);
});

test("readPageMeta rejects values that are not whole counts", () => {
  const base = {
    "X-Page-Number": "0",
    "X-Page-Size": "20",
    "X-Total-Count": "97",
    "X-Total-Pages": "5"
  };
  assert.equal(readPageMeta(new Headers({ ...base, "X-Page-Number": "-1" })), null);
  assert.equal(readPageMeta(new Headers({ ...base, "X-Total-Pages": "many" })), null);
  assert.equal(readPageMeta(new Headers({ ...base, "X-Page-Size": "2.5" })), null);
  assert.equal(readPageMeta(new Headers({ ...base, "X-Total-Count": "" })), null);
});

test("adminUsers sends page and size and returns items with metadata", async () => {
  let observed: RecordedCall | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "admin-token",
    fetchImpl: async (url, options) => {
      observed = { url, options };
      return new Response(JSON.stringify([{ id: 7, username: "student" }]), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "X-Page-Number": "1",
          "X-Page-Size": "20",
          "X-Total-Count": "41",
          "X-Total-Pages": "3"
        }
      });
    }
  });

  const result = await api.admin.adminUsers({ page: 1, size: 20 });
  assert.equal(observed?.url, "https://api.example.com/api/v1/admin/users?page=1&size=20");
  assert.deepEqual(result.items, [{ id: 7, username: "student" }]);
  assert.deepEqual(result.page, { number: 1, size: 20, totalCount: 41, totalPages: 3 });
});

test("adminResults combines the date range with paging in one query", async () => {
  let observed: string | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "admin-token",
    fetchImpl: async url => {
      observed = url;
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  const result = await api.admin.adminResults({
    from: "2026-01-01T00:00",
    to: "2026-02-01T00:00",
    page: 2,
    size: 20
  });
  const query = new URL(String(observed)).searchParams;
  // Converted to an absolute instant: the API binds these to Instant, which
  // rejects the offset-less value a datetime-local input produces.
  assert.equal(query.get("from"), new Date("2026-01-01T00:00").toISOString());
  assert.equal(query.get("to"), new Date("2026-02-01T00:00").toISOString());
  assert.match(String(query.get("from")), /Z$/);
  assert.equal(query.get("page"), "2");
  assert.equal(query.get("size"), "20");
  // No pagination headers came back, so there is no page to report.
  assert.equal(result.page, null);
  assert.deepEqual(result.items, []);
});

test("omitting page and size leaves the request unpaginated", async () => {
  let observed: string | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "admin-token",
    fetchImpl: async url => {
      observed = url;
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  await api.admin.adminUsers();
  assert.equal(observed, "https://api.example.com/api/v1/admin/users");
});

// This was "results stays unpaginated so its averages cover every attempt",
// and it was right: no page can supply a mean over the whole history. The API
// now computes that mean itself, so the list asks for one page and the totals
// for everything, and both halves are pinned here.
test("results asks for one page, and the totals for the whole history", async () => {
  const observed: string[] = [];
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "student-token",
    fetchImpl: async url => {
      observed.push(url);
      const summary = url.endsWith("/summary");
      return new Response(
        JSON.stringify(
          summary ? { totalAttempts: 45, averageScore: 66.6, bestScore: 100 } : [{ attemptId: 1 }]
        ),
        {
          status: 200,
          headers: summary
            ? { "content-type": "application/json" }
            : {
                "content-type": "application/json",
                "X-Page-Number": "2",
                "X-Page-Size": "20",
                "X-Total-Count": "45",
                "X-Total-Pages": "3"
              }
        }
      );
    }
  });

  const page = await api.catalogue.results({ page: 2, size: 20 });
  assert.deepEqual(page.items, [{ attemptId: 1 }]);
  assert.deepEqual(page.page, { number: 2, size: 20, totalCount: 45, totalPages: 3 });
  assert.deepEqual(await api.catalogue.resultSummary(), {
    totalAttempts: 45,
    averageScore: 66.6,
    bestScore: 100
  });
  assert.deepEqual(observed, [
    "https://api.example.com/api/v1/results/me?page=2&size=20",
    "https://api.example.com/api/v1/results/me/summary"
  ]);
});

test("toInstant converts widget values and rejects unusable ones", () => {
  assert.equal(toInstant("2026-01-01T00:00"), new Date("2026-01-01T00:00").toISOString());
  assert.match(String(toInstant("2026-01-01T00:00")), /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
  assert.equal(toInstant(""), null);
  assert.equal(toInstant(undefined), null);
  assert.equal(toInstant("not-a-date"), null);
});

test("a blank date range is omitted from the query entirely", async () => {
  let observed: string | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "admin-token",
    fetchImpl: async url => {
      observed = url;
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  await api.admin.adminResults({ from: "", to: "", page: 0, size: 20 });
  const query = new URL(String(observed)).searchParams;
  assert.equal(query.has("from"), false);
  assert.equal(query.has("to"), false);
  assert.equal(query.get("page"), "0");
});

test("quizzes sends the search term and every requested level label", async () => {
  let observed: string | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: async url => {
      observed = url;
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "X-Page-Number": "0",
          "X-Page-Size": "20",
          "X-Total-Count": "3",
          "X-Total-Pages": "1"
        }
      });
    }
  });

  const result = await api.catalogue.quizzes({
    search: "  java  ",
    complexity: ["high", "advanced", "hard"],
    page: 0,
    size: 20
  });

  const query = new URL(String(observed)).searchParams;
  assert.equal(query.get("search"), "java");
  assert.deepEqual(query.getAll("complexity"), ["high", "advanced", "hard"]);
  assert.equal(query.get("page"), "0");
  assert.deepEqual(result.page, { number: 0, size: 20, totalCount: 3, totalPages: 1 });
});

test("quizzes omits blank criteria rather than sending empty parameters", async () => {
  let observed: string | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: async url => {
      observed = url;
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  await api.catalogue.quizzes({ search: "   ", complexity: [], page: 0, size: 20 });
  const query = new URL(String(observed)).searchParams;
  assert.equal(query.has("search"), false);
  assert.equal(query.has("complexity"), false);
  assert.equal(query.get("page"), "0");
});

test("catalogueSummary reads the totals a page cannot supply", async () => {
  let observed: string | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: async url => {
      observed = url;
      return new Response(JSON.stringify({ totalQuizzes: 42, totalSubjects: 7 }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  assert.deepEqual(await api.catalogue.catalogueSummary(), { totalQuizzes: 42, totalSubjects: 7 });
  assert.equal(observed, "https://api.example.com/api/v1/quizzes/summary");
});

test("the home page asks for only the quizzes it teases", async () => {
  let observed: string | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: async url => {
      observed = url;
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  await api.catalogue.quizzes({ page: 0, size: HOME_TEASER_SIZE });
  const query = new URL(String(observed)).searchParams;
  assert.equal(query.get("size"), String(HOME_TEASER_SIZE));
  assert.equal(query.get("page"), "0");
});

// Every response is a reading of the server's clock, and it is the only one a
// browser gets: there is no endpoint for "what time is it", and the device's
// own clock is not evidence. See src/clock.js for what the reading is for.
test("every response sets the clock, including one that failed", async () => {
  const cases = [
    {
      status: 200,
      body: { totalQuizzes: 1, totalSubjects: 1 },
      call: (api: QuizApi) => api.catalogue.checkConnection()
    },
    {
      status: 500,
      body: { message: "boom" },
      call: (api: QuizApi) => api.catalogue.checkConnection().catch(() => null)
    }
  ];

  for (const { status, body, call } of cases) {
    resetServerClock();
    const serverTime = Math.floor(Date.now() / 1000) * 1000 - 240_000;
    const api = new QuizApi({
      baseUrl: "https://api.example.com",
      fetchImpl: async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json", Date: new Date(serverTime).toUTCString() }
        })
    });

    await call(api);
    assert.ok(
      serverClockOffset() < -239_000 && serverClockOffset() > -241_000,
      `status ${status} left the offset at ${serverClockOffset()}`
    );
  }
  resetServerClock();
});

// An API that does not expose Date through CORS — every deployment of this
// backend before the header was added to it — must behave exactly as it did.
test("a response without a readable Date leaves the device clock alone", async () => {
  resetServerClock();
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: async () =>
      new Response(JSON.stringify({ totalQuizzes: 1, totalSubjects: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
  });

  await api.catalogue.checkConnection();
  assert.equal(serverClockOffset(), 0);
  assert.ok(Math.abs(serverNow() - Date.now()) < 50);
});

// The settings screen probes an address the reader typed, which is not the API
// the app is running against and may not even be this application. Its clock
// must not decide when an attempt already in progress submits itself.
test("a client that is not the app's API does not set the clock", async () => {
  resetServerClock();
  const anchored = Math.floor(Date.now() / 1000) * 1000 - 120_000;
  const respond = () =>
    new Response(JSON.stringify({ totalQuizzes: 1, totalSubjects: 1 }), {
      status: 200,
      headers: { "content-type": "application/json", Date: new Date(anchored).toUTCString() }
    });

  const app = new QuizApi({ baseUrl: "https://api.example.com", fetchImpl: respond });
  await app.catalogue.checkConnection();
  const measured = serverClockOffset();
  assert.ok(measured < -119_000, "the app's own client should have set the clock");

  // Same response, from an address being tested rather than used.
  const probe = new QuizApi({
    baseUrl: "https://elsewhere.example.com",
    fetchImpl: () =>
      new Response(JSON.stringify({ totalQuizzes: 1, totalSubjects: 1 }), {
        status: 200,
        headers: { "content-type": "application/json", Date: new Date(Date.now() + 600_000).toUTCString() }
      }),
    readsServerClock: false
  });
  await probe.catalogue.checkConnection();
  assert.equal(serverClockOffset(), measured, "the probe moved the app's clock");
  resetServerClock();
});

// Everything below is a path the suite never took. Three of them are the ones
// that matter most when the API is having a bad day, and none of them had a
// test: a request that never comes back, a connection that never opens, and an
// error the backend reported in something other than JSON.

test("a request that never answers is abandoned rather than left hanging", async () => {
  let aborted = false;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    timeoutMs: 5,
    // What fetch does when its signal fires: it rejects with an AbortError.
    // Nothing here resolves, so the timeout is the only thing that can end it.
    fetchImpl: (_url, options) =>
      new Promise<Response>((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));
        });
      })
  });

  const failure = await api.catalogue.checkConnection().then(
    () => null,
    (error: unknown) => error
  );
  assert.ok(failure instanceof ApiError);
  assert.equal(failure.code, "TIMEOUT");
  assert.equal(failure.status, 0, "a timeout is not an HTTP status");
  assert.equal(failure.path, "/api/v1/quizzes/summary");
  assert.match(failure.message, /вчасно/);
  assert.ok(aborted, "the request was left running after the client gave up on it");
});

test("a connection that cannot be opened is reported as a network error", async () => {
  // The exact failure a browser raises for a wrong host, a refused port or a
  // CORS preflight the server did not answer — the three the message names.
  const refused = new TypeError("Failed to fetch");
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: () => {
      throw refused;
    }
  });

  const failure = await api.catalogue.checkConnection().then(
    () => null,
    (error: unknown) => error
  );
  assert.ok(failure instanceof ApiError);
  assert.equal(failure.code, "NETWORK_ERROR");
  assert.equal(failure.status, 0);
  assert.equal(failure.cause, refused, "the original failure was thrown away");
  assert.match(failure.message, /CORS/);
});

test("an error the backend did not send as JSON still reaches the reader", async () => {
  const respond =
    (body: string, contentType: string): FetchLike =>
    () =>
      new Response(body, { status: 503, headers: { "content-type": contentType } });

  // A proxy's HTML page, or a bare string: there is no message to lift out of
  // it, so the status is the message.
  const plain = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: respond("<h1>502 Bad Gateway</h1>", "text/html")
  });
  const first = await plain.catalogue.checkConnection().then(
    () => null,
    (error: unknown) => error
  );
  assert.ok(first instanceof ApiError);
  assert.equal(first.status, 503);
  assert.equal(first.code, "API_ERROR", "there was no `error` field to take a code from");
  assert.equal(
    first.path,
    "/api/v1/quizzes/summary",
    "the requested path stands in for one the body did not name"
  );
  assert.match(first.message, /503/);

  // JSON, well-formed, and empty where it matters. An empty message is not a
  // message, and showing it would leave the reader with a blank error.
  const blank = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: respond(JSON.stringify({ message: "", error: "", path: "" }), "application/json")
  });
  const second = await blank.catalogue.checkConnection().then(
    () => null,
    (error: unknown) => error
  );
  assert.ok(second instanceof ApiError);
  assert.match(second.message, /503/);
});

test("normalizeBaseUrl treats a missing address the same as a blank one", () => {
  assert.throws(() => normalizeBaseUrl(null), /порожнім/);
  assert.throws(() => normalizeBaseUrl(undefined), /порожнім/);
  assert.throws(() => normalizeBaseUrl("   "), /порожнім/);
});

test("quiz reads one quiz by id, as a number and without a token", async () => {
  let observed: RecordedCall | undefined;
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    getToken: () => "ignored",
    fetchImpl: (url, options) => {
      observed = { url, options };
      return new Response(JSON.stringify({ id: 42, name: "Java" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  assert.deepEqual(await api.catalogue.quiz("42"), { id: 42, name: "Java" });
  assert.equal(observed?.url, "https://api.example.com/api/v1/quizzes/42");
  assert.equal(
    headersOf(observed)["Authorization"],
    undefined,
    "a quiz anyone may read must not require a session to read it"
  );
});

test("a client built without a token source has no session to send", async () => {
  // The default getToken. Every other test here supplies one, so the fallback
  // — the state a client is in before anybody has signed in — was never run.
  const api = new QuizApi({
    baseUrl: "https://api.example.com",
    fetchImpl: () => {
      throw new Error("the request must not have been sent");
    }
  });

  const failure = await api.auth.profile().then(
    () => null,
    (error: unknown) => error
  );
  assert.ok(failure instanceof ApiError);
  assert.equal(failure.code, "AUTH_REQUIRED");
  assert.equal(failure.status, 401);
  assert.equal(failure.path, "/api/v1/users/me");
});
