/** The account's payment requests: the ones it made and the ones made to it. */

import type { Counterparty, EngineAmount } from "./activity"

/** A request's state: an unpaid one past its expiry is expired. */
export type EngineRequestStatus = "pending" | "fulfilled" | "declined" | "cancelled" | "expired"

/** A payment request, as the account's lists show it. Not a request of the bridge's. */
export interface EngineRequest {
  id: string
  /** Made by the account, or made to it. */
  direction: "outgoing" | "incoming"
  /** Sent to a contact, or a link anyone can pay. */
  kind: "contact" | "link"
  /** The contact's name: who was asked, or who asks. Absent on a link. */
  tag?: string
  /** `atomic` is "0" for a request of any amount. */
  amount: EngineAmount
  note?: string
  status: EngineRequestStatus
  /** In ms since 1970, as `expiresAt` and `remindedAt`. */
  createdAt: number
  expiresAt?: number
  /** The link to share, for a link the account made. */
  url?: string
  /** Its short link, once published: shared in place of `url`. */
  shortUrl?: string
  /** Who paid a request the account made, when a transfer paid it. */
  payer?: Counterparty
  /** When the account last reminded the payer. */
  remindedAt?: number
  /** Made to the account by someone outside its contacts. */
  fromNonContact?: true
}

/** The account's requests, newest first. */
export interface EngineRequestLists {
  sent: EngineRequest[]
  /** Empty while the contacts are not read, so none shows from the wrong person. */
  received: EngineRequest[]
  /** How many requests from people outside the contacts wait. */
  nonContact: number
  /** False until the page has read the requests, their payments and the contacts. */
  complete: boolean
  /** The contacts could not be read, so the requests made to the account are hidden. */
  unavailable: boolean
}
