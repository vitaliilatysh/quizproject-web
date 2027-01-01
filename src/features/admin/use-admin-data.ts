import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from "react";
import { ApiError, type AdminApi } from "../../api.js";
import { friendlyError } from "../../app/errors.js";
import { navigate } from "../../app/navigation.js";
import { rememberReturnTo, type Session } from "../../session.js";
import {
  ADMIN_INVALIDATES,
  ADMIN_PARTS,
  type AdminData,
  type AdminPart,
  type ExecuteAdmin,
  type ResultRange
} from "./contracts.js";

const PAGE_SIZE = 20;
type HandleAuthError = (error: unknown, returnTo: string) => boolean;
type ToastMessage = (message: string, tone?: string) => void;

interface AdminDataOptions {
  api: AdminApi;
  session: Session | null;
  accessReady: boolean;
  routeName: string;
  activeAccount: RefObject<string | null>;
  handleAuthError: HandleAuthError;
  setActionBusy: Dispatch<SetStateAction<string>>;
  toast: ToastMessage;
  onCatalogueChange: () => void;
}

export function useAdminData({
  api,
  session,
  accessReady,
  routeName,
  activeAccount,
  handleAuthError,
  setActionBusy,
  toast,
  onCatalogueChange
}: AdminDataOptions) {
  const [data, setData] = useState<AdminData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [resultsError, setResultsError] = useState("");
  const [quizzesPage, setQuizzesPage] = useState(0);
  const [loadedQuizzesPage, setLoadedQuizzesPage] = useState<number | null>(null);
  const currentQuizzesPage = useRef(quizzesPage);
  currentQuizzesPage.current = quizzesPage;
  const [usersPage, setUsersPage] = useState(0);
  const [resultsPage, setResultsPage] = useState(0);
  const [resultRange, setResultRange] = useState<ResultRange>({ from: "", to: "" });
  const resultsQuery = JSON.stringify([resultRange.from, resultRange.to, resultsPage]);
  const currentResultsQuery = useRef(resultsQuery);
  currentResultsQuery.current = resultsQuery;
  const [loadedResultsQuery, setLoadedResultsQuery] = useState<string | null>(null);
  const requestInFlight = useRef(false);
  const readFinished = useRef(Promise.resolve());
  const requestGeneration = useRef(0);
  const sessionGeneration = useRef(0);
  // What a partial load merges into. State would be the value captured when the
  // call was made; a write's answers have to land on whatever is on screen when
  // they arrive.
  const dataRef = useRef<AdminData | null>(null);
  dataRef.current = data;

  const changeResultRange = useCallback((patch: Partial<ResultRange>): void => {
    setResultsPage(0);
    setResultRange(current => ({ ...current, ...patch }));
  }, []);

  /**
   * Loads the panel, or only the parts a write can have changed.
   *
   * With no argument it fetches the panel's collections. Result range/page
   * changes fetch results alone; writes ask for their affected parts and merge
   * the answers in, which is what a mutation does. Every action used to cost the
   * whole fan-out — measured before this, one added subject cost six requests,
   * among them the users page and the date-filtered results query, neither of
   * which the administrator was looking at.
   *
   * A partial load needs something to merge into, so with nothing on screen it
   * widens to everything rather than assembling a half-built panel. Read
   * through a ref, because what to merge into is whatever is current at the
   * moment the answers arrive, not what was current when the call was made.
   */
  const load = useCallback(
    async (parts?: readonly AdminPart[]): Promise<void> => {
      if (!session || requestInFlight.current) return;
      const requestedBy = session.username;
      const generation = requestGeneration.current;
      const whole = parts === undefined || dataRef.current === null;
      const wanted = whole ? new Set(ADMIN_PARTS) : new Set(parts);
      const invalidRange = Boolean(
        resultRange.from && resultRange.to && Date.parse(resultRange.from) > Date.parse(resultRange.to)
      );
      requestInFlight.current = true;
      let finishRead!: () => void;
      readFinished.current = new Promise<void>(resolve => {
        finishRead = resolve;
      });
      setLoading(true);
      setError("");
      if (wanted.has("results")) setResultsError("");
      try {
        const [subjects, levels, quizzes, users, results] = await Promise.all([
          wanted.has("subjects") ? api.adminSubjects() : undefined,
          // Reference data the API offers no way to change, so it is read when
          // the panel is assembled and never again by a write.
          whole ? api.adminLevels() : undefined,
          wanted.has("quizzes") ? api.adminQuizzes({ page: quizzesPage, size: PAGE_SIZE }) : undefined,
          wanted.has("users") ? api.adminUsers({ page: usersPage, size: PAGE_SIZE }) : undefined,
          wanted.has("results") && !invalidRange
            ? api
                .adminResults({
                  from: resultRange.from || undefined,
                  to: resultRange.to || undefined,
                  page: resultsPage,
                  size: PAGE_SIZE
                })
                .then(
                  value => ({ value }),
                  (reason: unknown) => ({ reason })
                )
            : undefined
        ]);
        if (activeAccount.current !== requestedBy || requestGeneration.current !== generation) return;
        if (results && "reason" in results && handleAuthError(results.reason, "#/admin")) return;
        const acceptResults = wanted.has("results") && currentResultsQuery.current === resultsQuery;
        const loadedResults = acceptResults && results && "value" in results ? results.value : undefined;
        if (acceptResults) {
          setLoadedResultsQuery(resultsQuery);
          setResultsError(
            invalidRange
              ? "Дата «Від» має бути не пізніше дати «До»."
              : results && "reason" in results
                ? friendlyError(results.reason)
                : ""
          );
        }
        const loadedQuizzes = currentQuizzesPage.current === quizzesPage ? quizzes : undefined;
        if (loadedQuizzes) {
          setLoadedQuizzesPage(quizzesPage);
          const lastPage = Math.max(0, (loadedQuizzes.page?.totalPages ?? 1) - 1);
          if (quizzesPage > lastPage) setQuizzesPage(lastPage);
        }
        const held = dataRef.current;
        setData({
          subjects: subjects ?? held?.subjects ?? [],
          levels: levels ?? held?.levels ?? [],
          quizzes: loadedQuizzes ? loadedQuizzes.items : (held?.quizzes ?? []),
          quizzesPage: loadedQuizzes ? loadedQuizzes.page : (held?.quizzesPage ?? null),
          users: users ? users.items : (held?.users ?? []),
          usersPage: users ? users.page : (held?.usersPage ?? null),
          results: loadedResults ? loadedResults.items : (held?.results ?? []),
          resultsPage: loadedResults ? loadedResults.page : (held?.resultsPage ?? null)
        });
      } catch (reason) {
        if (activeAccount.current !== requestedBy || requestGeneration.current !== generation) return;
        if (handleAuthError(reason, "#/admin")) return;
        setError(
          reason instanceof ApiError && reason.status === 403
            ? "Для цієї сторінки потрібна роль адміністратора."
            : friendlyError(reason)
        );
      } finally {
        finishRead();
        if (requestGeneration.current === generation) {
          requestInFlight.current = false;
          setLoading(false);
        }
      }
    },
    [
      activeAccount,
      api,
      handleAuthError,
      quizzesPage,
      resultRange.from,
      resultRange.to,
      resultsPage,
      resultsQuery,
      session,
      usersPage
    ]
  );

  const latestLoad = useRef(load);
  latestLoad.current = load;

  const invalidate = useCallback(() => {
    requestGeneration.current += 1;
    requestInFlight.current = false;
    dataRef.current = null;
    setData(null);
    setLoading(false);
    setError("");
    setResultsError("");
    setLoadedResultsQuery(null);
    setLoadedQuizzesPage(null);
  }, []);

  useEffect(() => {
    invalidate();
  }, [invalidate, usersPage]);

  useEffect(() => {
    if (
      routeName === "admin" &&
      accessReady &&
      data !== null &&
      !loading &&
      !error &&
      loadedQuizzesPage !== quizzesPage
    ) {
      void load(["quizzes"]);
    }
  }, [accessReady, data, error, load, loadedQuizzesPage, loading, quizzesPage, routeName]);

  useEffect(() => {
    // A range change while a mutation reloads must not discard that mutation's
    // other collections. Finish it, reject its obsolete results, then read the
    // newest range. A recorded error waits for an explicit retry or correction.
    if (
      routeName === "admin" &&
      accessReady &&
      data !== null &&
      !loading &&
      loadedResultsQuery !== resultsQuery
    ) {
      void load(["results"]);
    }
  }, [accessReady, data, load, loadedResultsQuery, loading, resultsQuery, routeName]);

  useEffect(() => {
    if (routeName !== "admin") return;
    if (!session) {
      rememberReturnTo("#/admin");
      navigate("#/login");
    } else if (accessReady && data === null && !loading && !error) {
      void load();
    }
  }, [accessReady, data, error, load, loading, routeName, session]);

  const execute = useCallback(
    async <T>(key: string, operation: () => Promise<T>, successMessage: string): Promise<T | null> => {
      const generation = sessionGeneration.current;
      setActionBusy(`admin-${key}`);
      try {
        const result = await operation();
        if (sessionGeneration.current !== generation) return null;
        // The key already says which action ran, so it can say what the action
        // reaches. An unmapped key refetches the panel, which is the answer for
        // an action whose reach nobody has established yet.
        const parts = ADMIN_INVALIDATES[key] ?? ADMIN_PARTS;
        if (parts.includes("quizzes")) onCatalogueChange();
        // Keep the refresh queued when an independently started result read is
        // pending. Use the newest loader if paging or the range changed meanwhile.
        while (requestInFlight.current) {
          await readFinished.current;
          if (sessionGeneration.current !== generation) return null;
        }
        await latestLoad.current(parts);
        if (sessionGeneration.current !== generation) return null;
        toast(successMessage);
        return result;
      } catch (reason) {
        if (sessionGeneration.current !== generation) return null;
        if (!handleAuthError(reason, "#/admin")) toast(friendlyError(reason), "error");
        return null;
      } finally {
        if (sessionGeneration.current === generation) setActionBusy("");
      }
    },
    [handleAuthError, onCatalogueChange, setActionBusy, toast]
  ) satisfies ExecuteAdmin;

  const reset = useCallback(() => {
    sessionGeneration.current += 1;
    invalidate();
    setActionBusy("");
    setQuizzesPage(0);
    setUsersPage(0);
    setResultsPage(0);
    setResultRange({ from: "", to: "" });
  }, [invalidate, setActionBusy]);

  return {
    data,
    loading,
    error,
    resultsError,
    resultRange,
    setQuizzesPage,
    setUsersPage,
    setResultsPage,
    changeResultRange,
    load,
    execute,
    invalidate,
    reset
  };
}
