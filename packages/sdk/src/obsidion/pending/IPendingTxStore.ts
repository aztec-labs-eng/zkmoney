/**
 * SDK-side `IPendingTxStore` interface — the contract the wallet sees.
 *
 * Implementations:
 *   - `InMemoryPendingTxStore` (default, in this package) — Map-backed, no
 *     encryption, no persistence. Used by tests, web/Node, and any callsite
 *     that doesn't inject a persistent store.
 *   - `PendingTxStore` (in `@obsidion/front-core`) — encrypted on-disk
 *     persistent variant. Mobile injects this at construction.
 *
 * Design note: the wallet imports only this interface (and `PendingTxRecord`
 * from `./types`); it never imports front-core. SDK→front-core layering is
 * preserved through interface symmetry, mirroring the existing
 * `MasterKeyProvider` pattern.
 */

import type { PendingTxRecord } from "./types.js"

/**
 * Listener fired on every successful write to the store (`create`, `patch`,
 * `remove`, `removeExpired`). The argument is the txHash that changed; the
 * subscriber re-reads via `get(txHash)` if it needs the current record.
 *
 * `TxLifecycleService` (U7) subscribes to this to drive its unified 1Hz
 * polling loop on fresh records (no inter-tick lag for new sends).
 */
export type PendingTxStoreListener = (txHash: string) => void

export interface IPendingTxStore {
  /** Persist a fresh record. Called from inside `wallet.sendTx` adjacent to `node.sendTx`. */
  create(record: PendingTxRecord): Promise<void>

  /** Read a single record by tx hash; returns `undefined` if absent OR expired. */
  get(txHash: string): Promise<PendingTxRecord | undefined>

  /** List all non-expired records. Used by `TxLifecycleService.resumeAll`. */
  list(): Promise<readonly PendingTxRecord[]>

  /** List records past `expiresAtMs`. Used by the `expireAndTerminalize` sweep. */
  listExpired(): Promise<readonly PendingTxRecord[]>

  /**
   * Patch a subset of fields on an existing record. Used by Phase N+1 paylink
   * flow to add `paylinkCiphertext` post-create. Returns true if patched.
   */
  patch(
    txHash: string,
    fields: Partial<Omit<PendingTxRecord, "txHash">>,
  ): Promise<boolean>

  /**
   * Remove a record on terminal evidence. **Single-writer scope** — see R18
   * + the Persistence section's "Single-writer removal model" bullet:
   * `TxLifecycleService` is the only post-submit caller (the wallet's
   * `sendTx` catch-path undo is the documented exception).
   */
  remove(txHash: string): Promise<void>

  /**
   * Atomic counterpart to `remove` for the expiry sweep — separates the
   * "actively expired" delete from the "terminal evidence observed" delete
   * for instrumentation clarity.
   */
  removeExpired(txHash: string): Promise<void>

  /** Subscribe to record updates. Returns the unsubscribe function. */
  onUpdated(listener: PendingTxStoreListener): () => void
}
