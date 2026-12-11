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
    .replace(/(?:0x)?[a-f0-9]{32,}/gi, "[identifier]")
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\bbearer\s+[^\s,;]+/gi, "Bearer [credential]")
}

/** Bounded, URL-scrubbed error detail suitable for an operational log field. */
export function safeErrorDetail(error: unknown, maxLength = 1_000): string {
  const detail = error instanceof Error ? error.message : String(error)
  return credentialParts(error)
    .reduce((text, part) => text.split(part).join("[credential]"), scrubSensitiveText(detail))
    .slice(0, maxLength)
}

/**
 * The parts that can hold a credential of each URL an error or its causes carry in a `url` field,
 * as viem's request errors do: the path and query, together and apart, and each path segment or
 * query value long enough to be a key. scrubUrls misses them when a provider's error body echoes
 * them without a scheme, as in `Cannot POST /v2/<key>`. Longest first, so a shorter part never
 * splits a longer one. A chain that throws while it is read ends the walk, so logging never fails.
 */
function credentialParts(error: unknown): string[] {
  const parts = new Set<string>()
  const seen = new Set<unknown>()
  let current = error
  try {
    while (current instanceof Error && !seen.has(current)) {
      seen.add(current)
      const url = (current as { url?: unknown }).url
      const parsed = typeof url === "string" ? URL.parse(url) : null
      if (parsed) {
        const { pathname, search, searchParams } = parsed
        for (const part of [pathname + search, pathname, search]) {
          if (part.length > 1) parts.add(part).add(part.replaceAll("/", "\\/"))
        }
        for (const part of [...pathname.split("/"), ...searchParams.values()]) {
          if (part.length >= 16) parts.add(part)
        }
      }
      current = current.cause
    }
  } catch {
    // The parts found so far still apply.
  }
  return [...parts].sort((a, b) => b.length - a.length)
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
    event: input.event,
  }
  for (const [key, value] of Object.entries(input)) {
    if (key in record || value === undefined) continue
    record[key] = value
  }
  return record
}
