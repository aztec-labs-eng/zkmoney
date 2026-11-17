/** What a pasted, scanned or tapped text opens. */
import type { EngineFailure } from "../protocol"
import type { Sent } from "./payments"

/** Why a text opens nothing. */
export type InputRefusal =
  | "empty"
  /** The account's own connect link. */
  | "ownConnect"
  | "ownTag"
  | "ownAddress"
  /** A connect link whose packet does not decode or verify. */
  | "invalidConnect"
  /** A connect path without a complete packet. */
  | "incompleteConnect"
  /** A pay link with a bad tag or a fragment that is not a request, or a pay path cut short. */
  | "invalidPay"
  /** Text that starts as an address but is not one. */
  | "invalidAddress"
  /** An address that no contact holds. */
  | "unknownAddress"
  | "unsupported"

/**
 * What a text opens. It carries none of the text: a paylink's fragment is a bearer secret, and the
 * app keeps the text it sent, to open the link with.
 */
export type InputDestination =
  | { kind: "paylink" }
  | { kind: "request" }
  /** A payee's pay page. `request` when the link also carries a request to pay. */
  | { kind: "pay"; tag: string; request: boolean }
  /** A connect link. The page does not check its packet yet. */
  | { kind: "connect" }
  /** A contact the account's book lists, by tag. */
  | { kind: "contact"; tag: string }
  /** A tag no contact holds, to look up. */
  | { kind: "search"; tag: string }
  | { kind: "error"; reason: InputRefusal }

/**
 * Where an opened link stands. `resolving`: its first read, or a short link's lookup, is out.
 * `notFound`: a short link whose transaction did not land within ten minutes. `malformed`: a
 * paylink's page whose fragment does not read. `refused`: a link the view does not open, such as
 * one that is no paylink, an email-locked one, or a short one made with another version.
 */
export type EngineLinkStatus =
  | "resolving"
  | "unclaimed"
  | "claimed"
  | "expired"
  | "retired"
  | "malformed"
  | "refused"
  | "notFound"

/**
 * Why the link refused its claim, as the claim's failure code: `paylink.claimed` when another claim
 * or the creator's refund spent it first, `paylink.windowClosed` once its window has closed, and
 * `paylink.notClaimableYet` while it has not opened.
 */
export type LinkClaimRefusal =
  | "paylink.claimed"
  | "paylink.windowClosed"
  | "paylink.notClaimableYet"

/**
 * How the claim of the open link stands. `running`: it reads, signs and proves. `sent`: the node
 * has its transaction; once that lands the link reads as `claimed`. `failed`: a `LinkClaimRefusal`,
 * or a `WalletError` code.
 */
export interface EngineLinkClaim {
  phase: "running" | "sent" | "failed"
  failure?: EngineFailure
}

/**
 * The paylink the app opened, as its escrow note shows it. It holds none of the link: the fragment
 * is a bearer secret, so the page keeps it and the app names the link by `id`.
 */
export interface EngineLinkView {
  /** This opening's own name, which says nothing of the link. */
  id: string
  flavor: "direct"
  status: EngineLinkStatus
  /** In whole tokens, as decimal text. Absent until the escrow note is read, and once it is spent. */
  amount?: string
  memo?: string
  /** The creator's tag, when the name registry names the account that funded the link. */
  senderTag?: string
  /** The transaction that funded the link. */
  tx?: string
  /** Chain seconds the link can be claimed from, and until. */
  claimableFrom?: number
  claimableUntil?: number
  /** The chain's seconds at the read, which the window counts against. */
  chainNow?: number
  /** This read found the escrow note itself, rather than keeping what an earlier one found. */
  noteRead: boolean
  /** Whether the link holds a voucher, which claims it to Ethereum. Not read yet: that claim is not built. */
  voucher?: boolean
  /** The claim of this opening, once `claimPaylink` started one. */
  claim?: EngineLinkClaim
}

export interface LinkRequests {
  /**
   * Reads what a text opens, against the signed-in account's tag, address and contacts, or against
   * no account. It sends nothing and never logs the text.
   */
  classifyInput: { params: { text: string }; result: InputDestination }
  /**
   * Opens a paylink as `EngineState.openLink`, in place of any link open before. It needs no
   * account, never logs the link, and never fails: a link it cannot open shows as a status.
   */
  openLink: { params: { url: string }; result: null }
  /** Closes the open link, and stops reading it. A pending link is forgotten with it. */
  closeLink: { params: null; result: null }
  /** Forgets the pending link, and leaves it open. */
  forgetPendingLink: { params: null; result: null }
  /**
   * Claims the open link `id` names into the signed-in account, the creator's own link included.
   * It asks the app for one signature, and replies once the node has the claim. The link's `claim`
   * shows how it stands, and a pending link is forgotten once the claim lands.
   */
  claimPaylink: { params: { id: string }; result: Sent }
}
