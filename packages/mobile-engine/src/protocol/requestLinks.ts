/** Opening a request link, to pay what it asks. */
import type { EngineAmount } from "./activity"

/** The request a link asks the signed-in account to pay. */
export interface EngineLinkRequest {
  /** The payee's name, in its registered form, without the @. */
  tag: string
  /** Absent when the link asks for any amount. */
  amount?: EngineAmount
  note?: string
  /** The id the payment carries, by which the payee's wallet sees the request paid. */
  requestId: string
  /** The payee's L2 address as the link pins it, whole or its first bytes. */
  requesterPin?: string
  /** A bare pay page's request: any amount, made by the page for this opening. */
  standing: boolean
}

/**
 * Why a request link can't be paid. `expired`, `wrongNetwork` and `wrongToken`: the link's own
 * terms. `unknownPayee`: no account holds the name. `notUpgraded`: the name is still on a retired
 * rollup. `requesterMoved`: the name now names the payee's new address, as after a backup passkey
 * moved the account. `requesterChanged`: it names an account that never held the address the link
 * pins. `requesterMismatch`: it names another address, and its history could not be read.
 * `unreadable`: the text is no request link, or a pay page whose request names another payee.
 */
export type EngineRequestProblem =
  | "expired"
  | "wrongNetwork"
  | "wrongToken"
  | "unknownPayee"
  | "notUpgraded"
  | "requesterMoved"
  | "requesterChanged"
  | "requesterMismatch"
  | "unreadable"

/**
 * What opening a request link gave. `pending`: the link can't open yet. With no account signed in,
 * the state's `pendingLink` marks it until one has. With one, a short link's transaction has not
 * landed within ten minutes. Opening it again tries again.
 */
export type EngineRequestOpening =
  | { request: EngineLinkRequest }
  | { problem: EngineRequestProblem }
  | { pending: true }

export interface RequestLinkRequests {
  /**
   * Reads a request link (`/pay/<name>`, `/request#…` or `/r#…`) for the signed-in account to pay,
   * in place of the open link, which closes. A short link is looked up on chain first, every 5 s.
   * It sends nothing and never logs the link.
   */
  openRequestLink: { params: { url: string }; result: EngineRequestOpening }
}
