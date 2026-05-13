/**
 * SDK-side canonical declaration of `PendingTxRecord` and its boundary types.
 *
 * The wallet writes records of this shape from inside `sendTx` (R18). The
 * concrete store implementation that owns persistence — encrypted on-disk
 * (`PendingTxStore` in `front-core`) or in-memory (`InMemoryPendingTxStore`,
 * default) — implements `IPendingTxStore` against THIS shape so the wallet
 * never needs to know which store it has.
 *
 * SDK does NOT import front-core: the encrypted variant implements the
 * SDK-defined `IPendingTxStore` interface from `./IPendingTxStore.ts`.
 */

import type { Fr } from "@aztec/foundation/curves/bn254"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { FunctionCall } from "@aztec/stdlib/abi"
import type { ExecutionPayload } from "@aztec/stdlib/tx"
import type { FeeOptions } from "@aztec/wallet-sdk/base-wallet"

import type { TxKind } from "@obsidion/proving-progress"

/**
 * The full request inputs needed to rebuild a Cancel or Speed Up tx after the
 * original was submitted. Persisted at submit-time, removed on terminal
 * receipt evidence by `TxLifecycleService` (post-submit lifecycle owner).
 */
export interface PendingTxRecord {
  /** The tx hash of the originally-submitted tx (the one this record describes). */
  readonly txHash: string

  /** Same `tx_nonce` used in the kernel public input — load-bearing for cancel collision. */
  readonly txNonce: Fr

  /** Sender address — needed to rebuild the request envelope. */
  readonly from: AztecAddress

  /** Full execution payload of the original tx. Replayed for Speed Up; not for Cancel. */
  readonly executionPayload: ExecutionPayload

  /** Fee options of the original tx. Cancel bumps the multiplier 2.5x; Speed Up uses user pick. */
  readonly feeOptions: FeeOptions

  /** Per-tx expiry anchor (kernel `expirationTimestamp`) — passive eviction hard stop. */
  readonly expiresAtMs: number

  /** Wall-clock at submission. Used by U10 visibility-threshold gating. */
  readonly submittedAt: number

  /**
   * Discriminator across the full `TxKind` union: original-flow kinds
   * (`'send'`, `'withdraw'`, `'paylink-create'`) and replacement-leg kinds
   * (`'cancel'`, `'speedup'`).
   */
  readonly kind: TxKind

  /**
   * Snapshot of the FPC fee setup `FunctionCall` produced by
   * `feeOptions.walletFeePaymentMethod.getExecutionPayload()` at submit
   * time. Captured here because the runtime `walletFeePaymentMethod`
   * instance is dropped on encode (see `encoding.ts`'s
   * `encodeFeeOptions`), and `proveCancel` / `proveSpeedUp` need to
   * rebuild the on-chain `entrypoint_cancel(fee_call, ...)` arg AFTER
   * the record has round-tripped through encrypted storage.
   *
   * Undefined when the original tx had no FPC fee call (e.g. a tx that
   * bypassed `walletFeePaymentMethod` entirely). In that case the cancel
   * builder falls back to the empty fee-call sentinel.
   */
  readonly feeSetupCall?: FunctionCall

  /** Phase N+1 only: paylink ciphertext for re-rendering recipient URLs. */
  readonly paylinkCiphertext?: string
}

/**
 * Encoded form of `ExecutionPayload` for at-rest serialization. Composed of
 * upstream member schemas — there is no top-level `ExecutionPayload.schema`.
 *
 * This shape is what `EncryptedStorageAdapter` (U6) sees on the wire; the
 * encryption layer wraps the JSON-stringified bytes. Both encrypted and
 * in-memory stores honor the same encoded shape so behavior is identical
 * regardless of backing store.
 */
export interface EncodedExecutionPayload {
  readonly calls: readonly unknown[]
  readonly authWitnesses: readonly unknown[]
  readonly capsules: readonly unknown[]
  readonly extraHashedArgs: readonly unknown[]
  readonly feePayer?: string
}

/**
 * Encoded form of `FeeOptions`. The runtime `paymentMethod` instance does NOT
 * survive a round-trip — it's reconstructed from `paymentMethodKind` plus
 * any kind-specific encoded data on rebuild. See `wallet.proveCancel`/`proveSpeedUp`.
 */
export interface EncodedFeeOptions {
  readonly paymentMethodKind: "zkapp-attest" | "sponsored" | "native"
  readonly gasSettings: unknown
  readonly paymentMethodData?: unknown
}

/**
 * TTL ceiling (R18). A record is considered expired when `Date.now()` is past
 * `min(record.expiresAtMs, record.submittedAt + MAX_TX_LIFETIME_MS)` plus the
 * `CLOCK_SKEW_MARGIN_MS` slop on the read side.
 *
 * The 24h ceiling matches the kernel's `MAX_TX_LIFETIME` and is a hard stop
 * regardless of `expiresAtMs` (defends against a pathologically large
 * `expirationTimestamp` written into the record).
 *
 * The clock-skew margin is on the read side so a record dipping briefly past
 * its expiry doesn't get yanked out from under a coordinator that just
 * observed it as live.
 *
 * Both stores (in-memory + encrypted) MUST use the same formula so behavior
 * is identical regardless of backing store.
 */
export const MAX_TX_LIFETIME_MS = 86_400 * 1000
export const CLOCK_SKEW_MARGIN_MS = 30_000
