/**
 * The two seams the scan loop reaches through: the mailbox it reads and the store it writes.
 *
 * Declared here rather than imported from src/gmail and src/store so that the loop can be tested
 * against fakes, and so that the concrete wiring fails at ONE place (src/scan/boot.ts) if a lane
 * lands a different shape.
 */

import type { GmailMessage, GmailMessageRef, GmailProfile, RawMessage } from "../gmail/types.js"
import type { ScannedInvoice } from "../mailCore.js"

export interface MailboxReader {
  getProfile(): Promise<GmailProfile>
  listCandidates(params: {
    query: string
    maxMessages: number
    maxPages: number
    labelIds?: string[]
    includeSpamTrash?: boolean
  }): Promise<{ refs: GmailMessageRef[]; truncated: boolean; resultSizeEstimate?: number }>
  historySince(params: {
    startHistoryId: string
    labelId?: string
    maxPages: number
    maxMessages: number
  }): Promise<{ added: GmailMessage[]; historyId: string; truncated: boolean }>
  getRawMessage(id: string): Promise<RawMessage>
}

/** Mirrors tenant_sync_state. `historyId` is Gmail's cursor and is never compared as a number. */
export interface TenantSyncState {
  historyId: string | null
  consecutiveFailures: number
  lastError: string | null
}

export interface ScanStore {
  loadSyncState(tenantId: string): Promise<TenantSyncState | null>
  saveSyncState(tenantId: string, state: TenantSyncState): Promise<void>

  /**
   * Whether this Gmail message already has a row. Not what makes the scan idempotent — the
   * (tenant, message) primary key is — but what stops a re-scan re-fetching an 85KB body per
   * message to arrive at the same upsert.
   */
  hasScannedMessage(tenantId: string, gmailMessageId: string): Promise<boolean>

  /** Idempotent on (tenantId, gmailMessageId). Re-scanning overwrites findings, never decisions. */
  recordScannedInvoice(tenantId: string, invoice: ScannedInvoice): Promise<void>
}
