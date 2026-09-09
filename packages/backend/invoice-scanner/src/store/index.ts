/**
 * The store lane's public surface: the digest API uses `PgInvoiceStore` directly; the scan loop
 * takes the narrower view below.
 *
 * `createScanStore` deliberately does not import src/scan's port types — the loop declares them so
 * the two shapes meet at exactly one place (src/scan/boot.ts), and structural typing is what fails
 * there if either side moves.
 */

import type { Pool } from "pg"

import type { ScannedInvoice } from "../mailCore.js"
import { PgInvoiceStore } from "./PgInvoiceStore.js"

export * from "./PgInvoiceStore.js"
export { CredentialStoreUnavailable } from "./storeUnavailable.js"
export { assertCurrency, assertExactDecimal, isExactDecimal } from "./exactDecimal.js"

export interface ScanStoreView {
  loadSyncState(tenantId: string): Promise<{
    historyId: string | null
    consecutiveFailures: number
    lastError: string | null
  } | null>
  saveSyncState(
    tenantId: string,
    state: { historyId: string | null; consecutiveFailures: number; lastError: string | null },
  ): Promise<void>
  hasScannedMessage(tenantId: string, gmailMessageId: string): Promise<boolean>
  recordScannedInvoice(tenantId: string, invoice: ScannedInvoice): Promise<void>
  listActiveTenants(): Promise<{ tenantId: string; mailbox: string }[]>
}

export function createScanStore(pool: Pool): ScanStoreView {
  const store = new PgInvoiceStore(pool)
  return {
    async loadSyncState(tenantId) {
      const state = await store.syncState(tenantId)
      return state
        ? {
            historyId: state.historyId,
            consecutiveFailures: state.consecutiveFailures,
            lastError: state.lastError,
          }
        : null
    },
    saveSyncState: (tenantId, state) => store.saveSyncState(tenantId, state),
    hasScannedMessage: (tenantId, id) => store.hasScannedMessage(tenantId, id),
    recordScannedInvoice: async (tenantId, invoice) =>
      void (await store.upsertScanned(tenantId, invoice)),
    listActiveTenants: () => store.listActiveTenants(),
  }
}
