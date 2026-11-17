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
  /** Why it is not payable, when that is known: its account is still on a retired rollup. */
  reason?: "notUpgraded"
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

/** The request a send pays, as the request it was opened from names it. */
export interface PaidRequest {
  /** Rides the transfer's metadata, so the requester's wallet sees the request paid. */
  requestId?: string
  /**
   * The requester's address, whole from a link or its first characters from a Receive code. The
   * send refuses when the name no longer resolves to it.
   */
  requesterPin?: string
}

/** A transaction the node has taken. It is not in a block yet. */
export interface Sent {
  txHash: string
}

export interface PaymentRequests {
  /** Reads the account a name is registered to. It sends nothing. */
  findTag: { params: TagQuery; result: FoundTag }
  /**
   * Sends the amount to the account `tag` names, and adds them to the contact book once it is in a
   * block. It asks the app for one signature. An amount over the limit per send fails with
   * `send.overLimit`, a name still on a retired rollup with `contact.notUpgraded`, and a name
   * that no longer resolves to the request's `requesterPin` with `contact.requestMismatch`, before
   * the signature is asked.
   */
  send: { params: Payment & TagQuery & PaidRequest; result: Sent }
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
