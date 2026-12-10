// Browser error tracking, off unless the deployment turns it on.
//
// A JavaScript error in a reader's browser used to go nowhere: the backend
// never hears about it, and nobody looks at a stranger's console. Sentry
// collects them, but only where the deployment has set a DSN — runtime-config.js
// carries it, written by rollout.sh from the server's .env. Without one nothing
// is loaded at all: the SDK lives in a chunk of its own that is fetched only
// when there is somewhere to send to, so a deployment without Sentry, a local
// run and every test pay nothing for it.

declare global {
  // eslint-disable-next-line no-var
  var QUIZ_PROJECT_SENTRY_DSN: string | undefined;
}

export type SentryClient = typeof import("./sentry-client.js");

/** The chunk that holds the SDK. A function so tests can stand in for it. */
export function loadSentryClient(): Promise<SentryClient> {
  return import("./sentry-client.js");
}

/**
 * Starts error tracking when a DSN is configured.
 *
 * Resolves to whether it started. A failure to fetch the SDK's chunk — an ad
 * blocker, a deploy that replaced the chunk mid-visit — is swallowed: error
 * tracking that breaks the page it watches is worse than none.
 */
export async function startErrorTracking(
  dsn: string | undefined = globalThis.QUIZ_PROJECT_SENTRY_DSN,
  load: () => Promise<SentryClient> = loadSentryClient
): Promise<boolean> {
  if (!dsn) return false;
  try {
    const client = await load();
    client.initSentry(dsn);
    return true;
  } catch {
    return false;
  }
}
