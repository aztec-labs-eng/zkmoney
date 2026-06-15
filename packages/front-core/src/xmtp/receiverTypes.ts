/**
 * Public type surface for the XMTP transfer receiver pipeline.
 *
 * Lives in `@obsidion/front-core` alongside the broadcaster types
 * (`./types.ts`). The receiver runs in front-core but the verifier and tag
 * resolver implementations live in `wallet-mobile/src/backend/xmtp/`. To
 * keep front-core free of `@aztec/*` runtime imports, the verifier interface
 * exchanges *primitive* claim shapes (hex strings, stringified bigints,
 * numbers) rather than `Fr` / `AztecAddress` / `TxHash` instances. The
 * mobile-side `TokenServiceVerifierAdapter` parses primitives into sdk
 * runtime types at the seam.
 */

import type { AztecSendTransferContent } from "@obsidion/sdk"
import type { TokenTransaction } from "../types/transactions"
import type { TokenInTxService } from "../types/tokens"

// ---------------------------------------------------------------------------
// Claim envelopes — primitive shapes exchanged across the verifier seam
// ---------------------------------------------------------------------------

/**
 * Claims the receiver passes to the verifier. Under
 * `MessageDelivery.ONCHAIN_UNCONSTRAINED` the verifier looks up the
 * matching on-chain `TransferEvent` for `txHash` in the recipient's scope
 * and asserts `event.from / to / amount` equals the supplied claims.
 *
 * Every field gets cryptographically proven equal to the on-chain
 * `TransferEvent` when the verifier returns `{ ok: true }`. The returned
 * `event` carries the decoded on-chain values — callers must propagate
 * those, not echo the claims back.
 */
export type TransferEventClaimsEnvelope = {
  /** Sender L2 address, resolved by the receiver from the payload's
   *  `senderTag` via the tag registry. */
  sender: string
  /** Recipient L2 address — the current account's L2 address. */
  recipient: string
  /** Raw bigint amount (stringified) — `useRawAmount: true` is mandated. */
  amount: string
  /** Block number — receipt-derived; used as a scan hint. */
  blockNumber: number
  /** Transaction hash. The verifier scopes its event query by this hash. */
  txHash: string
  /** Always `true` — see plan Decision (`useRawAmount` mandate). */
  useRawAmount: true
}

/**
 * What the receiver records once the verifier confirms the on-chain event.
 * Sourced from the **decoded on-chain** `TransferEvent`, not from the
 * supplied claims. The verifier proves these fields equal the claims, but
 * the receiver propagates the on-chain values so a malicious or
 * type-confused claim payload cannot leak into downstream state.
 */
export type VerifiedTransferEvent = {
  from: string
  to: string
  /** Raw bigint amount as a string (matches `useRawAmount: true` mode). */
  amount: string
  txHash: string
  blockNumber: number
}

// ---------------------------------------------------------------------------
// Adapter interfaces
// ---------------------------------------------------------------------------

/**
 * Verifier adapter. The mobile implementation
 * (`TokenServiceVerifierAdapter`) parses the primitive claims envelope
 * into sdk runtime types and calls
 * `TokenService.verifyTransferClaims` against the local PXE. The receiver
 * maps the discriminated result onto its own `ReceiveStatus` taxonomy.
 *
 * Return shape:
 *   - `{ ok: true, event }` — the event was found in the recipient's
 *     scope and matches the claims. `event` carries the decoded on-chain
 *     values, not the claims.
 *   - `{ ok: false, reason: "rejected" }` — the event was found but the
 *     claims do not match the on-chain values. Permanent rejection.
 *   - `{ ok: false, reason: "threw" }` — the verifier could not produce
 *     a definitive answer (PXE not synced, infrastructure error, etc.).
 *     Transient; the wiring retries on the next poll tick.
 */
export interface ITokenTransferVerifier {
  verify(
    claims: TransferEventClaimsEnvelope,
  ): Promise<
    | { ok: true; event: VerifiedTransferEvent }
    | { ok: false; reason: "rejected" | "threw"; cause?: unknown }
  >
}

/**
 * Forward tag resolution: `senderTag → L2 address`. The receiver uses this
 * to source `claims.sender`; the verifier then cryptographically validates
 * it matches the on-chain `event.from`.
 *
 * Returns `null` when the tag is not registered. Throws on transport /
 * service failure (the receiver maps throws to
 * `deferred("tag-resolver-unavailable")`).
 */
export interface ITagForwardResolver {
  resolveL2(tag: string, rollupId: string): Promise<{ l2Address: string } | null>
}

// ---------------------------------------------------------------------------
// Structural collaborator types (no exported interfaces — pass plain
// object literals or wrap real services)
// ---------------------------------------------------------------------------

/**
 * Contact-display lookup by L2 address. Implementations typically wrap
 * `ContactStorage`. Returns `null` when no contact is known for the
 * sender; the receiver falls back to the raw L2 address in `from`.
 *
 * ⚠️ TESTING-ONLY: `registerL2` is a temporary hook that auto-adds the
 *   sender of every verified incoming transfer as an L2 contact. Marked
 *   optional so unit tests and production wirings that want the v1
 *   "read-only display lookup" semantics can omit it entirely. The mobile
 *   wiring sets it today purely to make `xmtp-bot send-payment` produce
 *   tag-attributed rows / notifications instead of raw-L2-address ones —
 *   a real UX flow (consent, naming, conflict handling) needs to land
 *   before this is anything other than a dev shortcut.
 *
 * TODO(testing): replace this auto-registration with the proper
 *   sender-recognition product flow. See chat thread that landed this:
 *   user-facing decision is still open (always vs. on-tap-accept vs.
 *   pending bucket). Delete this hook + `registerL2` calls in
 *   `TransferReceiver` once the real flow ships.
 */
export type ContactsByL2 = {
  findByL2Address(addr: string): Promise<{ tag: string } | null>
  /**
   * ⚠️ TESTING-ONLY. See type-level comment above. Implementations should
   * be no-throw on duplicates — the receiver calls this every time it
   * sees an unknown-by-L2 sender, and a race where two near-simultaneous
   * receives both observe "unknown" must not blow up the receive write.
   */
  registerL2?(args: { tag: string; l2Address: string }): Promise<void>
}

/**
 * TransactionStorage writes interfaces needed for the xmtp token transactions.
 */
export type TransactionStoreWrites = {
  findByTxHash(txHash: string): Promise<TokenTransaction | null>
  addIncomingTokenTransaction(
    input: NewIncomingTokenTx,
  ): Promise<{ tx: TokenTransaction; inserted: boolean }>
}

/**
 * Payload for `addIncomingTokenTransaction`. Mirrors the
 * `TransactionStore.addIncomingTokenTransaction` parameter shape.
 */
export type NewIncomingTokenTx = {
  txHash: string
  from: string
  senderL2Address: string
  to: string
  token: TokenInTxService
  timestamp: number
  memo?: string
  xmtpMessageId?: string
}

// ---------------------------------------------------------------------------
// Receive pipeline status taxonomy
// ---------------------------------------------------------------------------

/**
 * The receiver's discriminated return type. Never thrown.
 *
 * - `accepted`: full verification passed; new row inserted in the store.
 * - `rejected`: verification permanently failed for this message; the
 *   wiring should mark the message id as flushed.
 * - `deferred`: verification could not complete this attempt; the wiring
 *   re-invokes on the next poll until the per-message budget exhausts.
 *   When `reason === "block-not-yet-available"`, the variant additionally
 *   carries a `pendingHint` payload — the driver MUST durably persist it
 *   to the `PendingReceiveHintStore` BEFORE advancing the cursor. Other
 *   defer reasons do not populate `pendingHint`.
 * - `duplicate`: a row with this `txHash` already exists. Pre-production
 *   posture: the receiver short-circuits without writing.
 */
export type ReceiveStatus =
  | { status: "accepted"; txHash: string; transaction: TokenTransaction }
  | { status: "rejected"; reason: RejectReason; cause?: unknown }
  | {
      status: "deferred"
      reason: DeferReason
      retryAfter?: number
      /**
       * Populated only when `reason === "block-not-yet-available"`.
       */
      pendingHint?: PendingHintWritePayload
    }
  | { status: "duplicate"; txHash: string }

/**
 * Payload the receiver hands the driver when it returns
 * `deferred("block-not-yet-available")`. The receiver is pure (no I/O on
 * the hint store); the driver owns the actual `upsertHint(...)` call so
 * it can coordinate the durable-write-before-cursor-advance ordering.
 */
export interface PendingHintWritePayload {
  txHash: string
  /** Verifier claims resolved at receive time. */
  claims: TransferEventClaimsEnvelope
  senderTag: string
  xmtpMessageId?: string
  memo?: string
  /** Token contract address (hex). Sourced from the wire payload's
   *  `content.token`. Used by the display-side poller to resolve token
   *  symbol/decimals when promoting a pending hint to a verified row. */
  tokenAddress: string
  tokenSymbol?: string
  tokenDecimals?: number
}

/**
 * Permanent rejection reasons. The wiring marks the message id as flushed
 * and never re-invokes the receiver for it.
 */
export type RejectReason =
  | "schema-invalid"
  | "no-tx-hash"
  | "no-sender-tag"
  /** TagService returned `null` — the registry has no record for the tag. */
  | "sender-tag-unknown"
  /** Step-8 authoritative post-verifier `event.to` check. The receiver-
   *  side pre-filter (step 4, formerly against `offchainEvent.recipient`)
   *  no longer exists under 2.0; this reason is emitted only when the
   *  verifier returns a decoded event whose `to` doesn't match the
   *  current account (adapter misconfiguration, defense-in-depth). */
  | "recipient-not-self"
  /** Emitted by the wiring after the soft-retry budget exhausts (M+1
   *  consecutive `verifier-rejected-transient` defers). */
  | "verifier-rejected-final"
  | "claims-mismatch"
  /** K-cap on verifier invocations per hook lifetime; defends against
   *  PXE-simulation DoS via XMTP spam. */
  | "rate-limited"

/**
 * Transient defer reasons. The wiring re-invokes the receiver on the next
 * poll. Each defer reason is bounded by a per-message retry budget.
 */
export type DeferReason =
  /** Verifier returned `false`. Soft-retried up to M=2 times before the
   *  wiring synthesizes `rejected("verifier-rejected-final")`. */
  | "verifier-rejected-transient"
  /** Verifier threw. Retried up to the overall N=5 budget. */
  | "verifier-threw"
  /** TagService.resolveL2 threw — ens-gateway outage, transient network. */
  | "tag-resolver-unavailable"
  /** Wallet locked / no current account. */
  | "no-account"
  /** Store write threw (other than `NoAccountError`). */
  | "store-write-failure"
  /** Node `getTxReceipt(txHash)` returned a receipt whose `blockNumber` is
   *  undefined (mempool / proposed-but-not-mined) OR the receiver's PXE
   *  has not yet scanned the including block. The receiver populates
   *  `pendingHint` on the deferred status; the driver writes the hint to
   *  `PendingReceiveHintStore` before advancing the cursor and the poller
   *  takes over re-verification. */
  | "block-not-yet-available"
  /** `node.getTxReceipt` threw — node RPC outage or transient network
   *  failure. Treated like other transient defers (no hint written;
   *  cursor stays unmoved). */
  | "node-unavailable"

// ---------------------------------------------------------------------------
// Pipeline input
// ---------------------------------------------------------------------------

/**
 * One decoded XMTP `AztecSendTransferContent` message plus the context the
 * receiver needs to verify and attribute it.
 *
 * `peerAddress` is captured for diagnostic / cross-reference purposes only
 * (e.g. `xmtpMessageId` mapping). It must NEVER appear in a conditional
 * that gates a store write — the on-chain `event.sender` (proven by the
 * verifier) is the only authority for sender identity.
 */
export type ReceiveInput = {
  content: AztecSendTransferContent
  /** XMTP peer Ethereum address. Diagnostic only — see JSDoc above. */
  peerAddress: string
  xmtpMessageId: string
  receivedAtMs: number
  currentAccount: { tag: string; l2Address: string; rollupId: string }
}
