/**
 * Structured scan telemetry.
 *
 * One JSON object per line, every one carrying `tenantId`, because the question these answer is
 * always "which mailbox has stopped moving". A scan that logged prose would make a stuck tenant
 * something an operator has to read for rather than filter for.
 */

import type { GmailClientEvent } from "../gmail/client.js"
import type { ScanCounts, ScanFailure, ScanMode } from "./scanner.js"

export type ScanEvent =
  | GmailClientEvent
  | { event: "scan.started"; tenantId: string; mode: ScanMode; sinceHistoryId: string | null }
  | { event: "scan.fallback"; tenantId: string; reason: "history-expired"; sinceHistoryId: string }
  | {
      event: "scan.listed"
      tenantId: string
      mode: ScanMode
      candidates: number
      truncated: boolean
    }
  | {
      event: "scan.message"
      tenantId: string
      messageId: string
      outcome: MessageOutcome
      ms: number
    }
  | {
      event: "scan.message.failed"
      tenantId: string
      messageId: string
      kind: ScanFailure["kind"]
      error: string
    }
  | {
      event: "scan.finished"
      tenantId: string
      mode: ScanMode
      ms: number
      historyAdvanced: boolean
      truncated: boolean
      counts: ScanCounts
    }
  | { event: "scan.aborted"; tenantId: string; error: string }
  | {
      event: "scan.stuck"
      tenantId: string
      consecutiveFailures: number
      lastError: string | null
    }

/** What one message turned into. `unverified` is a stored invoice whose DKIM did not pass aligned. */
export type MessageOutcome = "invoice" | "unverified" | "not-an-invoice" | "skipped" | "failed"

export interface ScanReporter {
  emit(event: ScanEvent): void
}

export const jsonReporter: ScanReporter = {
  emit: (event) => console.log(JSON.stringify(event)),
}

export const silentReporter: ScanReporter = { emit: () => {} }
