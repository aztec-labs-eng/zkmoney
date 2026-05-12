/**
 * front-core pending-tx types — re-exports the canonical boundary types from
 * `@obsidion/sdk` and adds front-core-internal storage helpers.
 *
 * The boundary types (`PendingTxRecord`, `EncodedExecutionPayload`,
 * `EncodedFeeOptions`) are declared in `@obsidion/sdk/obsidion/pending/types`
 * — front-core does NOT redeclare them. Layering rule: front-core imports
 * type-only from sdk; sdk never imports from front-core.
 *
 * Non-serializable fields:
 *   - `feeOptions.walletFeePaymentMethod` is a runtime class instance with
 *     async methods (`getExecutionPayload`). It does NOT survive a JSON
 *     round-trip and is dropped on encode. The wallet rebuilds it from
 *     `accountFeePaymentMethodOptions` on read via its existing factory.
 */

export type {
  EncodedExecutionPayload,
  EncodedFeeOptions,
  PendingTxRecord,
} from "@obsidion/sdk"

/**
 * TTL ceilings (R18) — re-exported from `@obsidion/sdk` as the canonical source.
 * Both stores (SDK in-memory + front-core encrypted) MUST share these so
 * behavior is identical regardless of backing store.
 */
export { CLOCK_SKEW_MARGIN_MS, MAX_TX_LIFETIME_MS } from "@obsidion/sdk"

/** Storage key for the encrypted record blob (single-key JSON dictionary). */
export const KEY_PENDING = "@obsidion/pending-tx/records"
