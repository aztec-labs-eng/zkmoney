/**
 * The bridge between the wallet page and the app that hosts it. Types only, with no imports: the
 * app sits outside the workspace and reads this file through a path in its tsconfig.
 */

/** Why something failed: a `WalletError` code, and debug text only a development build shows. */
export interface EngineFailure {
  code: string
  detail?: string
  /** A passkey refusal: its stable name, and the wallet's own words for it, shown as they are. */
  refusal?: { name: string; message: string }
}

/**
 * A passkey's answer to a sign-in, as iOS returns it. Bytes are hex, and the credential id is
 * base64url. The app picks its challenge and PRF salts, never the page.
 */
export interface PasskeyAssertion {
  credentialId: string
  /** The name the passkey was created with, as the authenticator stored it. */
  userHandle?: string
  authenticatorData: string
  clientDataJSON: string
  /** ASN.1 DER. */
  signature: string
  prfFirst?: string
  prfSecond?: string
  attachment?: "platform" | "cross-platform"
}

/** A passkey's signature over a transaction's hash, as iOS returns it. Bytes are hex. */
export interface PasskeySignature {
  authenticatorData: string
  clientDataJSON: string
  /** ASN.1 DER. */
  signature: string
}

export interface EngineBalance {
  /** Whole base units as decimal text: the amount can exceed what a JSON number holds. */
  atomic: string
  decimals: number
  symbol: string
  /** False while a deposit the chain holds is not in this PXE yet: the figure can still climb. */
  complete: boolean
}

/** A figure in a token's base units: whole units as decimal text, and the token's decimals. */
export interface EngineAmount {
  atomic: string
  decimals: number
}

/**
 * The other side of a transfer: the name the chain verified for it, and its L2 address. A transfer
 * from the zero address is the faucet's.
 */
export interface Counterparty {
  tag?: string
  address?: string
  faucet?: true
}

/** A transaction's own state. */
export type TxState = "pending" | "success" | "failed"

/** One movement of the account's funds, as the activity lists it. */
export type ActivityItem = {
  id: string
  /** When it happened, in ms since 1970. */
  ts: number
  /** Out of the balance, or into it. */
  direction: "in" | "out"
  pending: boolean
  /** Absent while a deposit's amount is not read. */
  amount?: EngineAmount
  /** The L2 transaction, and its page on the network's explorer. */
  tx?: { hash: string; url: string }
  /** What the sender wrote on it. */
  note?: string
} & (
  | { kind: "transfer"; state: TxState; counterparty: Counterparty }
  | {
      kind: "paylink"
      state: TxState
      /** A link this account made; else one it claimed. */
      created: boolean
      /** The row's title and badge, in front-core's words, which every front shows. */
      title: string
      label?: string
      /** The link, while whoever holds it can still claim it. */
      url?: string
      /** When its claim window ends, in seconds since 1970. */
      claimableUntil?: number
    }
  | {
      kind: "deposit"
      /** The deposit's badge, in front-core's words. Absent once the balance holds it. */
      label?: string
      /** The figure is what reached the deposit address, which the balance may never gain. */
      gross?: true
    }
)

/** The account's activity, newest first. */
export interface EngineActivity {
  items: ActivityItem[]
  /** False until the page has read what it stored, so an empty list may not be empty yet. */
  complete: boolean
}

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

/** The account's contact book. */
export interface EngineContacts {
  /** In the order they joined the book. */
  all: EngineContact[]
  /** The tags of the contacts the account last paid or was paid by, newest first. */
  recent: string[]
  /** False until the page has read the book and the transfers, so an empty list may not be empty yet. */
  complete: boolean
}

export interface EngineAccount {
  address: string
  /** Its name, when the passkey carries the one the account registered. */
  tag?: string
  /** Absent until the first read. */
  balance?: EngineBalance
  /** Absent until the page lists it. */
  activity?: EngineActivity
  /** Absent until the page lists it. */
  contacts?: EngineContacts
}

/** What the page reports about itself. It posts the whole value on every change. */
export interface EngineState {
  /** When the page was built, so a stale page bundled into the app shows. */
  build: string
  network: string
  wallet: "loading" | "ready" | "failed"
  /** Why the wallet did not start. The page keeps retrying. */
  failure?: EngineFailure
  /** Where the PXE keeps its data. "memory" is lost when the page closes. */
  store?: "opfs" | "memory"
  /** The page has shared memory, which bb.js needs to prove on several threads. */
  threads: boolean
  /** What makes a transaction's proof: the app's native prover, or bb.js in the page. */
  prover: "native" | "wasm"
  /** The rollup the wallet syncs. */
  rollupAddress?: string
  /** What named that rollup: L1, or the node alone when L1 gave no identity. */
  identity?: "l1" | "node"
  /**
   * Network fees are above what the ClaimFPC sponsors, so it refuses every payment until they fall.
   * Read every minute while an account is signed in; absent until the first read.
   */
  feesAboveCap?: boolean
  /** The signed-in account, which the page holds in memory alone. */
  account?: EngineAccount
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

/** Someone a search found, as the app showed them. */
export interface FoundContact {
  tag: string
  address: string
}

/** A contact's new name. A blank one names them by their tag again. */
export interface ContactName extends TagQuery {
  name: string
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

/** Each request the app makes of the page, by method. Params and replies cross as JSON text. */
export interface EngineRequests {
  /** The newest block the node reports. */
  blockNumber: { params: null; result: number }
  /** Finds the account the passkey opens and registers it in the PXE. It sends nothing. */
  signIn: { params: PasskeyAssertion; result: Pick<EngineAccount, "address" | "tag"> }
  /** Deletes the PXE's data and reloads the page. A failed delete still reloads it. */
  signOut: { params: null; result: null }
  /** Reads the account a name is registered to. It sends nothing. */
  findTag: { params: TagQuery; result: FoundTag }
  /**
   * Adds someone to the contact book, while the registry still names the address the app showed.
   * "changed" when it names another now.
   */
  addContact: { params: FoundContact; result: "added" | "changed" }
  renameContact: { params: ContactName; result: null }
  /** Takes a contact out of the book. Their transfers stay in the activity. */
  removeContact: { params: TagQuery; result: null }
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

export type EngineMethod = keyof EngineRequests

/** The requests that ask the app for a passkey's signature. */
export type SignedMethod = "send" | "createPaylink"

export type EngineReply<M extends EngineMethod> =
  | { ok: true; value: EngineRequests[M]["result"] }
  | { ok: false; failure: EngineFailure }
