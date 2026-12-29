/** Paying a name, making a paylink, and asking with a request link or a request to a contact. */
import type { EngineFailure } from "../protocol"
import type { BusyWork } from "./lifecycle"

/** A passkey's signature over a transaction's hash, as iOS returns it. Bytes are hex. */
export interface PasskeySignature {
  authenticatorData: string
  clientDataJSON: string
  /** ASN.1 DER. */
  signature: string
}

/** A name as the user typed it, with or without its @. */
export interface TagQuery {
  tag: string
}

export interface FoundTag {
  /** The name in its registered form, without the @. */
  tag: string
  /** Whether it names an account on this rollup that a payment can go to. */
  payable: boolean
  /** The account it names, when it is payable. */
  address?: string
  /** It names an account still on a retired rollup, which a payment would not reach. */
  notUpgraded?: true
}

export interface Payment {
  /** Decimal text in whole tokens, such as "12.50". A request link may leave it blank. */
  amount: string
  /** Travels with the payment, for whoever receives it. */
  note?: string
}

/** Asking a contact for an amount. The amount is never blank. */
export interface ContactRequest extends Payment {
  /** The contact's name, with or without its @. */
  tag: string
}

/** A transaction its Operation holds the hash of. It is not in a block yet. */
export interface Sent {
  txHash: string
}

/** The steps before a payment's Operation holds its transaction's hash. */
export type PaymentRunningStep =
  /** The page reads the payee, the fee and the token's co-signer, and builds the transaction. */
  | "preparing"
  /** The page asked the app for the passkey's signature over the transaction's hash. */
  | "passkey"
  /** The signature checked out, and the page proves. A page that proves with bb.js sends here too. */
  | "proving"
  /** The app's native prover returned the proof, and the page sends the transaction. */
  | "sending"

/**
 * The payment the page runs, or ran last, as far as only the page knows it: its steps before its
 * Operation holds the transaction's hash, a paylink's address, and a failure its Operation never
 * recorded. The app joins it with the account's Operations, which say how the transaction ended
 * (internal-docs/mobile/README.md, "Paying and requesting"). A closed passkey sheet sends nothing and leaves
 * no payment.
 */
export interface PaymentRun {
  /** The request that pays: a send to a name, a paylink, a paylink's claim, or a withdrawal. */
  kind: BusyWork
  /** The `flow` of the Operation the payment records. */
  flow: string
  /**
   * Decimal text in whole tokens, as the request gave it, with a withdrawal's `gas` on top. A
   * paylink's claim that also paid for the account's @tag says what the account got, once it landed.
   */
  amount: string
  /** Whom a send pays, or who sent a claimed paylink, in its registered form without the @. */
  tag?: string
  /** The contact's request a send pays, so Try again pays that request again. */
  requestId?: string
  /**
   * The account the request link a send pays was made for, so Try again checks it again. A send
   * that paid a request, rebuilt from an earlier page's Operation, carries the address it paid.
   */
  requesterPin?: string
  /** The Ethereum address a withdrawal pays. */
  address?: string
  /** The chain a withdrawal lands on beside Ethereum. */
  chainId?: number
  /** The part of `amount` that lands as ETH, in DAI base units, so Try again takes it off first. */
  gas?: string
  /** A Savings move's direction: `in` adds to Savings, `out` moves to the wallet. */
  move?: "in" | "out"
  /** A Savings move's vault, an `EngineSavingsLine` id, so Try again moves through it again. */
  vault?: string
  /** When the page began it, in ms since the epoch. Its Operation starts at or after this. */
  startedAt: number
  /** The last step the page heard, and when it began. */
  step: PaymentRunningStep
  since: number
  /**
   * Only in `preparing`: the sdk holds the payment until the last one's transaction is in a block,
   * for up to five minutes.
   */
  waitsForLast?: true
  /** From `passkey` on: the phone key, not the passkey, is asked to sign. */
  phoneKey?: true
  /** A paylink's address, from when the create names it, before its passkey prompt. */
  url?: string
  /** Why it failed, in `step`. Its Operation, when it has one, may say so too. */
  failure?: EngineFailure
  /**
   * An earlier page ran it, and this page rebuilt it from its Operation after the page or the app
   * restarted. `since` is then when its proof began, the nearest the Operation tells to when the
   * node took it.
   */
  restored?: true
}

/**
 * A payment the person confirmed while the last one waited for its block. The app asks the page
 * for it once that one lands (internal-docs/mobile/README.md, "Paying and requesting").
 */
export interface QueuedPayment {
  kind: BusyWork
  /** Decimal text in whole tokens, as the person typed it, with a withdrawal's `gas` on top. */
  amount: string
  /** Whom a send pays, in its registered form without the @. */
  tag?: string
  /** The contact's request a send pays, so Try again pays that request again. */
  requestId?: string
  /** The account the request link a send pays was made for, so Try again checks it again. */
  requesterPin?: string
  /** The Ethereum address a withdrawal pays. */
  address?: string
  /** The chain a withdrawal lands on beside Ethereum. */
  chainId?: number
  /** The part of `amount` that lands as ETH, in DAI base units, so Try again takes it off first. */
  gas?: string
}

/**
 * Where a request link's short form stands: `idle` until its first hand-out, `publishing` while
 * its one sponsored transaction runs, `ready` once a block holds it, and `failed`, after which the
 * next hand-out shares and publishes a fresh short link.
 */
export type ShortLinkStatus = "idle" | "publishing" | "ready" | "failed"

/** The request link Receive shows, as the web's Receive shows its code. */
export interface RequestLinkShare {
  /** Its Activity item's, as `createRequestLink` replied. */
  id: string
  /** What Copy and Share hand out: its short form while the page can publish one, else the link. */
  url: string
  /** What the code holds: the link itself until its short form is published. */
  qrUrl: string
  status: ShortLinkStatus
}

export interface PaymentRequests {
  /** Reads the account a name is registered to. It sends nothing. */
  findTag: { params: TagQuery; result: FoundTag }
  /**
   * A link that asks for the amount, or for any amount when it is blank. It sends nothing. `id` is
   * its Activity item's.
   */
  createRequestLink: { params: Payment; result: { url: string; id: string } }
  /**
   * Hands out the request link `createRequestLink` made last, as `id` names it, and replies with
   * the URL to copy or share. The first hand-out publishes the link's short form: one sponsored
   * transaction with no passkey, which the bell lists only if it fails. `requestLink` follows it.
   */
  shareRequestLink: { params: { id: string }; result: { url: string } }
  /**
   * Sends the contact a request over XMTP, as the web wallet's, and lists it as an outgoing
   * request once it reached them. It fails while the account's XMTP client is not running.
   */
  requestFromContact: { params: ContactRequest; result: null }
  /**
   * Stops the request `requestFromContact` is sending, for a request sheet that closed under it: the
   * request fails `aborted` unless it already went.
   */
  abandonContactRequest: { params: null; result: null }
  /**
   * `hold` keeps the queued payment in the account's records until the app asks for one, so a restart
   * of the page or the app that drops it can say so (`EngineAccount.dropped`). `forget` takes it
   * out, for a queued payment the person cancelled. It sends nothing.
   */
  queueAction: {
    params: ({ action: "hold" } & QueuedPayment) | { action: "forget" }
    result: null
  }
  /**
   * Runs `send` up to its passkey while the person reviews it, so a `send` with the same params
   * starts at the passkey. Without `send`, drops the one prepared. It sends nothing.
   */
  prepareSend: { params: { send?: Payment & TagQuery }; result: null }
}
