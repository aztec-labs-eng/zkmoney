/** Paying a name, making a paylink and asking with a request link. */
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
}

export interface Payment {
  /** Decimal text in whole tokens, such as "12.50". A request link may leave it blank. */
  amount: string
  /** Travels with the payment, for whoever receives it. */
  note?: string
}

/** A paylink's amount and note. */
export interface PaylinkPayment extends Payment {
  /**
   * Gift the link one sponsored transaction out of the account's allowance, so someone with no
   * account can claim it, as `voucherAvailable` said it can. A link is still made without one.
   */
  voucher?: boolean
}

/** A transaction the node has taken. It is not in a block yet. */
export interface Sent {
  txHash: string
}

/** The steps before the node has a payment's transaction. */
export type PaymentRunningStep =
  /** The page reads the payee, the fee and the token's co-signer, and builds the transaction. */
  | "preparing"
  /** The page asked the app for the passkey's signature over the transaction's hash. */
  | "passkey"
  /** The signature checked out, and the page proves. A page that proves with bb.js sends here too. */
  | "proving"
  /** The app's native prover returned the proof, and the page sends the transaction. */
  | "sending"

export type PaymentStep = PaymentRunningStep | "sent" | "settled" | "failed"

/**
 * The payment the account runs, or the last it ran, from its request until its transaction is in a
 * block (docs/mobile/README.md, "Paying and requesting"). A closed passkey sheet sends nothing and
 * leaves no payment.
 */
export type EnginePayment = {
  /** The request that pays: a send to a name, or a paylink. */
  kind: BusyWork
  /** Decimal text in whole tokens, as the request gave it. */
  amount: string
  /** Whom a send pays, in its registered form without the @. */
  tag?: string
  /** When the step began, in ms since the epoch, by the phone's clock. */
  since: number
} & (
  | {
      step: PaymentRunningStep
      /**
       * Only in `preparing`: the sdk holds the payment until the last one's transaction is in a
       * block, for up to five minutes.
       */
      waitsForLast?: true
    }
  /** The node has the transaction. It is not in a block yet. */
  | { step: "sent"; txHash: string }
  /**
   * `inBlock` when the transaction is in a block, and the page takes the next payment. False once
   * five minutes passed with the transaction neither in a block nor dropped: the page still watches
   * it and takes no payment, until it is in one, settled again, or reverted or dropped, failed.
   */
  | { step: "settled"; txHash: string; inBlock: boolean }
  /** `during` is the step it failed in: a transaction the node dropped fails during `sent`. */
  | {
      step: "failed"
      during: PaymentRunningStep | "sent"
      failure: EngineFailure
      txHash?: string
    }
)

export interface PaymentRequests {
  /** Reads the account a name is registered to. It sends nothing. */
  findTag: { params: TagQuery; result: FoundTag }
  /**
   * Sends the amount to the account `tag` names, and adds them to the contact book. It asks the
   * app for one signature.
   */
  send: { params: Payment & TagQuery; result: Sent }
  /**
   * Whether a paylink made now can carry a voucher. Never fails: false when it cannot be read in
   * time. It sends nothing.
   */
  voucherAvailable: { params: null; result: boolean }
  /** Puts the amount in a link that whoever holds it can claim. It asks for one signature. */
  createPaylink: { params: PaylinkPayment; result: Sent & { url: string } }
  /** A link that asks for the amount, or for any amount when it is blank. It sends nothing. */
  createRequestLink: { params: Payment; result: { url: string } }
}
