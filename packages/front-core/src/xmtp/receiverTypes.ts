/**
 * Public type surface for the XMTP transfer receiver pipeline.
 *
 * Lives in `@obsidion/front-core` alongside the broadcaster types
 * (`./types.ts`). The receiver runs in front-core but the verifier and tag
 * resolver implementations live in `wallet-mobile/src/backend/xmtp/`. To
 * keep front-core free of `@aztec/*` runtime imports, the verifier interface
 * exchanges *primitive* envelope shapes (hex strings, stringified bigints,
 * numbers) rather than `Fr` / `AztecAddress` / `TxHash` instances. The
 * mobile-side `TokenServiceVerifierAdapter` parses primitives into sdk
 * runtime types at the seam.
 */

import type { AztecSendTransferContent } from "@obsidion/sdk"
import type { TokenTransaction } from "../types/transactions"
import { TokenInTxService } from "src/types/tokens"

// ---------------------------------------------------------------------------
// Envelopes — primitive shapes exchanged across the verifier seam
// ---------------------------------------------------------------------------

/**
 * JSON-safe shape of an offchain transfer event. Mirrors
 * `EncodedOffchainEvent` in `@obsidion/sdk/src/xmtp/offchainEventMapping.ts`
 * but uses primitive TypeScript types only so front-core stays free of
 * `@aztec/*` runtime imports.
 */
export type OffchainTransferEnvelope = {
  /** Ciphertext field elements, each as a `0x`-prefixed hex string. */
  ciphertext: string[]
  /** Recipient L2 address as hex. Attacker-controlled until verified. */
  recipient: string
  /** Token contract address as hex. */
  contractAddress: string
  /** Transaction hash as hex. */
  txHash: string
  /** Stringified bigint of the anchor block timestamp. */
  anchorBlockTimestamp: string
  /**
   * Block number from the wire payload.
   *  Since we don't know exactly the block number that the tx will be included in.
   *  We give them the current blocknumber, and the recipient can poll onwards from there.
   */
  blockNumber: number
}

/**
 * Claims the receiver passes to the verifier alongside the envelope.
 * Every field gets cryptographically proven equal to the on-chain
 * `TransferEvent` when the verifier returns `{ ok: true }`.
 */
export type TransferEventClaimsEnvelope = {
  /** Sender L2 address, resolved by the receiver from the payload's
   *  `senderTag` via the tag registry. */
  sender: string
  /** Recipient L2 address — the current account's L2 address. */
  recipient: string
  /** Raw bigint amount (stringified) — `useRawAmount: true` is mandated. */
  amount: string
  /** Block number from the envelope. */
  blockNumber: number
  /** Transaction hash from the envelope. Always supplied (no optional). */
  txHash: string
  /** Always `true` — see plan Decision (`useRawAmount` mandate). */
  useRawAmount: true
}

/**
 * What the receiver records once the verifier confirms the on-chain event.
 * Every field is cryptographically proven equal to the matching on-chain
 * `TransferEvent` field via the verifier's internal cross-checks.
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
 * (`TokenServiceVerifierAdapter`) parses the primitive envelope into sdk
 * runtime types and calls
 * `TokenService.consumeTransferEventAndVerifyClaims` against the local
 * PXE. The receiver maps the discriminated result onto its own
 * `ReceiveStatus` taxonomy.
 */
export interface ITokenTransferVerifier {
  verify(
    message: OffchainTransferEnvelope,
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
  /** Sender's payload (carries the hint `blockNumber`). */
  hintPayload: OffchainTransferEnvelope
  /** Verifier claims resolved at receive time. */
  claims: TransferEventClaimsEnvelope
  senderTag: string
  xmtpMessageId?: string
  memo?: string
  tokenSymbol?: string
  tokenDecimals?: number
}

/**
 * Permanent rejection reasons. The wiring marks the message id as flushed
 * and never re-invokes the receiver for it.
 */
export type RejectReason =
  | "schema-invalid"
  | "no-offchain-event"
  | "no-sender-tag"
  /** TagService returned `null` — the registry has no record for the tag. */
  | "sender-tag-unknown"
  /** Either the cheap pre-filter (payload-claimed recipient) OR the
   *  authoritative post-verifier `event.to` check. The reason is shared
   *  because the meaning to a downstream observer is the same. */
  | "recipient-not-self"
  /** Emitted by the wiring after the soft-retry budget exhausts (M+1
   *  consecutive `verifier-rejected-transient` defers). */
  | "verifier-rejected-final"
  | "claims-mismatch"
  /** K-cap on verifier invocations per hook lifetime; defends against
   *  PXE-simulation DoS via XMTP spam. */
  | "rate-limited"
  /** Hint store rejected insertion at cap boundary (per-sender or total).
   *  Terminal — cursor advances, message discarded; the hint never lands.
   */
  | "hint-cap-exceeded"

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
