/**
 * Receive's code: the one request link anyone can pay, which the page keeps until it is paid, as
 * the web wallet's Receive keeps it (REQ.7).
 */

import type { EngineAmount } from "./activity"

/** A private payment the code took, shown until Show code. */
export interface EngineCodePayment {
  /** What the receive that paid the code moved. */
  amount: EngineAmount
  /** A payment from an Ethereum wallet waits on the code's deposit address (REQ.9). */
  via: "private"
  /** Who paid: a contact's name, or the payer's @name. Absent when the transfer named nobody. */
  payer?: string
  /** The payer is a full contact now. Present with `payer`. */
  added?: boolean
}

/** The account's live code, minted for seven days and minted anew before a payer finds it stale. */
export interface EngineReceiveCode {
  /** The link the code shares and its QR shows: `<wallet>/pay/<name>#…`. */
  url: string
  /** `atomic` is "0" for a code of any amount. */
  amount: EngineAmount
  note?: string
  /** In ms since 1970. */
  expiresAt: number
  /** The code was paid. The fields above are then the paid code's, until `showNextCode`. */
  paid?: EngineCodePayment
}

/** The amount and note a code asks for, as the person typed them. */
export interface ReceiveCodeForm {
  /** Dollars as decimal text; blank asks for any amount. */
  amount: string
  /** At most `PAYMENT_REQUEST_NOTE_MAX_LEN` characters. */
  note?: string
}

export interface ReceiveCodeRequests {
  /** Mints the code anew with the amount and note. Refused until the account's name is active. */
  setReceiveCode: { params: ReceiveCodeForm; result: null }
  /** Drops the code's amount and note, as the web wallet's Receive opens. A plain code stays. */
  clearReceiveCode: { params: null; result: null }
  /** Leaves the paid state for the code minted after the payment. */
  showNextCode: { params: null; result: null }
}
