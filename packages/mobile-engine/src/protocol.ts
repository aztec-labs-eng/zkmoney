/**
 * The bridge between the wallet page and the app that hosts it. Types only, with no package
 * imports: the app sits outside the workspace and reads these files through a path in its
 * tsconfig. Each area types its state and requests in `protocol/<area>.ts`, and this file joins
 * them (docs/mobile/README.md, "A flow on the bridge"). The one value is the signing policy in
 * `protocol/signing.ts`, a literal the build also writes for the app's native module.
 */
import type { AccountRequests, EngineBalance, SignedInAccount } from "./protocol/account"
import type { EngineActions } from "./protocol/actions"
import type { EngineActivity } from "./protocol/activity"
import type { ContactRequests, EngineContacts } from "./protocol/contacts"
import type { DepositRequests, EngineDeposit } from "./protocol/deposit"
import type { EngineBusy } from "./protocol/lifecycle"
import type { PasskeyCreationRequests } from "./protocol/passkeyCreation"
import type { PaymentRequests } from "./protocol/payments"
import type { EngineReceiveCode, ReceiveCodeRequests } from "./protocol/receiveCode"
import type { EngineRegistration, RegistrationRequests } from "./protocol/registration"
import type { EngineRequestLists } from "./protocol/requests"
import type { signedRequests } from "./protocol/signing"
import type { EngineSignup, SignupRequests } from "./protocol/signup"

export type * from "./protocol/account"
export type * from "./protocol/actions"
export type * from "./protocol/activity"
export type * from "./protocol/contacts"
export type * from "./protocol/deposit"
export type * from "./protocol/lifecycle"
export type * from "./protocol/passkeyCreation"
export type * from "./protocol/payments"
export type * from "./protocol/receiveCode"
export type * from "./protocol/registration"
export type * from "./protocol/requests"
export type * from "./protocol/signup"

/**
 * The bridge's version. The page posts it in every state and the app refuses a page that speaks
 * another. Raise it for a change an app built before it would misread.
 */
export type ProtocolVersion = 1

/** Why something failed: a `WalletError` code, and debug text only a development build shows. */
export interface EngineFailure {
  code: string
  detail?: string
  /** A passkey refusal: its stable name, and the wallet's own words for it, shown as they are. */
  refusal?: { name: string; message: string }
  /** iOS saved a passkey before the request failed, which the person deletes in the Passwords app. */
  passkeyWritten?: true
}

export interface EngineAccount extends SignedInAccount {
  /** Absent until a figure may show: the first read, or the one an earlier launch stored. */
  balance?: EngineBalance
  /** Absent until the page lists it. */
  activity?: EngineActivity
  /** Absent until the page lists it. */
  contacts?: EngineContacts
  /** Absent until a deposit screen asks for it. */
  deposit?: EngineDeposit
  /** Absent until the page lists them. */
  requests?: EngineRequestLists
  /** Whether each action may start now. Absent until the page reads it. */
  actions?: EngineActions
  /** Absent until the account's name is active and the page has minted its code. */
  receiveCode?: EngineReceiveCode
}

/** What the page reports about itself. It posts the whole value on every change. */
export interface EngineState {
  protocol: ProtocolVersion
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
  /** The sign-up, until an account signs in on the page. */
  signup?: EngineSignup
  /** The signed-in account's newest registration, while the page holds one. */
  registration?: EngineRegistration
  /** Absent while nothing runs that iOS would pause with the app. */
  busy?: EngineBusy
}

/** Each request the app makes of the page, by method. Params and replies cross as JSON text. */
export interface EngineRequests
  extends AccountRequests,
    PaymentRequests,
    ContactRequests,
    PasskeyCreationRequests,
    SignupRequests,
    DepositRequests,
    RegistrationRequests,
    ReceiveCodeRequests {}

export type EngineMethod = keyof EngineRequests

/** The requests that ask the app for a passkey's signature (`signedRequests`). */
export type SignedRequests = typeof signedRequests

export type SignedMethod = keyof SignedRequests

/** A signed request's params: an action request's are those of an action that signs. */
export type SignedParams<M extends SignedMethod> = SignedRequests[M] extends string
  ? Extract<EngineRequests[M]["params"], { action: SignedRequests[M] }>
  : EngineRequests[M]["params"]

/** The requests that ask the app to create a passkey. */
export type CreatingMethod = "createPasskey"

export type EngineReply<M extends EngineMethod> =
  | { ok: true; value: EngineRequests[M]["result"] }
  | { ok: false; failure: EngineFailure }
