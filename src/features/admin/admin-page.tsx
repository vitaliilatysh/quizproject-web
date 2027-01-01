import { useEffect, useState, type SubmitEvent, type ReactNode } from "react";
import { Field } from "../../components/form-controls.js";
import { LoadingPage } from "../../components/loading-page.js";
import type { AdminApi } from "../../api.js";
import { Pager } from "../../components/pager.js";
import type {
  AdminQuestion,
  AdminQuiz,
  AdminUser,
  QuestionRequest,
  QuizRequest,
  Subject
} from "../../types.js";
import { difficultyLabel, formatDate } from "../../utils.js";
import type { AdminData, ExecuteAdmin, ResultRange } from "./contracts.js";

// `key` is React's list identity and survives editing the text; `id` is the
// stored row the API is to write this back to, and is null for an option that
// has never been saved. They are separate because a draft needs a key before it
// has an id, and the key must not change when the id arrives.
interface AnswerDraft {
  key: string;
  id: number | null;
  text: string;
  correct: boolean;
}
interface QuizDraft {
  id: number | null;
  name: string;
  subjectId: string;
  levelId: string;
  timeToPassMinutes: number | string;
}
interface QuestionDraft {
  id: number | null;
  text: string;
  answers: AnswerDraft[];
}
let nextAnswerKey = 0;
const blankAnswers = (): AnswerDraft[] =>
  Array.from({ length: 4 }, () => ({
    key: `draft-${++nextAnswerKey}`,
    id: null,
    text: "",
    correct: false
  }));

interface AdminSectionProps {
  eyebrow: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}

function AdminSection({ eyebrow, title, action, children }: Readonly<AdminSectionProps>) {
  return (
    <section className="admin-card">
      <div className="admin-card__head">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h2>{title}</h2>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export interface AdminPageProps {
  data: AdminData | null;
  loading: boolean;
  error: string;
  resultsError?: string;
  busy: string;
  api: AdminApi;
  resultRange: ResultRange;
  onResultRangeChange: (patch: Partial<ResultRange>) => void;
  onQuizzesPageChange: (page: number) => void;
  onUsersPageChange: (page: number) => void;
  onResultsPageChange: (page: number) => void;
  onRetry: () => void;
  onResultsRetry?: () => void;
  onExecute: ExecuteAdmin;
  questions: AdminQuestion[];
  questionLoading: boolean;
  questionError: string;
  loadQuestions: (quizId: string) => Promise<void>;
}

export function AdminPage({
  data,
  loading,
  error,
  resultsError = "",
  busy,
  api,
  resultRange,
  onResultRangeChange,
  onQuizzesPageChange,
  onUsersPageChange,
  onResultsPageChange,
  onRetry,
  onResultsRetry = onRetry,
  onExecute,
  questions,
  questionLoading,
  questionError,
  loadQuestions
}: Readonly<AdminPageProps>) {
  const [subjectName, setSubjectName] = useState("");
  const [quizDraft, setQuizDraft] = useState<QuizDraft>({
    id: null,
    name: "",
    subjectId: "",
    levelId: "",
    timeToPassMinutes: 10
  });
  const [selectedQuizId, setSelectedQuizId] = useState("");
  const [questionDraft, setQuestionDraft] = useState<QuestionDraft>(() => ({
    id: null,
    text: "",
    answers: blankAnswers()
  }));
  const working = busy.startsWith("admin-");

  useEffect(() => {
    if (!data) return;
    setQuizDraft(current => ({
      ...current,
      subjectId: current.subjectId || String(data.subjects[0]?.id || ""),
      levelId: current.levelId || String(data.levels[0]?.id || "")
    }));
    setSelectedQuizId(current =>
      data.quizzes.some(quiz => String(quiz.id) === current) ? current : String(data.quizzes[0]?.id || "")
    );
  }, [data]);

  useEffect(() => {
    setQuestionDraft({ id: null, text: "", answers: blankAnswers() });
  }, [selectedQuizId]);

  useEffect(() => {
    void loadQuestions(selectedQuizId);
  }, [loadQuestions, selectedQuizId]);

  if (loading && !data) {
    return <LoadingPage eyebrow="Адміністрування" title="Готуємо панель…" />;
  }
  if (error || !data) {
    return (
      <section className="section-pad content-page">
        <p className="eyebrow">Адміністрування</p>
        <h1>Панель недоступна</h1>
        <div className="empty-state">
          <p>{error || "Не вдалося отримати дані."}</p>
          <button className="button button--dark" type="button" onClick={onRetry}>
            Повторити
          </button>
        </div>
      </section>
    );
  }

  const createSubject = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const result = await onExecute("subject-create", () => api.createSubject(subjectName), "Предмет додано.");
    if (result) setSubjectName("");
  };
  const renameSubject = async (subject: Subject): Promise<void> => {
    const name = window.prompt("Нова назва предмета", subject.name);
    if (!name?.trim() || name.trim() === subject.name) return;
    await onExecute(
      "subject-update",
      () => api.updateSubject(subject.id, name.trim()),
      "Назву предмета оновлено."
    );
  };
  const deleteSubject = async (subject: Subject): Promise<void> => {
    if (!window.confirm(`Видалити предмет «${subject.name}»?`)) return;
    await onExecute("subject-delete", () => api.deleteSubject(subject.id), "Предмет видалено.");
  };
  const submitQuiz = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const payload: QuizRequest = {
      name: quizDraft.name.trim(),
      subjectId: Number(quizDraft.subjectId),
      levelId: Number(quizDraft.levelId),
      timeToPassMinutes: Number(quizDraft.timeToPassMinutes)
    };
    const draftId = quizDraft.id;
    const operation =
      draftId !== null ? () => api.updateQuiz(draftId, payload) : () => api.createQuiz(payload);
    const result = await onExecute(
      "quiz-save",
      operation,
      draftId !== null ? "Тест оновлено." : "Тест створено."
    );
    if (result && draftId === null) {
      onQuizzesPageChange(
        Math.floor((data.quizzesPage?.totalCount ?? data.quizzes.length) / (data.quizzesPage?.size || 20))
      );
    }
    if (result)
      setQuizDraft({
        id: null,
        name: "",
        subjectId: String(data.subjects[0]?.id || ""),
        levelId: String(data.levels[0]?.id || ""),
        timeToPassMinutes: 10
      });
  };
  const editQuiz = (quiz: AdminQuiz): void =>
    setQuizDraft({
      id: quiz.id,
      name: quiz.name,
      subjectId: String(quiz.subjectId),
      levelId: String(quiz.levelId),
      timeToPassMinutes: quiz.timeToPassMinutes
    });
  const deleteQuiz = async (quiz: AdminQuiz): Promise<void> => {
    if (!window.confirm(`Архівувати тест «${quiz.name}»? Розпочаті спроби та результати збережуться.`))
      return;
    const result = await onExecute("quiz-delete", () => api.deleteQuiz(quiz.id), "Тест архівовано.");
    if (result !== null && String(quiz.id) === selectedQuizId) setSelectedQuizId("");
  };
  const changeAnswer = <K extends "text" | "correct">(key: string, field: K, value: AnswerDraft[K]): void =>
    setQuestionDraft(current => ({
      ...current,
      answers: current.answers.map(answer => (answer.key === key ? { ...answer, [field]: value } : answer))
    }));
  const submitQuestion = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    // Every option names its row, or none does: the API refuses a mixture, and
    // rightly — a request that names some rows and not others has not said what
    // it wants. A question being edited has an id for all four; a new one has
    // none. `id` is spread in rather than set to undefined because
    // exactOptionalPropertyTypes tells those two apart.
    const payload: QuestionRequest = {
      text: questionDraft.text.trim(),
      answers: questionDraft.answers.map(answer => ({
        ...(answer.id === null ? {} : { id: answer.id }),
        text: answer.text.trim(),
        correct: answer.correct
      }))
    };
    const draftId = questionDraft.id;
    const operation =
      draftId !== null
        ? () => api.updateQuestion(draftId, payload)
        : () => api.createQuestion(selectedQuizId, payload);
    const result = await onExecute(
      "question-save",
      operation,
      draftId !== null ? "Запитання оновлено." : "Запитання додано."
    );
    if (result) {
      setQuestionDraft({ id: null, text: "", answers: blankAnswers() });
      await loadQuestions(selectedQuizId);
    }
  };
  const editQuestion = (question: AdminQuestion): void =>
    setQuestionDraft({
      id: question.id,
      text: question.text,
      answers: question.answers.map(answer => ({
        key: `answer-${answer.id}`,
        id: answer.id,
        text: answer.text,
        correct: answer.correct
      }))
    });
  const deleteQuestion = async (question: AdminQuestion): Promise<void> => {
    if (!window.confirm(`Видалити запитання «${question.text}»?`)) return;
    const result = await onExecute(
      "question-delete",
      () => api.deleteQuestion(question.id),
      "Запитання видалено."
    );
    if (result !== null) await loadQuestions(selectedQuizId);
  };
  const changeUserStatus = async (user: AdminUser): Promise<void> => {
    const nextStatus = user.status.toLowerCase() === "active" ? "blocked" : "active";
    if (nextStatus === "blocked" && !window.confirm(`Заблокувати користувача ${user.username}?`)) return;
    await onExecute(
      "user-status",
      () => api.updateUserStatus(user.id, nextStatus),
      nextStatus === "active" ? "Користувача активовано." : "Користувача заблоковано."
    );
  };

  return (
    <>
      <section className="page-hero section-pad admin-hero">
        <p className="eyebrow">Керування платформою</p>
        <h1>Адміністрування</h1>
        <p>Предмети, тести, запитання та облікові записи в одному місці.</p>
      </section>
      <section className="section-pad admin-dashboard">
        <div className="admin-stats">
          <div>
            <span>Предмети</span>
            <strong>{data.subjects.length}</strong>
          </div>
          <div>
            <span>Тести</span>
            <strong>{data.quizzesPage?.totalCount ?? data.quizzes.length}</strong>
          </div>
          <div>
            <span>Користувачі</span>
            <strong>{data.usersPage?.totalCount ?? data.users.length}</strong>
          </div>
          <div>
            <span>Результати</span>
            <strong>{data.resultsPage?.totalCount ?? data.results.length}</strong>
          </div>
        </div>

        <AdminSection eyebrow="Каталог" title="Предмети">
          <form className="admin-inline-form" onSubmit={createSubject}>
            <Field
              label="Назва нового предмета"
              labelClassName="sr-only"
              required
              maxLength={25}
              value={subjectName}
              onChange={event => setSubjectName(event.target.value)}
              placeholder="Новий предмет"
            />
            <button className="button button--dark" type="submit" disabled={working}>
              Додати
            </button>
          </form>
          <div className="admin-list">
            {data.subjects.map(subject => (
              <div className="admin-list__row" key={subject.id}>
                <div>
                  <span className="admin-id">#{subject.id}</span>
                  <strong>{subject.name}</strong>
                </div>
                <div className="button-row">
                  <button
                    className="button button--ghost button--small"
                    type="button"
                    disabled={working}
                    onClick={() => void renameSubject(subject)}
                  >
                    Перейменувати
                  </button>
                  <button
                    className="button button--danger button--small"
                    type="button"
                    disabled={working}
                    onClick={() => void deleteSubject(subject)}
                  >
                    Видалити
                  </button>
                </div>
              </div>
            ))}
          </div>
        </AdminSection>

        <AdminSection eyebrow="Контент" title="Тести">
          <form className="admin-grid-form" onSubmit={submitQuiz}>
            <Field
              label="Назва"
              required
              maxLength={50}
              value={quizDraft.name}
              onChange={event => setQuizDraft({ ...quizDraft, name: event.target.value })}
            />
            <label>
              <span>Предмет</span>
              <select
                required
                value={quizDraft.subjectId}
                onChange={event => setQuizDraft({ ...quizDraft, subjectId: event.target.value })}
              >
                {data.subjects.map(subject => (
                  <option key={subject.id} value={subject.id}>
                    {subject.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Складність</span>
              <select
                required
                value={quizDraft.levelId}
                onChange={event => setQuizDraft({ ...quizDraft, levelId: event.target.value })}
              >
                {data.levels.map(level => (
                  <option key={level.id} value={level.id}>
                    {difficultyLabel(level.name)}
                  </option>
                ))}
              </select>
            </label>
            <Field
              label="Хвилин"
              required
              min="1"
              max="1440"
              type="number"
              value={quizDraft.timeToPassMinutes}
              onChange={event => setQuizDraft({ ...quizDraft, timeToPassMinutes: event.target.value })}
            />
            <div className="button-row">
              <button className="button button--dark" type="submit" disabled={working}>
                {quizDraft.id ? "Зберегти" : "Створити тест"}
              </button>
              {quizDraft.id && (
                <button
                  className="button button--ghost"
                  type="button"
                  onClick={() =>
                    setQuizDraft({
                      id: null,
                      name: "",
                      subjectId: String(data.subjects[0]?.id || ""),
                      levelId: String(data.levels[0]?.id || ""),
                      timeToPassMinutes: 10
                    })
                  }
                >
                  Скасувати
                </button>
              )}
            </div>
          </form>
          <div className="admin-table">
            <div className="admin-table__head">
              <span>Тест</span>
              <span>Параметри</span>
              <span>Дії</span>
            </div>
            {data.quizzes.map(quiz => (
              <div className="admin-table__row" key={quiz.id}>
                <div>
                  <strong>{quiz.name}</strong>
                  <small>{quiz.subject}</small>
                </div>
                <span>
                  {difficultyLabel(quiz.complexity)} · {quiz.timeToPassMinutes} хв · {quiz.totalQuestions}{" "}
                  зап.
                </span>
                <div className="button-row">
                  <button
                    className="button button--ghost button--small"
                    type="button"
                    disabled={working}
                    onClick={() => editQuiz(quiz)}
                  >
                    Редагувати
                  </button>
                  <button
                    className="button button--danger button--small"
                    type="button"
                    disabled={working}
                    onClick={() => void deleteQuiz(quiz)}
                  >
                    Архівувати
                  </button>
                </div>
              </div>
            ))}
          </div>
          <Pager
            meta={data.quizzesPage}
            onChange={onQuizzesPageChange}
            busy={working || loading}
            label="Тести"
          />
        </AdminSection>

        <AdminSection
          eyebrow="Редактор"
          title="Запитання"
          action={
            <select
              className="admin-quiz-select"
              aria-label="Тест, запитання якого редагуються"
              value={selectedQuizId}
              onChange={event => {
                setSelectedQuizId(event.target.value);
                setQuestionDraft({ id: null, text: "", answers: blankAnswers() });
              }}
            >
              {data.quizzes.map(quiz => (
                <option key={quiz.id} value={quiz.id}>
                  {quiz.name}
                </option>
              ))}
            </select>
          }
        >
          <p className="admin-empty">Оберіть тест із поточної сторінки списку «Тести».</p>
          {!selectedQuizId ? (
            <div className="empty-state">
              <p>Спочатку створіть тест.</p>
            </div>
          ) : (
            <>
              <form className="admin-question-form" onSubmit={submitQuestion}>
                <label>
                  <span>Текст запитання</span>
                  <textarea
                    required
                    maxLength={250}
                    value={questionDraft.text}
                    onChange={event => setQuestionDraft({ ...questionDraft, text: event.target.value })}
                  />
                </label>
                <div className="admin-answer-grid">
                  {questionDraft.answers.map((answer, index) => (
                    <label key={answer.key}>
                      <span>Варіант {index + 1}</span>
                      <input
                        required
                        maxLength={50}
                        value={answer.text}
                        onChange={event => changeAnswer(answer.key, "text", event.target.value)}
                      />
                      <span className="admin-check">
                        <input
                          type="checkbox"
                          checked={answer.correct}
                          onChange={event => changeAnswer(answer.key, "correct", event.target.checked)}
                        />{" "}
                        Правильна відповідь
                      </span>
                    </label>
                  ))}
                </div>
                <div className="button-row">
                  <button className="button button--dark" type="submit" disabled={working}>
                    {questionDraft.id ? "Зберегти запитання" : "Додати запитання"}
                  </button>
                  {questionDraft.id && (
                    <button
                      className="button button--ghost"
                      type="button"
                      onClick={() => setQuestionDraft({ id: null, text: "", answers: blankAnswers() })}
                    >
                      Скасувати
                    </button>
                  )}
                </div>
              </form>
              {questionError && <div className="alert alert--error">{questionError}</div>}
              {questionLoading ? (
                <p>Завантаження запитань…</p>
              ) : (
                <div className="admin-question-list">
                  {questions.map((question, index) => (
                    <article key={question.id}>
                      <div>
                        <span>{String(index + 1).padStart(2, "0")}</span>
                        <strong>{question.text}</strong>
                      </div>
                      <ol>
                        {question.answers.map(answer => (
                          <li className={answer.correct ? "is-correct" : ""} key={answer.id}>
                            {answer.text}
                            {answer.correct && " ✓"}
                          </li>
                        ))}
                      </ol>
                      <div className="button-row">
                        <button
                          className="button button--ghost button--small"
                          type="button"
                          onClick={() => editQuestion(question)}
                        >
                          Редагувати
                        </button>
                        <button
                          className="button button--danger button--small"
                          type="button"
                          onClick={() => void deleteQuestion(question)}
                        >
                          Видалити
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </>
          )}
        </AdminSection>

        <AdminSection eyebrow="Доступ" title="Користувачі">
          <div className="admin-table">
            <div className="admin-table__head">
              <span>Користувач</span>
              <span>Роль і статус</span>
              <span>Дія</span>
            </div>
            {data.users.map(user => (
              <div className="admin-table__row" key={user.id}>
                <div>
                  <strong>{user.username}</strong>
                  <small>#{user.id}</small>
                </div>
                <span>
                  {user.role} ·{" "}
                  <b className={`status-dot status-dot--${user.status.toLowerCase()}`}>{user.status}</b>
                </span>
                <button
                  className="button button--ghost button--small"
                  type="button"
                  disabled={working}
                  onClick={() => void changeUserStatus(user)}
                >
                  {user.status.toLowerCase() === "active" ? "Заблокувати" : "Активувати"}
                </button>
              </div>
            ))}
          </div>
          <Pager
            meta={data.usersPage}
            onChange={onUsersPageChange}
            busy={working || loading}
            label="Користувачі"
          />
        </AdminSection>

        <AdminSection
          eyebrow="Аналітика"
          title="Усі результати"
          action={
            <div className="admin-date-filter">
              <label>
                Від
                <input
                  type="datetime-local"
                  value={resultRange.from}
                  onChange={event => onResultRangeChange({ from: event.target.value })}
                />
              </label>
              <label>
                До
                <input
                  type="datetime-local"
                  value={resultRange.to}
                  onChange={event => onResultRangeChange({ to: event.target.value })}
                />
              </label>
            </div>
          }
        >
          {resultsError && (
            <div role="alert" className="admin-empty">
              <p>{resultsError}</p>
              <button type="button" className="button button--ghost button--small" onClick={onResultsRetry}>
                Повторити
              </button>
            </div>
          )}
          {!resultsError && (
            <div className="admin-table">
              <div className="admin-table__head">
                <span>Користувач і тест</span>
                <span>Дата</span>
                <span>Результат</span>
              </div>
              {data.results.map(result => (
                <div className="admin-table__row" key={result.attemptId}>
                  <div>
                    <strong>{result.username}</strong>
                    <small>
                      {result.quizName} · спроба #{result.attemptId}
                    </small>
                  </div>
                  <span>{formatDate(result.completedAt)}</span>
                  <strong>{result.score}%</strong>
                </div>
              ))}
            </div>
          )}
          {!resultsError && (
            <Pager
              meta={data.resultsPage}
              onChange={onResultsPageChange}
              busy={working || loading}
              label="Результати"
            />
          )}
          {!resultsError && !data.results.length && (
            <p className="admin-empty">У вибраному діапазоні результатів немає.</p>
          )}
        </AdminSection>
      </section>
    </>
  );
}
