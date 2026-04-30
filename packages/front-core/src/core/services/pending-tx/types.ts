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
 * TTL ceilings (R18). The persisted record is considered expired when
 * `Date.now()` is past `min(record.expiresAtMs, record.submittedAt + MAX_TX_LIFETIME_MS)`
 * with a `CLOCK_SKEW_MARGIN_MS` slop on the read side.
 *
 * TODO: migrate these to `@obsidion/core/constants` once that package is
 * confirmed as the home for cross-package numeric constants. Inline for now
 * so we don't block on a core change.
 */
export const MAX_TX_LIFETIME_MS = 86_400 * 1000
export const CLOCK_SKEW_MARGIN_MS = 30_000

/** Storage key for the encrypted record blob (single-key JSON dictionary). */
export const KEY_PENDING = "@obsidion/pending-tx/records"
