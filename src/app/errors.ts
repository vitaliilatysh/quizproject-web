import { ApiError } from "../api.js";

/** Convert any rejected operation into the app's user-facing error vocabulary. */
export function friendlyError(error: unknown): string {
  if (!(error instanceof Error)) return "Сталася неочікувана помилка. Спробуйте ще раз.";
  if (error instanceof ApiError && error.status === 429) {
    const seconds = error.retryAfterSeconds;
    const wait = seconds ? `через ${seconds} с` : "за хвилину";
    return `Забагато запитів. Спробуйте ще раз ${wait}.`;
  }
  const correlationId = error instanceof ApiError ? error.correlationId : null;
  return correlationId ? `${error.message} (код підтримки: ${correlationId})` : error.message;
}
