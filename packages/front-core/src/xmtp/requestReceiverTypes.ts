/**
 * Types for the payment-request receiver. Pure ports — mounts inject store / binding / verification adapters.
 */

import type {
  AztecPaymentRequestContent,
  AztecPotJoinContent,
  AztecPotPaidContent,
  AztecPotPayoutTicketContent,
  AztecPotSignatureContent,
} from "@obsidion/sdk"
import type { GroupLedgerWireKind } from "../core/services/groups/ledgerWire.js"
import type { PotKind } from "../core/potKind.js"

/** Store writes the receiver needs. */
export interface RequestStoreWrites {
  /** Insert incoming row; `inserted: false` = duplicate `requestId`. */
  addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }>
  /** The payer turned the request down; `applied: false` = missing row or not pending. */
  decline(requestId: string): Promise<{ applied: boolean }>
  /** The invitee joined; `patch` carries the joiner's pot-signing pubkey and account address.
   * `applied: false` = missing row or not pending. Absent where pots are not received. */
  accept?(
    requestId: string,
    patch?: { signingPubkey?: string; joinerL2Address?: string },
  ): Promise<{ applied: boolean }>
  /** Row lookup for the binding gate. Required when a binding resolver is wired. */
  findById?(requestId: string): Promise<StoredRequestView | null>
  /** Invite-link join: insert an already-accepted invite row for a member the creator never
   * announced to. `inserted: false` = the join key already exists. */
  addLinkJoin?(input: LinkJoinInput): Promise<{ inserted: boolean }>
  /** A group roster re-announcement: the newer link replaces the requester's own stored row. */
  replaceGroupLink?(
    requestId: string,
    requesterTag: string,
    link: string,
  ): Promise<{ applied: boolean }>
  /** What one of this wallet's own `request` messages, sent from another of its devices, adds here.
   * `null` when it adds nothing. */
  recordOwnRequest?(input: IncomingRequestInput): Promise<{ inserted: boolean } | null>
}

/** This wallet as its own messages must claim it. */
export interface OwnAuthor {
  tag: string
  l2Address: string
}

/** This wallet's XMTP inbox and identity; `null` while locked or nameless. */
export interface OwnInboxResolver {
  resolveOwnInbox(): Promise<(OwnAuthor & { inboxId: string }) | null>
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
 * A tag's Registry bootstrap address (fresh manifest, not contact cache).
 * `null` if unresolved; throw on transport failure → receiver defers.
 */
export interface RequestTagBindingResolver {
  resolveXmtpBinding(tag: string): Promise<string | null>
}

/** Who may send new requests. A throw admits: the UI filters by sender again. */
export interface RequestSenderPolicy {
  admitsRequester(tag: string): Promise<boolean>
}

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
 * sender's binding before persisting. `own` is set only when this wallet's own inbox sent it.
 */
export interface PotSignatureIngestLike {
  ingest(
    content: AztecPotSignatureContent,
    senderXmtpAddresses: readonly string[] | undefined,
    own?: OwnAuthor,
  ): Promise<RequestReceiveStatus>
}

/** Verified ingestion of `pot-join` attestations (`PotJoinIngest`). */
export interface PotJoinIngestLike {
  ingest(
    content: AztecPotJoinContent,
    senderXmtpAddresses: readonly string[] | undefined,
    own?: OwnAuthor,
  ): Promise<RequestReceiveStatus>
}

/** Verified ingestion of the pot savings messages (`PotSavingsIngest`). */
export interface PotSavingsIngestLike {
  ingest(
    content: AztecPotPayoutTicketContent | AztecPotPaidContent,
    senderXmtpAddresses: readonly string[] | undefined,
    own?: OwnAuthor,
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
    senderXmtpAddresses: readonly string[] | undefined,
    own?: OwnAuthor,
  ): Promise<RequestReceiveStatus>
}

/** One decoded `AztecPaymentRequestContent` message. */
export interface RequestReceiveInput {
  content: AztecPaymentRequestContent
  /** Every address on the DM peer's inbox; empty if unresolvable. Used by the tag check. */
  senderXmtpAddresses?: readonly string[]
  /** The authenticated sending inbox (`InboxMessage.senderInboxId`). */
  senderInboxId?: string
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
  /** The claimed tag's bootstrap address is not on the peer's inbox. */
  | "sender-binding-mismatch"
  /** The claimed tag does not resolve on the Registry yet (not found, or on a stale rollup). */
  | "sender-unresolved"
  /** No pot-signature ingestion is wired on this mount. */
  | "pot-signatures-unavailable"
  /** The pot address is not one this device holds a link for. */
  | "unknown-pot"
  /** Slot outside the roster, a malformed proposal or hash mismatch, or the Schnorr check failed. */
  | "invalid-pot-signature"
  /** No pot-join ingestion is wired on this mount. */
  | "pot-joins-unavailable"
  /** Slot or member outside the roster, or the Schnorr check failed. */
  | "invalid-pot-join"
  /** No pot savings ingestion is wired on this mount. */
  | "pot-savings-unavailable"
  /** A ticket or address outside the roster, expired, or not signed by the slot's pot key. */
  | "invalid-pot-savings"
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
  /** The sender policy refused the requester. */
  | "sender-not-admitted"
  /** This wallet sent it from another device, and this device has nothing to add from it. */
  | "own-message"

export type RequestDeferReason =
  | "store-write-failure"
  /** Binding resolver threw (transport); retryable. */
  | "binding-resolver-unavailable"
  /** The pot roster or chain binding could not be read yet (asset layer not ready); retryable. */
  | "pot-verifier-unavailable"
  /** The group roster could not be read yet; retryable. */
  | "group-roster-unavailable"
