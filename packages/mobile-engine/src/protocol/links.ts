/**
 * Links that reach the app: a URL the phone opened the app with, or a scanned or pasted one. The
 * page reads each one and keeps a paylink's fragment, a bearer secret, in its own memory: the app
 * gets an id (internal-docs/mobile/README.md, "Claiming a paylink" and "Paying a split link").
 */
import type { EngineFailure } from "../protocol"

/**
 * What a link that reached the app is. A paylink, a request link and a split link stay in the page:
 * the app gets an id.
 */
export type OpenedLink =
  | { kind: "paylink"; id: string }
  | { kind: "pay"; tag: string }
  | { kind: "request"; id: string }
  | { kind: "split"; id: string }
  | { kind: "connect" }
  | { kind: "unknown" }

export interface LinkRequests {
  /** Takes a URL the phone opened the app with, or a scanned or pasted one. Needs no account, never fails. */
  openLink: { params: { url: string }; result: OpenedLink }
  /**
   * The app shows the sheet of the held link `id`, which the page then reads: a link the phone
   * opened shows at once, but a scanned or pasted one only once its sheet does.
   */
  showLink: { params: { id: string }; result: null }
  /** Drops the page's hold on a paylink or a request link the person closed, claimed or paid. */
  closeLink: { params: { id: string }; result: null }
  /**
   * Reads the shown link again: a paylink's escrow once the reads missed its note, which needs an
   * account, a request link whose checks failed, or a split whose read failed.
   */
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
 * crosses, only what the link's reads found (internal-docs/mobile/README.md, "Claiming a paylink").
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
  /**
   * By chain time. `claimed` covers a link the sender cancelled; `retired`, one made before an
   * upgrade or in a token no deployment lists.
   */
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

/**
 * Why a request link can't be paid, of wallet-features' `PayProblem`, which the web's pay page
 * words. The page's checks are the web's for a payer who is signed in, which read the request's
 * expiry, network and token alone. They don't look the requester up: `send` refuses a @tag that
 * names another account by then (`contact.requestMismatch`).
 */
export type RequestProblem = "expired" | "wrongNetwork" | "wrongToken"

/**
 * The request link the app opened last, as the page reads it: the `linkRequest` Store. The page runs
 * the web's checks of it, and a request that passes them is paid with `send` (internal-docs/mobile/README.md,
 * "Paying a request link").
 */
export interface LinkRequest {
  /** The id `openLink` or `readScan` gave the link. */
  id: string
  /**
   * The link doesn't decode to a request, its short form names something else, or it asks for a
   * fraction of a cent, which only a hand-built link does.
   */
  refused?: "unreadable"
  /** The page looks a short link up, or checks the request, and can't say yet whether it pays. */
  reading: boolean
  /** Who asks, in the registered form without the @, once the request is read. */
  tag?: string
  /** Decimal text in whole tokens, such as "12.50". Absent from a request for any amount. */
  amount?: string
  note?: string
  /** Why it can't be paid. */
  problem?: RequestProblem
  /**
   * The checks failed for a reason that isn't the request's, such as the network, or a short link's
   * lookup found nothing within a minute: `readLinkAgain`.
   */
  failed?: true
  /**
   * The checks passed, and `send` pays it with these: the request it settles, and the account the
   * link was made for, which the send refuses to pay should the @tag name another by then.
   */
  pay?: { requestId: string; requesterPin?: string }
  /**
   * It asks for the signed-in account's own @tag: its own request, which it doesn't pay. `link` is
   * what Share link hands out: a short link as the web shares one, and any other on the wallet.
   */
  own?: { link: string }
  /** An account is signed in on this page, which a payment pays from. */
  signedIn: boolean
}

/** A share of a split, in the split's order, as the split link's sheet lists and pays it. */
export interface LinkSplitShare {
  /** Its payer's name or @tag without the @, as the list shows it. Absent for an open place. */
  name?: string
  /** What the list shows: dollars, cents rounded up so the payer never sends short, "$12.50". */
  shown: string
  /** Decimal text in whole tokens: what the send that pays it sends. */
  amount: string
  /** Paid in zk.money, by a crypto wallet, or another way the requester confirmed. */
  paid: boolean
  /** The share's request. The send that pays it carries it, so the requester sees it paid. */
  requestId: string
}

/**
 * The split link the app opened last, as the page reads it: the `linkSplit` Store. Who is on the
 * list and what it offers follow wallet-features' split landing rules, the web's, and a share is
 * paid with `send` (internal-docs/mobile/README.md, "Paying a split link").
 */
export interface LinkSplit {
  /** The id `openLink` or `readScan` gave the link. */
  id: string
  /** The link doesn't carry a split's seed. */
  refused?: "unreadable"
  /** The page reads the split and has nothing to show yet. */
  reading: boolean
  /**
   * No split is on chain under the link yet, as for a link shared before its publish landed. The
   * page looks again every few seconds.
   */
  missing?: true
  /** The read failed, as with no network: `readLinkAgain`. */
  failed?: true
  /** Who asks, without the @. */
  tag?: string
  note?: string
  /** The bill: every share and the requester's own part, as the list shows it, "$60.00". */
  total?: string
  /** Everyone splitting the bill, the requester included. */
  people?: number
  shares?: readonly LinkSplitShare[]
  /** The owed shares on the list, by their place in `shares`: with `own`, the account's alone. */
  choices?: readonly number[]
  /** Who has paid, by name: the requester first, by the part they kept, then each paid share. */
  paid?: readonly { name: string; detail?: string }[]
  /** The open place a payer not on the list takes, while one is owed. */
  open?: number
  /**
   * The open places by amount, owed ones first, when their amounts differ: a payer not on the list
   * picks one.
   */
  places?: readonly number[]
  /** The list offers the signed-in account its own share alone. */
  own?: true
  /**
   * The share the signed-in account pays without picking: its own, or the open place where the list
   * names nobody.
   */
  taken?: number
  /** The signed-in account's sends already pay this share. */
  sent?: number
  /** Whether the account's sends pay a share is unknown yet, so nothing is paid until it is. */
  checking?: true
  /** The requester cancelled it, so nobody pays it. */
  cancelled?: true
  /** Nobody owes anything: every share is paid. */
  settled?: true
  /** The signed-in account asks for it, so it pays no share. */
  mine?: true
  /** The account the link was made for: `send` refuses to pay should the @tag name another now. */
  requesterPin?: string
  /** An account is signed in on this page, which a payment pays from. */
  signedIn: boolean
}
