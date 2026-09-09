/**
 * Scan configuration.
 *
 * `query` is the cheapest tuning knob in the service: it decides how much of a mailbox is fetched
 * at all, and changing it costs a redeploy rather than a schema change. Everything else here
 * exists to bound one cycle so a large mailbox cannot consume a tenant's whole daily quota.
 */

/**
 * Deliberately broad. Precision comes from mail-core's extraction, which sees the body; this only
 * has to be cheap and to avoid excluding a genuine payable — the one real invoice in the target
 * mailbox had neither an amount nor a reference in its Subject.
 */
const DEFAULT_QUERY =
  '(has:attachment OR subject:(invoice OR "amount due" OR "payment due" OR statement OR bill)) ' +
  "-in:chats -from:me newer_than:180d"

/** Never candidates: drafts, sent mail, chats, and anything Gmail already judged. */
const DEFAULT_EXCLUDED_LABELS = ["DRAFT", "SENT", "SPAM", "TRASH", "CHAT"]

export interface ScanConfig {
  query: string
  /** Server-side narrowing for the incremental path. `history.list` accepts a label, never a query. */
  labelId: string
  excludeLabelIds: string[]
  /** Ceiling on message bodies fetched in one cycle. At 5 quota units each, this is the real budget. */
  maxMessagesPerCycle: number
  maxListPages: number
  maxHistoryPages: number
  intervalMs: number
  /** How many tenants scan at once. Each holds its own quota, so this bounds memory, not quota. */
  tenantConcurrency: number
  /** Consecutive failed cycles before the tenant is reported stuck. */
  stuckAfterFailures: number
  /** Per-message failures kept in a report. Enough to see a pattern, bounded so a bad cycle is loggable. */
  maxFailuresReported: number
  /** Re-fetch messages that already have a row. For a deliberate re-classification, not steady state. */
  rescanKnown: boolean
}

function envInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]
  if (raw === undefined || raw === "") return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`)
  return value
}

export function loadScanConfig(env: NodeJS.ProcessEnv = process.env): ScanConfig {
  return {
    query: env.SCAN_QUERY?.trim() || DEFAULT_QUERY,
    labelId: env.SCAN_LABEL_ID?.trim() || "INBOX",
    excludeLabelIds: env.SCAN_EXCLUDE_LABEL_IDS
      ? env.SCAN_EXCLUDE_LABEL_IDS.split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : DEFAULT_EXCLUDED_LABELS,
    maxMessagesPerCycle: envInt(env, "SCAN_MAX_MESSAGES_PER_CYCLE", 250),
    maxListPages: envInt(env, "SCAN_MAX_LIST_PAGES", 10),
    maxHistoryPages: envInt(env, "SCAN_MAX_HISTORY_PAGES", 20),
    intervalMs: envInt(env, "SCAN_INTERVAL_MS", 300_000),
    tenantConcurrency: envInt(env, "SCAN_TENANT_CONCURRENCY", 4),
    stuckAfterFailures: envInt(env, "SCAN_STUCK_AFTER_FAILURES", 3),
    maxFailuresReported: envInt(env, "SCAN_MAX_FAILURES_REPORTED", 20),
    rescanKnown: env.SCAN_RESCAN_KNOWN === "true",
  }
}
