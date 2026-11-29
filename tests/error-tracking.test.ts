// Browser error tracking: inert without a DSN, and when it is on, pointed at
// the same-origin tunnel so the Content-Security-Policy does not have to move.
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { getClient } from "@sentry/browser";

import { loadSentryClient, startErrorTracking, type SentryClient } from "../src/monitoring/error-tracking.js";
import { SENTRY_TUNNEL } from "../src/monitoring/sentry-client.js";

const DSN = "https://0123456789abcdef0123456789abcdef@o1.ingest.de.sentry.io/42";

after(async () => {
  await getClient()?.close(0);
  globalThis.QUIZ_PROJECT_SENTRY_DSN = undefined;
});

function recordingClient(): { client: SentryClient; dsns: string[] } {
  const dsns: string[] = [];
  return { client: { SENTRY_TUNNEL, initSentry: dsn => void dsns.push(dsn) }, dsns };
}

test("without a DSN nothing is loaded, so a deployment without Sentry pays nothing", async () => {
  let loads = 0;
  const load = async () => {
    loads += 1;
    return recordingClient().client;
  };

  assert.equal(await startErrorTracking(undefined, load), false);
  assert.equal(await startErrorTracking("", load), false);
  assert.equal(loads, 0);
});

test("the DSN comes from runtime-config.js when none is passed", async () => {
  const { client, dsns } = recordingClient();
  globalThis.QUIZ_PROJECT_SENTRY_DSN = DSN;
  try {
    assert.equal(await startErrorTracking(undefined, async () => client), true);
  } finally {
    globalThis.QUIZ_PROJECT_SENTRY_DSN = undefined;
  }
  assert.deepEqual(dsns, [DSN]);
});

test("a chunk that fails to load is swallowed rather than breaking the page", async () => {
  const blocked = async (): Promise<SentryClient> => {
    throw new TypeError("Failed to fetch dynamically imported module");
  };

  assert.equal(await startErrorTracking(DSN, blocked), false);
});

test("the real SDK starts with the tunnel, no personal data and no tracing", async () => {
  assert.equal(await startErrorTracking(DSN, loadSentryClient), true);

  const options = getClient()?.getOptions();
  assert.ok(options, "Sentry has a client");
  assert.equal(options.dsn, DSN);
  assert.equal(options.tunnel, "/monitoring");
  assert.equal(SENTRY_TUNNEL, "/monitoring");
  assert.deepEqual(options.dataCollection, {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false
  });
  assert.equal(options.tracesSampleRate, 0);
});
