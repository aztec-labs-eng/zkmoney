/**
 * Links that reach the app: a URL the phone opened the app with, or a scanned or pasted one. The
 * page reads each one and keeps a paylink's fragment, a bearer secret, in its own memory: the app
 * gets an id (internal-docs/mobile/README.md, "Claiming a paylink").
 */
import type { EngineFailure } from "../protocol"

/**
 * What a link that reached the app is. A paylink and a request link stay in the page: the app gets
 * an id.
 */
export type OpenedLink =
  | { kind: "paylink"; id: string }
  | { kind: "pay"; tag: string }
  | { kind: "request"; id: string }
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
   * account, or a request link whose checks failed.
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
export type LinkClaimRun = LinkClaimState & {
  /**
   * The account's own claim of a link that paid for its sign-up, as the web's Home makes it: no
   * payment of the sheet's carries it, and `paymentRun` says nothing of it. It runs from when it
   * is due, once the link's window opens, so the sheet offers no Claim of its own meanwhile.
   */
  auto?: true
}

/** Where a claim of the shown paylink stands. */
export type LinkClaimState =
  /** It runs: `paymentRun` says which step of the sheet's own claim. */
  | { state: "running" }
  /**
   * Its transaction may have reached the node, so the chain decides: the payment's Operation says
   * whether it lands. Claiming again could spend the link twice.
   */
  | { state: "sent" }
  /**
   * It landed in a block: the money is the account's. `received` is what the account got when the
   * claim also paid for its @tag: the paylink less the burn that paid the registration.
   */
  | { state: "claimed"; txHash: string; received?: LinkAmount }
  /** It failed, and the money stayed in the link. */
  | { state: "failed"; failure: EngineFailure }

/**
 * Why no golden ticket pays a sign-up's @tag: the network offers none, this phone saw the link's
 * ticket refused as spent, or the link holds less than a ticket needs.
 */
export type NoTicket = "noOffer" | "spent" | "belowThreshold"

/**
 * How a paylink-funded sign-up's claim splits the link, as the web's review rows show it. The three
 * add up to the link's amount.
 */
export interface LinkSplit {
  /** What the @tag itself costs: zero when the ticket or the drawn tag's grant makes it free. */
  tag: LinkAmount
  /** The network's part: the registration's sweep, the relayer, the proof and the withdrawal. */
  network: LinkAmount
  /** What the new account holds once the registration's sweep returns its minimum. */
  balance: LinkAmount
}

/**
 * What signing up from the shown paylink offers a phone with no account, by the web's rules for a
 * link's visitor.
 */
export type LinkSignUp =
  /**
   * The link's golden ticket pays for any free @tag the person picks, and the link's claim pays the
   * registration as `split` says, once priced.
   */
  | { offer: "ticket"; split?: LinkSplit }
  /**
   * No ticket applies, for `why`, and the link's note covers the drawn @tag's own price: its claim
   * pays the registration as `split` says. `chosenSplit` is the split for a @tag the person picks,
   * priced as a chosen name, while the note covers that too.
   */
  | { offer: "paid"; split: LinkSplit; chosenSplit?: LinkSplit; why: NoTicket }
  /**
   * The link pays nothing toward the account: it can't pay for its own claim (`noVoucher`), or its
   * note is less than the tag's price (`short`). The sign-up is the app's own, and the link is
   * claimed to the account after.
   */
  | { offer: "none"; why: "noVoucher" | "short" }
  /**
   * An interrupted sign-up bound the link to an account, which may have spent its ticket. A log-in
   * with the passkey `credentialId` opens that account and goes on with the sign-up's claim.
   */
  | { offer: "resume"; credentialId: string }
  /** A read that decides failed: `readLinkAgain` reads it again. */
  | { offer: "unread" }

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
  /**
   * The @tag this link's claim paid for, without the @, while the network sweeps the registration's
   * deposit: the tag registers once it does.
   */
  registering?: string
  /**
   * While nobody is signed in and the link is unclaimed, what a sign-up from it offers. Absent while
   * the page reads what decides it.
   */
  signUp?: LinkSignUp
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
