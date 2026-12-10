import type { TokenResponse } from "./types.js";
import { normalizeBaseUrl } from "./api/core.js";

const SESSION_KEY = "quizproject.session";
const API_URL_KEY = "quizproject.apiUrl";
const RETURN_TO_KEY = "quizproject.returnTo";
const PENDING_QUIZ_KEY = "quizproject.pendingQuiz";
const ANSWERS_PREFIX = "quizproject.answers.";

/**
 * What this tab knows about who is signed in.
 *
 * Not an API type: it is assembled here from the token response and the claims
 * inside the JWT, and it is what lands in sessionStorage.
 */
export interface Session {
  /** The normalized API base URL that issued these credentials. */
  apiUrl: string;
  accessToken: string;
  tokenType: string;
  /** Epoch milliseconds, from the JWT's `exp` where usable, else `expiresIn`. */
  expiresAt: number;
  refreshToken: string;
  /** Epoch milliseconds, calculated from the refresh-token lifetime. */
  refreshExpiresAt: number;
  username: string;
  roles: string[];
}

/**
 * The claims this app reads. Everything is optional because the payload is
 * whatever JSON happened to be in the middle segment — including, when the
 * token is malformed, an empty object from the catch below.
 */
interface JwtPayload {
  sub?: unknown;
  exp?: unknown;
  roles?: unknown;
}

// Set by public/runtime-config.js, which the deployment overwrites per environment.
// Declared rather than assumed: it is absent in dev, and reading an undeclared
// global is exactly the mistake the compiler should be catching elsewhere.
declare global {
  // eslint-disable-next-line no-var
  var QUIZ_PROJECT_API_URL: string | undefined;
}

function decodeJwtPayload(token: string): JwtPayload {
  try {
    const segment = token.split(".")[1] ?? "";
    const normalized = segment.replaceAll("-", "+").replaceAll("_", "/");
    const json = decodeURIComponent(
      Array.from(
        atob(normalized),
        character => `%${character.codePointAt(0)!.toString(16).padStart(2, "0")}`
      ).join("")
    );
    return JSON.parse(json) as JwtPayload;
  } catch {
    return {};
  }
}

/**
 * Narrows the parsed sessionStorage entry, which is `unknown` until proven
 * otherwise. The stored value is under the reader's control — another tab, an
 * older build, or a hand-edited devtools entry can all put something else
 * there — so the shape is checked rather than asserted.
 */
function isSession(value: unknown): value is Session {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<Session>;
  return (
    typeof candidate.apiUrl === "string" &&
    typeof candidate.accessToken === "string" &&
    typeof candidate.expiresAt === "number" &&
    typeof candidate.refreshToken === "string" &&
    typeof candidate.refreshExpiresAt === "number" &&
    typeof candidate.username === "string" &&
    // The field this check exists for, and the one it used to skip. `roles`
    // decides what the navigation offers, and a string passes every test a
    // `string[]` would be given by the code that reads it: "ROLE_ADMIN"
    // .includes("ROLE_ADMIN") is true. A hand-typed entry therefore lit the
    // administration link. The panel behind it still answered 403 — the API is
    // what enforces the role — but a validator that skips the one field the
    // interface turns on is not doing the job it was written for.
    Array.isArray(candidate.roles) &&
    candidate.roles.every(role => typeof role === "string")
  );
}

export function readSession(apiUrl: string): Session | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(SESSION_KEY) as string);
    // An expired access token is not the end of the session — it is what the
    // refresh token is for, and that one lasts days rather than minutes. Only
    // the refresh token expiring ends it. Rejecting on expiresAt threw away a
    // credential still good for a week and sent the reader back to the login
    // form on any reload after fifteen idle minutes.
    if (
      !isSession(value) ||
      normalizeBaseUrl(value.apiUrl) !== normalizeBaseUrl(apiUrl) ||
      !value.accessToken ||
      !value.refreshToken ||
      value.refreshExpiresAt <= Date.now()
    ) {
      clearSession();
      return null;
    }
    return { ...value, apiUrl: normalizeBaseUrl(apiUrl) };
  } catch {
    clearSession();
    return null;
  }
}

export function writeSession(tokenResponse: TokenResponse, username: string, apiUrl: string): Session {
  const payload = decodeJwtPayload(tokenResponse.accessToken);
  const now = Date.now();
  const jwtExpiry = Number(payload.exp) * 1000;
  const ttlExpiry = now + Number(tokenResponse.expiresIn || 0) * 1000;
  const session: Session = {
    apiUrl: normalizeBaseUrl(apiUrl),
    accessToken: tokenResponse.accessToken,
    tokenType: tokenResponse.tokenType || "Bearer",
    expiresAt: Number.isFinite(jwtExpiry) && jwtExpiry > now ? jwtExpiry : ttlExpiry,
    refreshToken: tokenResponse.refreshToken,
    refreshExpiresAt: now + Number(tokenResponse.refreshExpiresIn || 0) * 1000,
    username: typeof payload.sub === "string" && payload.sub ? payload.sub : username,
    roles: Array.isArray(payload.roles) ? payload.roles.filter(role => typeof role === "string") : []
  };
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session;
}

export function clearSession(): void {
  sessionStorage.removeItem(SESSION_KEY);
}

export function readApiUrl(): string {
  return localStorage.getItem(API_URL_KEY) || globalThis.QUIZ_PROJECT_API_URL || "http://localhost:8081";
}

export function writeApiUrl(value: string): void {
  localStorage.setItem(API_URL_KEY, value);
}

export function rememberReturnTo(hash: string): void {
  sessionStorage.setItem(RETURN_TO_KEY, hash.startsWith("#/") ? hash : "#/quizzes");
}

export function consumeReturnTo(): string {
  const value = sessionStorage.getItem(RETURN_TO_KEY) || "#/quizzes";
  sessionStorage.removeItem(RETURN_TO_KEY);
  return value;
}

export function rememberPendingQuiz(id: number): void {
  sessionStorage.setItem(PENDING_QUIZ_KEY, String(id));
}

export function consumePendingQuiz(): number | null {
  const value = sessionStorage.getItem(PENDING_QUIZ_KEY);
  sessionStorage.removeItem(PENDING_QUIZ_KEY);
  return value ? Number(value) : null;
}

export function readAnswers(attemptId: number | string): Set<number> {
  try {
    const values: unknown = JSON.parse(sessionStorage.getItem(`${ANSWERS_PREFIX}${attemptId}`) || "[]");
    return new Set(
      Array.isArray(values) ? (values.filter(value => Number.isInteger(value)) as number[]) : []
    );
  } catch {
    return new Set();
  }
}

export function writeAnswers(attemptId: number | string, values: Iterable<number>): void {
  sessionStorage.setItem(`${ANSWERS_PREFIX}${attemptId}`, JSON.stringify([...values]));
}

export function clearAnswers(attemptId: number | string): void {
  sessionStorage.removeItem(`${ANSWERS_PREFIX}${attemptId}`);
}

/**
 * Forgets the answers saved for every attempt, whichever they belong to.
 *
 * Used when one account replaces another in the tab. Clearing them one
 * attempt at a time is not possible there: the outgoing reader's attempt ids
 * are exactly what is being discarded, so nothing is left to enumerate them
 * with. The keys are read back by attempt id alone, so leaving them behind
 * would offer one reader's choices to the next.
 */
export function clearStoredAnswers(): void {
  // Walked with length/key rather than Object.keys. Enumerating a Storage as a
  // plain object works only because of its named-property behaviour, which any
  // stand-in for it is unlikely to reproduce; length and key are the API it
  // actually publishes. Collected first, because removing while indexing shifts
  // everything after the entry that was just dropped.
  const doomed: string[] = [];
  for (let index = 0; index < sessionStorage.length; index += 1) {
    const key = sessionStorage.key(index);
    if (key?.startsWith(ANSWERS_PREFIX)) doomed.push(key);
  }
  for (const key of doomed) sessionStorage.removeItem(key);
}
