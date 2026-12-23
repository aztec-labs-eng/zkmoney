/** The account's contact book. */

import type { TagQuery } from "./payments"

/** Someone in the account's contact book. */
export interface EngineContact {
  /** Their registered name, without the @. Every request names them by it. */
  tag: string
  /** What the user calls them: their tag until the user renames them. */
  name: string
  /** Their L2 address. */
  address: string
  /** The wallet filed them from a transfer, and the user has not added them. */
  autoAdded?: true
}

/** An Ethereum wallet the account withdrew to or deposited from. */
export interface EngineL1Wallet {
  address: string
  /** What the user, ENS or ether.fi calls it; absent while only its address names it. */
  name?: string
}

/** The account's contact book. */
export interface EngineContacts {
  /** In the order they joined the book. */
  all: EngineContact[]
  /** The most recently used first. */
  l1Wallets: EngineL1Wallet[]
  /** The tags of the contacts the account last paid or was paid by, newest first. */
  recent: string[]
  /** False until the page has read the book and the transfers, so an empty list may not be empty yet. */
  complete: boolean
}

/**
 * One bubble in a person's chat: front-core's `selectContactChat` in wallet-features'
 * `chatMessageOf` and `roleBubbleOf` words.
 */
export interface ChatLine {
  id: string
  /** The day it falls on, which heads that day's first bubble: "03 February". */
  day: string
  /** "11:15", or the transfer's state. */
  time: string
  /** Signed dollars, such as "+$25.23". A request's, and a paid request's, has no sign. */
  amount: string
  memo?: string
  /** `right` is the user's own. */
  side: "left" | "right"
  /** In the pill: Sent, Received, Pending, Owes you, You owe, Paid, Declined. */
  label: string
  icon: "reply" | "forward" | "clock" | "clock-outline" | "reply-slash" | "check"
  /** Declined or failed: tinted red. */
  error: boolean
  /** Its amount is struck: a declined request, a failed or cancelled transfer. */
  struck: boolean
  /** By the time: a spinner while the proof runs, one tick once the node has it, two once mined. */
  tick: "none" | "proving" | "sent" | "mined"
  /** A request the user paid. */
  settled: boolean
  /** The Activity item the bubble opens. */
  activity?: string
  /** An open request. Its bubble opens the request's sheet, where the user answers it. */
  request?: ChatRequest
}

/** An open request in a chat. */
export interface ChatRequest {
  id: string
  /** The contact asked the user; else the user asked them. */
  incoming: boolean
  /** What it asks for, as an amount field reads it: "10.5". */
  amount: string
  note?: string
  /**
   * Where the message about it stands, as wallet-features' `requestPostState`: a request the user
   * sent is on its way or can be sent again, or the user's decline is on its way.
   */
  post?: "sending" | "failed" | "declining"
}

/** A request from someone outside the contact book. */
export interface NonContactRequest {
  id: string
  /** Who sent it, whose chat holds it. */
  tag: string
}

/** Each person's chat, by their tag. */
export interface EngineChats {
  /** By lowercase tag: every contact, everyone a transfer names, and everyone a request names. */
  byTag: Record<string, ChatLine[]>
  /**
   * The open requests from people outside the contact book, newest first, as the web's inbox for
   * them lists them. Each is open in its sender's chat. Empty until the contacts and the requests'
   * payments are read.
   */
  nonContact: NonContactRequest[]
  /** False until the page has read what it stored, so an empty chat may not be empty yet. */
  complete: boolean
}

/** Someone a search found, as the app showed them. */
export interface FoundContact {
  tag: string
  address: string
}

/** A contact's new name. A blank one names them by their tag again. */
export interface ContactName extends TagQuery {
  name: string
}

/** A wallet's new name. A blank one names it by its address again. */
export interface L1WalletName {
  address: string
  name: string
}

export interface ContactRequests {
  /**
   * Adds someone to the contact book, while the registry still names the address the app showed.
   * "changed" when it names another now.
   */
  addContact: { params: FoundContact; result: "added" | "changed" }
  renameContact: { params: ContactName; result: null }
  /** Takes a contact out of the book. Their transfers stay in the activity. */
  removeContact: { params: TagQuery; result: null }
  /**
   * wallet-features' `declineRequestById`: tells the contact in the background, and the request
   * closes once that lands. False when it is no longer open.
   */
  declineRequest: { params: { id: string }; result: boolean }
  /**
   * wallet-features' `cancelRequestById`: the page stops showing it. The payer of one sent to a
   * contact isn't told, so their copy stays open.
   */
  cancelRequest: { params: { id: string }; result: boolean }
  /**
   * The payment that a request's payer says they made another way arrived: the request reads paid.
   * False when it is no longer open.
   */
  confirmRequest: { params: { id: string }; result: boolean }
  /** wallet-features' `retryRequestById`: sends a request that failed to go out again. */
  retryRequest: { params: { id: string }; result: null }
  renameL1Wallet: { params: L1WalletName; result: null }
}
