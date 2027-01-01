import { type ApiCore, type PagingOptions, queryOf, toInstant, withPaging } from "./core.js";
import type {
  AdminQuestion,
  AdminQuiz,
  AdminResult,
  AdminStatus,
  AdminUser,
  Level,
  Paged,
  QuestionRequest,
  QuizRequest,
  Subject
} from "../types.js";

/** Everything gated behind the administrator role: subjects, quizzes, questions, users and results. */
export class AdminApi {
  constructor(private readonly core: ApiCore) {}

  /** Every admin route is authenticated and lives under one prefix. */
  private call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    return this.core.request<T>(`/api/v1/admin${path}`, {
      method,
      authenticated: true,
      ...(body === undefined ? {} : { body })
    });
  }

  adminStatus(): Promise<AdminStatus> {
    return this.call("/status");
  }

  adminSubjects(): Promise<Subject[]> {
    return this.call("/subjects");
  }

  createSubject(name: string): Promise<Subject> {
    return this.call("/subjects", "POST", { name });
  }

  updateSubject(id: number | string, name: string): Promise<Subject> {
    return this.call(`/subjects/${Number(id)}`, "PUT", { name });
  }

  deleteSubject(id: number | string): Promise<void> {
    return this.call(`/subjects/${Number(id)}`, "DELETE");
  }

  adminLevels(): Promise<Level[]> {
    return this.call("/levels");
  }

  adminQuizzes({ page, size }: PagingOptions = {}): Promise<Paged<AdminQuiz>> {
    const query = queryOf(withPaging(new URLSearchParams(), { page, size }));
    return this.core.requestPaged<AdminQuiz>(`/api/v1/admin/quizzes${query}`, { authenticated: true });
  }

  createQuiz(quiz: QuizRequest): Promise<AdminQuiz> {
    return this.call("/quizzes", "POST", quiz);
  }

  updateQuiz(id: number | string, quiz: QuizRequest): Promise<AdminQuiz> {
    return this.call(`/quizzes/${Number(id)}`, "PUT", quiz);
  }

  deleteQuiz(id: number | string): Promise<void> {
    return this.call(`/quizzes/${Number(id)}`, "DELETE");
  }

  adminQuestions(quizId: number | string): Promise<AdminQuestion[]> {
    return this.call(`/quizzes/${Number(quizId)}/questions`);
  }

  createQuestion(quizId: number | string, question: QuestionRequest): Promise<AdminQuestion> {
    return this.call(`/quizzes/${Number(quizId)}/questions`, "POST", question);
  }

  updateQuestion(id: number | string, question: QuestionRequest): Promise<AdminQuestion> {
    return this.call(`/questions/${Number(id)}`, "PUT", question);
  }

  deleteQuestion(id: number | string): Promise<void> {
    return this.call(`/questions/${Number(id)}`, "DELETE");
  }

  adminUsers({ page, size }: PagingOptions = {}): Promise<Paged<AdminUser>> {
    const query = queryOf(withPaging(new URLSearchParams(), { page, size }));
    return this.core.requestPaged<AdminUser>(`/api/v1/admin/users${query}`, {
      authenticated: true
    });
  }

  updateUserStatus(id: number | string, status: string): Promise<AdminUser> {
    return this.call(`/users/${Number(id)}/status`, "PATCH", { status });
  }

  adminResults({
    from,
    to,
    page,
    size
  }: {
    from?: string | undefined;
    to?: string | undefined;
  } & PagingOptions = {}): Promise<Paged<AdminResult>> {
    const params = new URLSearchParams();
    const fromInstant = toInstant(from);
    const toInstantValue = toInstant(to);
    if (fromInstant) params.set("from", fromInstant);
    if (toInstantValue) params.set("to", toInstantValue);
    withPaging(params, { page, size });
    return this.core.requestPaged<AdminResult>(`/api/v1/admin/results${queryOf(params)}`, {
      authenticated: true
    });
  }
}
