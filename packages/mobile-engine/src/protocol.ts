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

export interface EngineAccount {
  address: string
  /** Its name, when the passkey carries the one the account registered. */
  tag?: string
  /** Absent until the first read. */
  balance?: EngineBalance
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
}

export interface Payment {
  /** Decimal text in whole tokens, such as "12.50". A request link may leave it blank. */
  amount: string
  /** Travels with the payment, for whoever receives it. */
  note?: string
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
  /** Sends the amount to the account `tag` names. It asks the app for one signature. */
  send: { params: Payment & TagQuery; result: Sent }
  /** Puts the amount in a link that whoever holds it can claim. It asks for one signature. */
  createPaylink: { params: Payment; result: Sent & { url: string } }
  /** A link that asks for the amount, or for any amount when it is blank. It sends nothing. */
  createRequestLink: { params: Payment; result: { url: string } }
}

export type EngineMethod = keyof EngineRequests

/** The requests that ask the app for a passkey's signature. */
export type SignedMethod = "send" | "createPaylink"

export type EngineReply<M extends EngineMethod> =
  | { ok: true; value: EngineRequests[M]["result"] }
  | { ok: false; failure: EngineFailure }
