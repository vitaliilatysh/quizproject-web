// The Sentry SDK, behind a dynamic import (see error-tracking.ts).
//
// Only `init` is imported, so the bundler can leave out what this app does not
// use — session replay and the feedback widget are most of the package.
import { init } from "@sentry/browser";

/**
 * Same-origin path the SDK posts to. Caddy forwards it to the project's Sentry
 * ingest host, so the Content-Security-Policy keeps `connect-src 'self'` and
 * blockers that drop requests to *.sentry.io do not drop these.
 */
export const SENTRY_TUNNEL = "/monitoring";

export function initSentry(dsn: string): void {
  init({
    dsn,
    tunnel: SENTRY_TUNNEL,
    // Errors are what is wanted, not who saw them: no user fields, cookies,
    // headers (the bearer token travels in one), bodies or query strings.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false
    },
    // Errors only: no performance tracing, no replay.
    tracesSampleRate: 0
  });
}
