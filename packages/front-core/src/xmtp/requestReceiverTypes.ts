/**
 * Types for the payment-request receiver. Pure ports — mounts inject store / binding / verification adapters.
 */

import type { AztecPaymentRequestContent, AztecPotSignatureContent } from "@obsidion/sdk"
import type { GroupLedgerWireKind } from "../core/services/groups/ledgerWire.js"
import type { PotKind } from "../core/potKind.js"

/** Store writes the receiver needs. */
export interface RequestStoreWrites {
  /** Insert incoming row; `inserted: false` = duplicate `requestId`. */
  addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }>
  /** Terminal status flip; `applied: false` = missing row or monotonic reject. `patch` rides
   * the flip (on an accept: the joiner's pot-signing pubkey and account address). */
  applyStatus(
    requestId: string,
    status: RequestTerminalStatus,
    txHash?: string,
    patch?: { signingPubkey?: string; joinerL2Address?: string },
  ): Promise<{ applied: boolean }>
  /** Row lookup for binding / verification. Required when those ports are wired. */
  findById?(requestId: string): Promise<StoredRequestView | null>
  /** Remember an unverified fulfilment tx for the reconciler; does not change status. */
  recordFulfillmentClaim?(requestId: string, txHash: string): Promise<void>
  /** Invite-link join: insert an already-accepted invite row for a member the creator never
   * announced to. `inserted: false` = the join key already exists. */
  addLinkJoin?(input: LinkJoinInput): Promise<{ inserted: boolean }>
}

/** An invite-link joiner: their tag (binding-verified), pot-signing pubkey, and account address. */
export interface LinkJoinInput {
  requestId: string
  joinerTag: string
  networkId: string
  signingPubkey?: string
  /** The joiner's own L2 account address, validated at ingestion. Absent when they did not state
   * one, or stated a malformed one; the creator then falls back to tag resolution. */
  joinerL2Address?: string
  /** Pot or group; the row keeps it so the UI can tell the two invites apart. */
  potKind?: PotKind
}

/** Row fields the receiver reads for bind / verify. */
export interface StoredRequestView {
  contactTag: string
  direction: "outgoing" | "incoming"
  /** Display amount when atomic fields are absent. */
  amount?: number
  amountAtomic?: string
  tokenDecimals?: number
  tokenAddress?: string
}

/**
 * Registry XMTP binding for a tag (fresh manifest, not contact cache).
 * `null` if unresolved; throw on transport failure → receiver defers.
 */
export interface RequestTagBindingResolver {
  resolveXmtpBinding(tag: string): Promise<string | null>
}

export type RequestTerminalStatus = "fulfilled" | "declined" | "accepted"

/** Fields for an incoming request row. */
export interface IncomingRequestInput {
  requestId: string
  /** Requester's Aztec tag (payee / contact key). */
  requesterTag: string
  /** Raw amount in base units; `"0"` = any amount. */
  amountAtomic: string
  decimals: number
  tokenAddress: string
  tokenSymbol?: string
  networkId: string
  note?: string
  /** Paylink URL the request points at (e.g. a shared-pot link). */
  link?: string
  /** Marks the request as a shared-pot invitation rather than a bill. */
  invite?: string
  /** Pot invites: the payout policy (`SplitPayoutMode`). */
  potMode?: string
  /** Pot or group; the row keeps it so the UI can tell the two invites apart. */
  potKind?: PotKind
  /** The pot's or group's user-given name, already sanitized for display. */
  potName?: string
  expiresAt?: number
}

/**
 * Verified ingestion of `pot-signature` messages. The receiver routes to it; the implementation
 * (`PotSignatureIngest`) checks the signature against the pot's committed roster pubkey and the
 * sender's binding before persisting.
 */
export interface PotSignatureIngestLike {
  ingest(
    content: AztecPotSignatureContent,
    senderXmtpAddress: string | null | undefined,
  ): Promise<RequestReceiveStatus>
}

/**
 * Verified ingestion of the group-ledger messages. The receiver routes to it; the implementation
 * (`GroupLedgerIngest`) checks the roster, the sender binding and the entry's own signature before
 * persisting.
 */
export interface GroupLedgerIngestLike {
  ingest(
    content: unknown,
    senderXmtpAddress: string | null | undefined,
  ): Promise<RequestReceiveStatus>
}

/** One decoded `AztecPaymentRequestContent` message. */
export interface RequestReceiveInput {
  content: AztecPaymentRequestContent
  /** DM peer XMTP address, or null if unresolvable. Used by the binding check. */
  senderXmtpAddress?: string | null
}

/**
 * Receiver result — never thrown.
 * Driver advances on accepted | duplicate | ignored; holds only on deferred.
 */
export type RequestReceiveStatus =
  | { status: "accepted"; kind: AztecPaymentRequestContent["kind"] | GroupLedgerWireKind }
  | { status: "duplicate" }
  | { status: "ignored"; reason: RequestIgnoreReason }
  | { status: "deferred"; reason: RequestDeferReason }

export type RequestIgnoreReason =
  | "no-matching-request"
  /** Peer ≠ Registry XMTP binding for the claimed tag. */
  | "sender-binding-mismatch"
  /** Fulfilled flip on a non-outgoing row. */
  | "not-outgoing"
  /** Verified tx token/amount does not satisfy the request. */
  | "fulfillment-mismatch"
  /** No pot-signature ingestion is wired on this mount. */
  | "pot-signatures-unavailable"
  /** The pot address is not one this device holds a link for. */
  | "unknown-pot"
  /** Slot outside the roster, hash/amounts mismatch, or the Schnorr check failed. */
  | "invalid-pot-signature"
  /** No group-ledger ingestion is wired on this mount. */
  | "group-ledger-unavailable"
  /** The group id is not one this device holds a roster for. */
  | "unknown-group"
  /** The sender, the payer, or a split member is outside the group's roster. */
  | "not-a-group-member"
  /** Undecodable, self-inconsistent, or the Schnorr check over the canonical message failed. */
  | "invalid-group-entry"
  /** The proposed round is not what this device's own ledger implies, or the paid edge is not one
   * the round calls for. */
  | "settlement-plan-mismatch"

export type RequestDeferReason =
  | "store-write-failure"
  /** Binding resolver threw (transport); retryable. */
  | "binding-resolver-unavailable"
  /** The pot roster or chain binding could not be read yet (asset layer not ready); retryable. */
  | "pot-verifier-unavailable"
  /** The group roster could not be read yet; retryable. */
  | "group-roster-unavailable"
