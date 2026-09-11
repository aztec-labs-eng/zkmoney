import type {
  CloudConsoleEnvironment,
  CloudConsoleErrorCode,
  CloudConsolePage,
  CloudConsoleQuery,
  CloudConsoleRecord,
  CloudConsoleSession,
  CloudConsoleSourceDescriptor,
  CloudConsoleSummary,
} from "@obsidion/core/types"

export type CloudConsoleScope = Readonly<{ environment: string; sourceId: string }>
export type CloudConsoleDetail = CloudConsoleRecord & { kind?: string; [key: string]: unknown }

export class CloudConsoleRequestError extends Error {
  constructor(readonly code: CloudConsoleErrorCode | "invalid_response", readonly status = 0) {
    super(code)
  }
}

const errorCodes = new Set([
  "unauthenticated",
  "forbidden",
  "invalid_query",
  "invalid_cursor",
  "not_found",
  "unavailable",
  "query_timeout",
  "internal_error",
])

export function cloudConsoleQueryKey(
  scope: CloudConsoleScope,
  operation: string,
  query: CloudConsoleQuery | string = {},
) {
  const value =
    typeof query === "string"
      ? query
      : Object.entries(query)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify([scope.environment, scope.sourceId, operation, value])
}

export function cloudConsoleRecordKey(
  record: Pick<CloudConsoleRecord, "environment" | "sourceId" | "id">,
) {
  return JSON.stringify([record.environment, record.sourceId, record.id])
}

export class CloudConsoleClient {
  constructor(
    private readonly options: {
      fetch?: typeof fetch
      csrfToken?: string
      onSessionExpired?: () => void
    } = {},
  ) {}

  private async request<T>(path: string, signal: AbortSignal, body?: unknown): Promise<T> {
    let response: Response
    try {
      response = await (this.options.fetch ?? fetch)(path, {
        method: body === undefined ? "GET" : "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal,
        headers:
          body === undefined
            ? {}
            : { "Content-Type": "application/json", "X-CSRF-Token": this.options.csrfToken ?? "" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw new CloudConsoleRequestError("unavailable")
    }
    if (!response.ok) {
      const result = await response.json().catch(() => null)
      const code =
        response.status === 401
          ? "unauthenticated"
          : errorCodes.has(result?.error)
          ? result.error
          : "internal_error"
      if (code === "unauthenticated" && !signal.aborted) this.options.onSessionExpired?.()
      throw new CloudConsoleRequestError(code, response.status)
    }
    if (response.status === 204) return undefined as T
    try {
      return (await response.json()) as T
    } catch {
      throw new CloudConsoleRequestError("invalid_response")
    }
  }

  session(signal: AbortSignal) {
    return this.request<CloudConsoleSession>("/api/v1/session", signal)
  }
  environments(signal: AbortSignal) {
    return this.request<CloudConsoleEnvironment[]>("/api/v1/environments", signal)
  }
  sources(environment: string, signal: AbortSignal) {
    return this.request<CloudConsoleSourceDescriptor[]>(
      `/api/v1/environments/${encodeURIComponent(environment)}/sources`,
      signal,
    )
  }
  logout(signal: AbortSignal) {
    return this.request<void>("/auth/logout", signal, {})
  }

  private path(scope: CloudConsoleScope) {
    return `/api/v1/environments/${encodeURIComponent(
      scope.environment,
    )}/sources/${encodeURIComponent(scope.sourceId)}`
  }
  private assertScope(
    scope: CloudConsoleScope,
    record: Pick<CloudConsoleRecord, "environment" | "sourceId">,
  ) {
    if (!record || record.environment !== scope.environment || record.sourceId !== scope.sourceId) {
      throw new CloudConsoleRequestError("invalid_response")
    }
  }
  async list(scope: CloudConsoleScope, query: CloudConsoleQuery, signal: AbortSignal) {
    scope = { ...scope }
    query = { ...query }
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && key !== "search") params.set(key, String(value))
    }
    const page = query.search
      ? await this.request<CloudConsolePage>(`${this.path(scope)}/search`, signal, query)
      : await this.request<CloudConsolePage>(`${this.path(scope)}/records?${params}`, signal)
    if (!page || !Array.isArray(page.items)) throw new CloudConsoleRequestError("invalid_response")
    page.items.forEach((record) => this.assertScope(scope, record))
    if (query.asOf && page.asOf !== query.asOf)
      throw new CloudConsoleRequestError("invalid_response")
    return page
  }
  async summary(scope: CloudConsoleScope, query: CloudConsoleQuery, signal: AbortSignal) {
    scope = { ...scope }
    query = { ...query }
    const summary = await this.request<CloudConsoleSummary>(
      `${this.path(scope)}/summary`,
      signal,
      query,
    )
    this.assertScope(scope, summary)
    if (query.asOf && summary.asOf !== query.asOf)
      throw new CloudConsoleRequestError("invalid_response")
    return summary
  }
  async detail(scope: CloudConsoleScope, id: string, signal: AbortSignal) {
    scope = { ...scope }
    const detail = await this.request<CloudConsoleDetail>(
      `${this.path(scope)}/records/${encodeURIComponent(id)}`,
      signal,
    )
    this.assertScope(scope, detail)
    if (detail.id !== id) throw new CloudConsoleRequestError("invalid_response")
    return detail
  }
}
