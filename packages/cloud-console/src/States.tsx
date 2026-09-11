import { CloudConsoleRequestError } from "@obsidion/front-core/cloud-console"

const messages = {
  unauthenticated: ["Session expired", "Sign in again to continue reading reports."],
  forbidden: ["Access denied", "Your account cannot access this resource."],
  unavailable: [
    "Source unavailable",
    "The selected environment or source cannot be reached. You can retry or switch environments.",
  ],
  query_timeout: ["Query timed out", "Try a shorter UTC range or more specific filters."],
  not_found: [
    "Report not available",
    "This report may have been deleted, expired, or may not exist in this environment.",
  ],
  invalid_query: [
    "Check the filters",
    "Use a valid UTC range of up to 90 days, a decimal report ID, and at least three search characters.",
  ],
  invalid_cursor: ["Page expired", "Refresh the results to start a new page sequence."],
  invalid_response: [
    "Response could not be verified",
    "Refresh to request the selected environment and source again.",
  ],
  internal_error: ["Request failed", "Please retry the request."],
} as const

export function Failure({ error, retry }: { error: unknown; retry?: () => void }) {
  const code = error instanceof CloudConsoleRequestError ? error.code : "internal_error"
  const [title, message] = messages[code]
  return (
    <div className="state failure" role="alert">
      <h3>{title}</h3>
      <p>{message}</p>
      {retry && <button onClick={retry}>Retry</button>}
    </div>
  )
}
export function Loading({ label }: { label: string }) {
  return (
    <div className="state" role="status">
      <span className="loading-dot" />
      {label}
    </div>
  )
}
export function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="state">
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  )
}
export function EnvironmentBadge({ label, environment }: { label: string; environment?: string }) {
  return (
    <span className="environment-badge" data-environment={environment}>
      <span aria-hidden="true" />
      {label}
    </span>
  )
}
export function utc(value: string) {
  return value.replace("T", " ").replace(/Z$/, " UTC")
}
export function valueOrUnknown(value: string | null | undefined) {
  return value ?? "Unknown"
}
