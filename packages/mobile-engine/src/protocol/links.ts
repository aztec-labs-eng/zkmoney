/**
 * Links that reach the app: a URL the phone opened the app with, or a scanned or pasted one. The
 * page reads each one and keeps a paylink's fragment, a bearer secret, in its own memory: the app
 * gets an id (docs/mobile/README.md, "Claiming a paylink").
 */
import type { EngineFailure } from "../protocol"

/** What a link that reached the app is. A paylink stays in the page: the app gets an id. */
export type OpenedLink =
  | { kind: "paylink"; id: string }
  | { kind: "pay"; tag: string }
  | { kind: "request" }
  | { kind: "connect" }
  | { kind: "unknown" }

export interface LinkRequests {
  /** Takes a URL the phone opened the app with, or a scanned or pasted one. Needs no account, never fails. */
  openLink: { params: { url: string }; result: OpenedLink }
  /** Drops the page's hold on a paylink the person closed or claimed. */
  closeLink: { params: { id: string }; result: null }
  /** Reads the shown paylink's escrow again, once the reads missed its note. Needs an account. */
  readLinkAgain: { params: { id: string }; result: null }
}

/** A paylink's amount in its token's base units, as decimal text. */
export interface LinkAmount {
  atomic: string
  symbol: string
  decimals: number
}

/** A claim of the shown paylink from this page. */
export type LinkClaimRun =
  /** It runs: `paymentRun` says which step. */
  | { state: "running" }
  /**
   * Its transaction may have reached the node, so the chain decides: the payment's Operation says
   * whether it lands. Claiming again could spend the link twice.
   */
  | { state: "sent" }
  /** It landed in a block: the money is the account's. */
  | { state: "claimed"; txHash: string }
  /** It failed, and the money stayed in the link. */
  | { state: "failed"; failure: EngineFailure }

/**
 * The paylink the app opened last, as the page reads it: the `linkClaim` Store. The fragment never
 * crosses, only what the link's reads found (docs/mobile/README.md, "Claiming a paylink").
 */
export interface LinkClaim {
  /** The id `openLink` or `readScan` gave the link. */
  id: string
  /**
   * The page can do nothing with the link: it doesn't decode, or it is an email-locked link, which
   * this wallet no longer claims.
   */
  refused?: "unreadable" | "emailLocked"
  /** The page looks a short link up, or reads the link's escrow, and has no amount to show yet. */
  reading: boolean
  /**
   * The reads stopped without the unclaimed link's note, so when its window opens is unknown and the
   * page offers no claim: `readLinkAgain` reads it again.
   */
  noteMissed?: true
  amount?: LinkAmount
  /** The sender's @tag, when the registry names them, without the @. */
  senderTag?: string
  memo?: string
  /** By chain time. `claimed` covers a link the sender cancelled; `retired`, one made before an upgrade. */
  status: "unclaimed" | "claimed" | "expired" | "retired"
  /**
   * By the chain's time the window is open, so the page claims the link. Absent while it is shut,
   * while the window or the chain's time is unknown, and while the page has only an earlier read of
   * the link: the page checks the window then.
   */
  open?: true
  /**
   * While the window is shut by the chain's time: when the block that opens it lands, in ms since the
   * epoch by the phone's clock. A countdown only, since the page claims nothing before `open`.
   */
  opensAt?: number
  /** When the window closes, by the phone's clock. */
  closesAt?: number
  /** An account is signed in on this page, which a claim pays. */
  signedIn: boolean
  claim?: LinkClaimRun
}
