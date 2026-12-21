import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from "react";
import { ApiError, type CatalogueApi } from "../../api.js";
import { friendlyError } from "../../app/errors.js";
import { navigate } from "../../app/navigation.js";
import {
  clearAnswers,
  clearStoredAnswers,
  readAnswers,
  rememberPendingQuiz,
  rememberReturnTo,
  writeAnswers,
  type Session
} from "../../session.js";
import type { Attempt, AttemptCompletion } from "../../types.js";
import { autoSubmitDelay, hasExpired, type Route } from "../../utils.js";

// Long enough not to hammer an API that is struggling, short enough for more
// than one try inside the three seconds automatic submission starts early.
const SUBMIT_RETRY_MS = 1_000;

const EMPTY_SELECTION: ReadonlySet<number> = new Set<number>();
type HandleAuthError = (error: unknown, returnTo: string) => boolean;
type ToastMessage = (message: string, tone?: string) => void;

interface AttemptsOptions {
  api: CatalogueApi;
  session: Session | null;
  accessReady: boolean;
  route: Route;
  activeAccount: RefObject<string | null>;
  handleAuthError: HandleAuthError;
  setActionBusy: Dispatch<SetStateAction<string>>;
  toast: ToastMessage;
  onCompletion: () => void;
}

/** Worth sending again unchanged: no answer at all, or the API's own trouble. */
function isTransient(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status === 429 || error.status >= 500);
}

export function useAttempts({
  api,
  session,
  accessReady,
  route,
  activeAccount,
  handleAuthError,
  setActionBusy,
  toast,
  onCompletion
}: AttemptsOptions) {
  const [attempts, setAttempts] = useState<Record<number, Attempt>>({});
  const [loading, setLoading] = useState<Record<number, boolean>>({});
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [selections, setSelections] = useState<Record<number, Set<number>>>({});
  const [completions, setCompletions] = useState<Record<number, AttemptCompletion>>({});
  // Submissions that failed in this visit. Counted rather than flagged, so that
  // each failure schedules the next automatic try.
  const [failures, setFailures] = useState<Record<number, number>>({});
  const requests = useRef(new Set<number>());
  const completionRequests = useRef(new Set<number>());
  const requestGeneration = useRef(0);

  const rememberAttempt = useCallback((attempt: Attempt): void => {
    setAttempts(current => ({ ...current, [attempt.attemptId]: attempt }));
    setSelections(current => ({ ...current, [attempt.attemptId]: readAnswers(attempt.attemptId) }));
  }, []);

  const load = useCallback(
    async (attemptId: number): Promise<void> => {
      if (!session || !Number.isInteger(attemptId) || attemptId <= 0 || requests.current.has(attemptId))
        return;
      // A sign-in commits the new session and the return-to route together when
      // the hashchange lands before React renders. This hook's effects then run
      // before App's handover effect, so the session already names the incoming
      // reader while activeAccount still names the outgoing one. A request sent
      // now is discarded on arrival, and the reset that follows clears the guard
      // and asks again: two requests for one page. Wait for the handover instead;
      // its reset replaces the state this effect depends on, so it runs again.
      if (activeAccount.current !== session.username) return;
      const requestedBy = session.username;
      const generation = requestGeneration.current;
      requests.current.add(attemptId);
      setLoading(current => ({ ...current, [attemptId]: true }));
      setErrors(current => ({ ...current, [attemptId]: "" }));
      try {
        const attempt = await api.attempt(attemptId);
        if (activeAccount.current !== requestedBy || requestGeneration.current !== generation) return;
        setAttempts(current => ({ ...current, [attemptId]: attempt }));
        // Loading and manual retries restore the same persisted draft. A failed
        // request never clears it, including a retry after a submission error.
        setSelections(current => ({ ...current, [attemptId]: readAnswers(attemptId) }));
      } catch (error) {
        // The same check the success path makes. Without it the failure of a
        // request the previous reader started is written into this one's screen.
        if (activeAccount.current !== requestedBy || requestGeneration.current !== generation) return;
        if (!handleAuthError(error, `#/attempt/${attemptId}`)) {
          setErrors(current => ({ ...current, [attemptId]: friendlyError(error) }));
        }
      } finally {
        if (requestGeneration.current === generation) {
          requests.current.delete(attemptId);
          setLoading(current => ({ ...current, [attemptId]: false }));
        }
      }
    },
    [activeAccount, api, handleAuthError, session]
  );

  const start = useCallback(
    async (quizId: number): Promise<void> => {
      if (!session) {
        rememberReturnTo("#/quizzes");
        rememberPendingQuiz(quizId);
        navigate("#/login");
        return;
      }
      const generation = requestGeneration.current;
      setActionBusy(`start-${quizId}`);
      try {
        const attempt = await api.startAttempt(quizId);
        if (requestGeneration.current !== generation) return;
        rememberAttempt(attempt);
        navigate(`#/attempt/${attempt.attemptId}`);
      } catch (error) {
        if (requestGeneration.current !== generation) return;
        if (!handleAuthError(error, "#/quizzes")) toast(friendlyError(error), "error");
      } finally {
        if (requestGeneration.current === generation) setActionBusy("");
      }
    },
    [api, handleAuthError, rememberAttempt, session, setActionBusy, toast]
  );

  const toggle = useCallback(
    (attemptId: number, answerId: number, checked: boolean): void => {
      const attempt = attempts[attemptId];
      if (
        completionRequests.current.has(attemptId) ||
        attempt?.completed ||
        (attempt && hasExpired(attempt.expiresAt))
      )
        return;
      setSelections(current => {
        const next = new Set(current[attemptId] ?? readAnswers(attemptId));
        if (checked) next.add(answerId);
        else next.delete(answerId);
        return { ...current, [attemptId]: next };
      });
    },
    [attempts]
  );

  useEffect(() => {
    for (const [attemptId, answers] of Object.entries(selections)) writeAnswers(attemptId, answers);
  }, [selections]);

  const settleCompleted = useCallback(
    (attemptId: number): void => {
      onCompletion();
      clearAnswers(attemptId);
      setSelections(current => {
        const next = { ...current };
        delete next[attemptId];
        return next;
      });
      toast("Тест завершено. Результат збережено.");
    },
    [onCompletion, toast]
  );

  // A submission can be saved while its response is lost on the way back. Only
  // the API knows, so it is asked before the reader is told the attempt failed.
  // Not being able to ask is not an answer: the caller keeps its own error.
  const recoverCompletion = useCallback(
    async (attemptId: number, generation: number): Promise<boolean> => {
      try {
        const attempt = await api.attempt(attemptId);
        if (requestGeneration.current !== generation || !attempt.completed) return false;
        setAttempts(current => ({ ...current, [attemptId]: attempt }));
        settleCompleted(attemptId);
        return true;
      } catch {
        return false;
      }
    },
    [api, settleCompleted]
  );

  const reportFailure = useCallback(
    async (
      attemptId: number,
      attempt: Attempt | undefined,
      error: unknown,
      generation: number
    ): Promise<void> => {
      if (requestGeneration.current !== generation) return;
      if (handleAuthError(error, `#/attempt/${attemptId}`)) return;
      // Already completed, or too late to send again: either way an earlier
      // submission may be the one that counted.
      const refused = error instanceof ApiError && error.status === 409;
      if (refused || (attempt && hasExpired(attempt.expiresAt))) {
        if (await recoverCompletion(attemptId, generation)) return;
        if (requestGeneration.current !== generation) return;
      }
      toast(friendlyError(error), "error");
      if (isTransient(error)) {
        setFailures(current => ({ ...current, [attemptId]: (current[attemptId] ?? 0) + 1 }));
      }
    },
    [handleAuthError, recoverCompletion, toast]
  );

  const complete = useCallback(
    async (attemptId: number, { confirm = true } = {}): Promise<void> => {
      const attempt = attempts[attemptId];
      if (
        completionRequests.current.has(attemptId) ||
        attempt?.completed ||
        (attempt && hasExpired(attempt.expiresAt))
      )
        return;
      const selected = selections[attemptId] || readAnswers(attemptId);
      if (
        confirm &&
        !window.confirm(`Надіслати ${selected.size} вибраних відповідей? Завершення не можна скасувати.`)
      ) {
        return;
      }
      // A confirmation dialog can remain open beyond the deadline.
      if (attempt && hasExpired(attempt.expiresAt)) return;
      const generation = requestGeneration.current;
      completionRequests.current.add(attemptId);
      setActionBusy(`complete-${attemptId}`);
      try {
        const result = await api.completeAttempt(attemptId, [...selected]);
        if (requestGeneration.current !== generation) return;
        setCompletions(current => ({ ...current, [attemptId]: result }));
        settleCompleted(attemptId);
      } catch (error) {
        await reportFailure(attemptId, attempt, error, generation);
      } finally {
        if (requestGeneration.current === generation) {
          completionRequests.current.delete(attemptId);
          setActionBusy("");
        }
      }
    },
    [api, attempts, reportFailure, selections, setActionBusy, settleCompleted]
  );

  const routedAttemptId = route.name === "attempt" ? Number(route.params[0]) : null;

  useEffect(() => {
    if (routedAttemptId === null) return;
    setErrors(current => (current[routedAttemptId] ? { ...current, [routedAttemptId]: "" } : current));
  }, [routedAttemptId]);

  useEffect(() => {
    if (route.name !== "attempt") return;
    const attemptId = Number(route.params[0]);
    if (!session) {
      rememberReturnTo(`#/attempt/${attemptId}`);
      navigate("#/login");
      return;
    }
    if (
      accessReady &&
      Number.isInteger(attemptId) &&
      attemptId > 0 &&
      !attempts[attemptId] &&
      !loading[attemptId] &&
      !errors[attemptId]
    ) {
      void load(attemptId);
    }
  }, [accessReady, attempts, errors, load, loading, route, session]);

  useEffect(() => {
    if (route.name !== "attempt") return undefined;
    const attemptId = Number(route.params[0]);
    const attempt = attempts[attemptId];
    if (!attempt || attempt.completed || completions[attemptId]) return undefined;
    const delay = autoSubmitDelay(attempt.expiresAt);
    if (delay === null) return undefined;
    // After a failure inside the lead there is time for another try, but not for
    // one straight away: the delay is zero by then, and a dead connection would
    // be asked again as fast as it could refuse.
    const wait = failures[attemptId] ? Math.max(delay, SUBMIT_RETRY_MS) : delay;
    const timer = window.setTimeout(() => {
      if (hasExpired(attempt.expiresAt)) void recoverCompletion(attemptId, requestGeneration.current);
      else void complete(attemptId, { confirm: false });
    }, wait);
    return () => window.clearTimeout(timer);
  }, [attempts, complete, completions, failures, recoverCompletion, route]);

  const selection = useMemo((): ReadonlySet<number> => {
    if (route.name !== "attempt") return EMPTY_SELECTION;
    const attemptId = Number(route.params[0]);
    if (!Number.isInteger(attemptId) || attemptId <= 0) return EMPTY_SELECTION;
    return selections[attemptId] ?? readAnswers(attemptId);
  }, [route.name, route.params, selections]);

  // Signing out cancels callbacks but preserves drafts for the same reader.
  // Only an account/API handover below discards their stored answers.
  const cancelPending = useCallback(() => {
    requestGeneration.current += 1;
    requests.current.clear();
    completionRequests.current.clear();
    setLoading({});
    setActionBusy("");
  }, [setActionBusy]);

  // The two in-flight guards are refs, so they are not state this clears by
  // setting state — and they were the two things it left behind. A handover
  // while a request is out kept the outgoing reader's attempt id in `requests`,
  // and the incoming reader's load for the same attempt returned at the guard
  // without asking for anything. Nothing retried it either: the effect's
  // condition had already been satisfied and its dependencies do not change
  // again, and an attempt page offers no retry button — only the way back to
  // the catalogue. The reader sat on a spinner until they reloaded the tab.
  const reset = useCallback(() => {
    // A new generation also rejects an old response after A -> B -> A.
    cancelPending();
    setAttempts({});
    setErrors({});
    setSelections({});
    setCompletions({});
    setFailures({});
    clearStoredAnswers();
  }, [cancelPending]);

  return {
    attempts,
    loading,
    errors,
    completions,
    selection,
    load,
    start,
    toggle,
    complete,
    rememberAttempt,
    cancelPending,
    reset
  };
}
