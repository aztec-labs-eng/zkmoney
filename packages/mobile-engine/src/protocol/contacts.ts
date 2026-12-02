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
  renameL1Wallet: { params: L1WalletName; result: null }
}
