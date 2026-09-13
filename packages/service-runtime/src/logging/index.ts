import { createHash } from "node:crypto"

export type LogLevel = "debug" | "info" | "warn" | "error"
export type LogPrimitive = string | number | boolean | null

export interface StructuredLogInput {
  level: LogLevel
  service: string
  environment?: string
  event: string
  [field: string]: LogPrimitive | undefined
}

/** Host plus a short digest of the complete URL, without credentials, paths, or queries. */
export function fingerprintUrl(url: string | undefined): string {
  if (!url) return "(unset)"
  const digest = createHash("sha256").update(url).digest("hex").slice(0, 8)
  try {
    return `${new URL(url).host} (${digest})`
  } catch {
    return `(unparseable) (${digest})`
  }
}

/**
 * Removes HTTP and websocket URLs from arbitrary error text.
 *
 * The match deliberately favors confidentiality over punctuation fidelity. Provider credentials
 * commonly live in URL userinfo, paths, or queries, so none of those components survive.
 */
export function scrubUrls(text: string): string {
  return text.replace(/\b(?:https?|wss?):\/\/[^\s"`]+/gi, (match) => {
    const trailing = match.match(/['").,;\]}]+$/)?.[0] ?? ""
    const url = trailing ? match.slice(0, -trailing.length) : match
    return `${fingerprintUrl(url)}${trailing}`
  })
}

/** Removes common wallet identifiers and credentials from otherwise-safe diagnostic text. */
export function scrubSensitiveText(text: string): string {
  return scrubUrls(text)
    .replace(/0x[a-f0-9]{32,}/gi, "[identifier]")
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\bbearer\s+[^\s,;]+/gi, "Bearer [credential]")
}

/** Bounded, URL-scrubbed error detail suitable for an operational log field. */
export function safeErrorDetail(error: unknown, maxLength = 1_000): string {
  const detail = error instanceof Error ? error.message : String(error)
  return scrubSensitiveText(detail).slice(0, maxLength)
}

/** Builds a JSON-safe, low-cardinality envelope. Undefined optional fields are omitted. */
export function structuredLogRecord(
  input: StructuredLogInput,
  now: () => Date = () => new Date(),
): Record<string, LogPrimitive> {
  const record: Record<string, LogPrimitive> = {
    timestamp: now().toISOString(),
    level: input.level,
    service: input.service,
    environment: input.environment?.trim() || "local",
    release: process.env.OBSIDION_RELEASE?.trim() || "local",
    event: input.event,
  }
  for (const [key, value] of Object.entries(input)) {
    if (key in record || value === undefined) continue
    record[key] = value
  }
  return record
}
