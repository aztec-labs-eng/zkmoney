/** Paying a name, making a paylink and asking with a request link. */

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

/**
 * Why the chain refused a take-back, which sent nothing and left the link as it was:
 * `paylink.claimed` when someone claimed it first, and `paylink.windowClosed` when chain time left
 * the window the take-back needed, such as a cancel whose window closed before it could land.
 */
export type TakeBackRefusal = "paylink.claimed" | "paylink.windowClosed"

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
  /**
   * Takes back the funds of a link the account made, by the `id` of its activity item: a cancel
   * while its `recovery` says `cancel`, else a reclaim once it expires. It asks for one signature,
   * and fails with a `TakeBackRefusal` code when the chain refuses it.
   */
  recoverPaylink: { params: { id: string }; result: Sent }
  /** A link that asks for the amount, or for any amount when it is blank. It sends nothing. */
  createRequestLink: { params: Payment; result: { url: string } }
}
