export type CloudConsoleFilter =
  | "from"
  | "to"
  | "platform"
  | "appVersion"
  | "context"
  | "reportId"
  | "search"

export interface CloudConsoleSourceDescriptor {
  id: string
  label: string
  kind: string
  filters: CloudConsoleFilter[]
  capabilities: { list: boolean; get: boolean; summarize: boolean; search: boolean }
}

export interface CloudConsoleEnvironment {
  id: string
  label: string
  availability: "ready" | "unavailable" | "disabled"
  sources: CloudConsoleSourceDescriptor[]
}

export interface CloudConsoleQuery {
  from?: string
  to?: string
  platform?: string
  appVersion?: string
  context?: string
  reportId?: string
  search?: string
  limit?: number
  cursor?: string
  asOf?: string
}

export interface CloudConsoleRecord {
  environment: string
  sourceId: string
  id: string
  timestamp: string
  title: string
  message: string
  context: string | null
  platform: string | null
  appVersion: string | null
}

export interface CloudConsoleErrorReportDetail extends CloudConsoleRecord {
  kind: "error-report"
  detail: string | null
  metadata: { sessionId: string | null; userAgent: string | null; reportEnvironment: string }
}

export interface CloudConsoleResultMetadata {
  asOf: string
  fetchedAt: string
  status: "complete" | "partial"
  warnings?: string[]
}

export interface CloudConsolePage extends CloudConsoleResultMetadata {
  items: CloudConsoleRecord[]
  nextCursor?: string
}

export interface CloudConsoleSummary extends CloudConsoleResultMetadata {
  environment: string
  sourceId: string
  submissions: string
  daily: { date: string; submissions: string }[]
  contexts: { context: string | null; submissions: string }[]
}

export interface CloudConsoleSession {
  subject: string
  expiresAt: string
  csrfToken: string
}

export type CloudConsoleErrorCode =
  | "unauthenticated"
  | "forbidden"
  | "invalid_query"
  | "invalid_cursor"
  | "not_found"
  | "unavailable"
  | "query_timeout"
  | "internal_error"
