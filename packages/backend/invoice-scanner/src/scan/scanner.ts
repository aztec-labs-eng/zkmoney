/**
 * One mailbox, one cycle.
 *
 * Incremental by default: `history.list` from the stored cursor costs 2 quota units a page against
 * `messages.list`'s 5, and returns only what changed. A business mailbox is far too large to walk
 * from the top every five minutes, so the full scan is the recovery path — first sight of a
 * tenant, or a cursor Gmail has aged out — and is bounded on both message count and page count.
 *
 * The cursor is the only record of what has been seen. Everything below about when it advances
 * follows from that: moving it past messages this cycle did not process drops them for good.
 */

import { GmailApiError, HistoryExpiredError } from "../gmail/errors.js"
import type { GmailMessageRef, RawMessage } from "../gmail/types.js"
import type { DkimVerdict, InvoiceExtraction, ScannedInvoice } from "../mailCore.js"
import { silentReporter, type MessageOutcome, type ScanReporter } from "./events.js"
import type { ExtractionHint, MailCoreOps, ParsedHeaders, RepairedMessage } from "./mailCoreOps.js"
import type { MailboxReader, ScanStore } from "./ports.js"
import type { ScanConfig } from "./config.js"

export type ScanMode = "incremental" | "full"

/**
 * `fetch` is Gmail refusing to hand over the message; `content` is mail-core refusing to read it.
 * The two have opposite consequences for the cursor, which is the only reason the distinction is
 * carried this far.
 */
export interface ScanFailure {
  messageId: string
  kind: "fetch" | "content"
  error: string
}

export interface ScanCounts {
  listed: number
  fetched: number
  skipped: number
  invoices: number
  unverified: number
  repaired: number
  notInvoices: number
  fetchFailures: number
  contentFailures: number
}

export interface ScanOutcome {
  /** Invoices found this cycle. Already persisted; returned so a caller can answer with them. */
  invoices: ScannedInvoice[]
  /**
   * The cursor to store. Equal to the one passed in whenever advancing would skip a message, so a
   * caller that stores it unconditionally is still correct. `null` only when a FIRST scan failed
   * before producing one — there is no cursor, and the cycle is a failed one.
   */
  historyId: string | null
  mode: ScanMode
  counts: ScanCounts
  failures: ScanFailure[]
  historyAdvanced: boolean
  truncated: boolean
}

export interface ScanInput {
  tenantId: string
  mailbox: string
  sinceHistoryId: string | null
  /** One-off search widening the configured one. Implies a full pass: history takes no query. */
  queryOverride?: string
}

export interface ScanDeps {
  reader: MailboxReader
  mail: MailCoreOps
  store: ScanStore
  config: ScanConfig
  report?: ScanReporter
  now?: () => number
}

const emptyCounts = (): ScanCounts => ({
  listed: 0,
  fetched: 0,
  skipped: 0,
  invoices: 0,
  unverified: 0,
  repaired: 0,
  notInvoices: 0,
  fetchFailures: 0,
  contentFailures: 0,
})

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** Gmail's receipt time. The sender's `Date` is a fallback because the sender chooses it. */
function receivedAt(message: RawMessage, headers: ParsedHeaders, fallback: number): Date {
  if (message.internalDate && /^\d+$/.test(message.internalDate)) {
    return new Date(Number(message.internalDate))
  }
  return headers.date ?? new Date(fallback)
}

/** A signature that verified but is not DMARC-aligned proves a relay signed it, not the payee. */
const isVerified = (dkim: DkimVerdict): boolean => dkim.status === "pass" && dkim.aligned

export interface ReadMessage {
  /** Null when the message is not an invoice. The verdict is still worth a counter, not a row. */
  invoice: ScannedInvoice | null
  dkim: DkimVerdict
  /** A gateway footer was found and the signed body recovered from under it. */
  repaired: boolean
}

/**
 * One message through mail-core: repair, verify, parse, extract. The scan loop reads a mailbox
 * this way and the ingest route reads a posted message this way, so a row filed by either is the
 * same row. A throw is mail-core refusing the message, which is a property of the message.
 */
export async function readMessage(
  mail: MailCoreOps,
  message: RawMessage,
  nowMs: number,
  hint?: ExtractionHint,
): Promise<ReadMessage> {
  const repaired = await mail.repairGatewayBodyHash(message.raw)
  const dkim = await mail.verifyDkim(repaired)
  const headers = await mail.parseHeaders(repaired.raw)
  const extraction = await mail.extractInvoice(repaired.raw, headers, hint)
  if (!extraction) return { invoice: null, dkim, repaired: repaired.outcome.applied !== null }
  const provability = await mail.triageProvability(repaired, dkim)
  return {
    invoice: {
      gmailMessageId: message.id,
      gmailThreadId: message.threadId,
      receivedAt: receivedAt(message, headers, nowMs),
      subject: headers.subject,
      fromAddress: headers.fromAddress,
      dkim,
      extraction,
      provability,
    },
    dkim,
    repaired: repaired.outcome.applied !== null,
  }
}

export async function scanTenant(input: ScanInput, deps: ScanDeps): Promise<ScanOutcome> {
  const { reader, mail, store, config } = deps
  const report = deps.report ?? silentReporter
  const now = deps.now ?? Date.now
  const startedAt = now()
  const { tenantId } = input

  const counts = emptyCounts()
  const failures: ScanFailure[] = []
  const invoices: ScannedInvoice[] = []

  let mode: ScanMode = input.sinceHistoryId ? "incremental" : "full"
  let refs: GmailMessageRef[] = []
  let nextHistoryId = input.sinceHistoryId
  let truncated = false
  let aborted: string | null = null

  report.emit({ event: "scan.started", tenantId, mode, sinceHistoryId: input.sinceHistoryId })

  if (mode === "incremental" && input.sinceHistoryId) {
    try {
      const page = await reader.historySince({
        startHistoryId: input.sinceHistoryId,
        labelId: config.labelId,
        maxPages: config.maxHistoryPages,
        maxMessages: config.maxMessagesPerCycle,
      })
      nextHistoryId = page.historyId
      truncated = page.truncated
      // history.list hands back the message with its labels, so the disqualifying ones cost
      // nothing to drop here — the alternative is an 85KB fetch to learn the same thing.
      refs = page.added
        .filter((m) => !(m.labelIds ?? []).some((id) => config.excludeLabelIds.includes(id)))
        .map((m) => ({ id: m.id, threadId: m.threadId ?? "" }))
    } catch (error) {
      if (!(error instanceof HistoryExpiredError)) throw error
      report.emit({
        event: "scan.fallback",
        tenantId,
        reason: "history-expired",
        sinceHistoryId: input.sinceHistoryId,
      })
      mode = "full"
      truncated = false
    }
  }

  if (mode === "full") {
    // Read the cursor BEFORE the walk. Taken afterwards it would exclude every message that
    // arrived during it, and those ids appear in neither this walk nor the next history page.
    nextHistoryId = (await reader.getProfile()).historyId
    const listed = await reader.listCandidates({
      query: input.queryOverride ?? config.query,
      maxMessages: config.maxMessagesPerCycle,
      maxPages: config.maxListPages,
    })
    refs = listed.refs
    truncated = listed.truncated
  }

  counts.listed = refs.length
  report.emit({ event: "scan.listed", tenantId, mode, candidates: refs.length, truncated })

  for (const ref of refs) {
    const messageStartedAt = now()
    let outcome: MessageOutcome = "failed"

    try {
      if (!config.rescanKnown && (await store.hasScannedMessage(tenantId, ref.id))) {
        counts.skipped++
        outcome = "skipped"
        continue
      }

      let message: RawMessage
      try {
        message = await reader.getRawMessage(ref.id)
        counts.fetched++
      } catch (error) {
        counts.fetchFailures++
        if (failures.length < config.maxFailuresReported) {
          failures.push({ messageId: ref.id, kind: "fetch", error: errorText(error) })
        }
        report.emit({
          event: "scan.message.failed",
          tenantId,
          messageId: ref.id,
          kind: "fetch",
          error: errorText(error),
        })
        // A lapsed grant or a revoked scope fails identically for every remaining message. Stop
        // rather than spend the tenant's quota proving it.
        if (error instanceof GmailApiError && error.fatalForTenant) {
          aborted = errorText(error)
          break
        }
        continue
      }

      let read: ReadMessage
      try {
        read = await readMessage(mail, message, now())
        if (read.repaired) counts.repaired++
      } catch (error) {
        // mail-core refusing to read a message is a property of the message, so a later cycle
        // would fail the same way. It is counted and named, and it does NOT hold the cursor:
        // one malformed message would otherwise stall the mailbox permanently.
        counts.contentFailures++
        if (failures.length < config.maxFailuresReported) {
          failures.push({ messageId: ref.id, kind: "content", error: errorText(error) })
        }
        report.emit({
          event: "scan.message.failed",
          tenantId,
          messageId: ref.id,
          kind: "content",
          error: errorText(error),
        })
        continue
      }

      if (!read.invoice) {
        counts.notInvoices++
        outcome = "not-an-invoice"
        continue
      }
      const { invoice, dkim } = read

      // The verdict is stored, not applied. An unverified invoice still belongs in the digest,
      // flagged; dropping it would hide the thing the tenant most needs to see.
      await store.recordScannedInvoice(tenantId, invoice)
      invoices.push(invoice)

      if (isVerified(dkim)) {
        counts.invoices++
        outcome = "invoice"
      } else {
        counts.unverified++
        outcome = "unverified"
      }
    } catch (error) {
      // One rejected write must cost one message, not the cycle. Without this the loop's `finally`
      // re-raises and every later message in the batch is lost along with the cursor.
      counts.contentFailures++
      if (failures.length < config.maxFailuresReported) {
        failures.push({ messageId: ref.id, kind: "content", error: errorText(error) })
      }
    } finally {
      if (outcome !== "failed") {
        report.emit({
          event: "scan.message",
          tenantId,
          messageId: ref.id,
          outcome,
          ms: now() - messageStartedAt,
        })
      }
    }
  }

  if (aborted) report.emit({ event: "scan.aborted", tenantId, error: aborted })

  /**
   * A full scan's truncation is the configured bound, not a fault: it covers the newest window on
   * purpose, and the messages it did not reach are older than the cursor either way. An
   * incremental scan's truncation is the opposite — the records it did not read ARE the gap
   * between the two cursors, so the cursor stays put and the next cycle re-covers it.
   */
  const listIncomplete = mode === "incremental" && truncated
  const historyAdvanced =
    nextHistoryId !== null &&
    nextHistoryId !== input.sinceHistoryId &&
    !listIncomplete &&
    counts.fetchFailures === 0 &&
    aborted === null

  const historyId = historyAdvanced ? nextHistoryId : input.sinceHistoryId

  report.emit({
    event: "scan.finished",
    tenantId,
    mode,
    ms: now() - startedAt,
    historyAdvanced,
    truncated,
    counts,
  })

  return { invoices, historyId, mode, counts, failures, historyAdvanced, truncated }
}

/**
 * The scan plus its sync-state bookkeeping — the standalone runner's entry point.
 *
 * `scanTenant` is deliberately free of cursor IO so a caller that owns the cursor (the digest API,
 * holding a scan lease) can drive it directly.
 */
export async function runTenantScan(
  input: { tenantId: string; mailbox: string },
  deps: ScanDeps,
): Promise<ScanOutcome> {
  const report = deps.report ?? silentReporter
  const state = (await deps.store.loadSyncState(input.tenantId)) ?? {
    historyId: null,
    consecutiveFailures: 0,
    lastError: null,
  }

  try {
    const outcome = await scanTenant({ ...input, sinceHistoryId: state.historyId }, deps)
    // The streak counts fetch failures, so the error it reports has to be one of them: a content
    // failure that happened to come first would name a message mail-core could not read while the
    // mailbox is actually failing to fetch at all.
    const fetchFailure = outcome.failures.find((f) => f.kind === "fetch")
    const failed = outcome.counts.fetchFailures > 0
    const next = {
      historyId: outcome.historyId,
      consecutiveFailures: failed ? state.consecutiveFailures + 1 : 0,
      lastError: failed ? fetchFailure?.error ?? "fetch failed" : null,
    }
    await deps.store.saveSyncState(input.tenantId, next)
    if (next.consecutiveFailures >= deps.config.stuckAfterFailures) {
      report.emit({
        event: "scan.stuck",
        tenantId: input.tenantId,
        consecutiveFailures: next.consecutiveFailures,
        lastError: next.lastError,
      })
    }
    return outcome
  } catch (error) {
    // The cursor is left exactly where it was: a cycle that threw covered nothing.
    const next = {
      historyId: state.historyId,
      consecutiveFailures: state.consecutiveFailures + 1,
      lastError: errorText(error),
    }
    await deps.store.saveSyncState(input.tenantId, next).catch(() => undefined)
    report.emit({ event: "scan.aborted", tenantId: input.tenantId, error: errorText(error) })
    if (next.consecutiveFailures >= deps.config.stuckAfterFailures) {
      report.emit({
        event: "scan.stuck",
        tenantId: input.tenantId,
        consecutiveFailures: next.consecutiveFailures,
        lastError: next.lastError,
      })
    }
    throw error
  }
}
