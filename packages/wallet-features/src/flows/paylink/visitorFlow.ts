/**
 * The visitor page, for a link's visitor with no account: the choice between an account here and
 * a claim to Ethereum, and the signup it starts. The page holds the link's voucher read, which
 * waits for the link page's status reads. Once the reads answer, it goes back into a ticket signup
 * this tab began, or into the signup a link sent the visitor here for.
 */
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  UNREAD,
  chainSeconds,
  clearTicketSignup,
  memoryStore,
  pastUserClaimLink,
  peekTicketSignup,
  stashClaimLink,
  stashTicketSignup,
  type ChainClock,
  type linkVouchers,
  type PageTicketOffer,
  type ReadonlyStore,
  type Session,
  type TabStash,
  type TicketDevice,
} from "@obsidion/front-core/headless"
import type { Network } from "@obsidion/core/constants"
import { withExpiry } from "../../paylink/claimWindow"
import { VOUCHER_ANSWER_MS } from "../../paylink/linkVoucher"
import { selectLinkWithdrawal } from "../../paylink/linkWithdrawal"
import { shownOffer } from "../../paylink/ticketOffer"
import { visitorChoice } from "../../paylink/visitorChoice"
import type { PaymentLink } from "../../paylink/types"
import { pastUserPickFree, type PastUserVerified } from "../../registration/pastUser"
import type { LinkCashOutRescan } from "./linkCashOutRescan"
import type { LinkPageState } from "./linkPageTransition"
import { linkWithdrawalIdentity } from "./paylinkExit"
import { ticketSignupCommitted, ticketSignupResumable } from "./ticketContinuation"
import { ticketSignupMarker } from "./ticketSignup"
import { ticketKnownSpent } from "./ticketSpent"
import { linkBaseUnits } from "./ticketThresholdUnits"
import { visitorTransition, type VisitorEvent, type VisitorState } from "./visitorTransition"

/** The session the visitor page opens in, with the page's ticket offer and this tab's stash. */
export type VisitorSession = Pick<Session, "registrations" | "withdrawals"> &
  Pick<TicketDevice, "device"> & {
    linkVouchers: ReturnType<typeof linkVouchers>
    linkCashOutRescan: Pick<LinkCashOutRescan, "want">
    pastUser: { state: ReadonlyStore<{ verified: PastUserVerified | undefined }> }
    page: {
      ticketOffer: PageTicketOffer
      chainClock: ChainClock
      config: { network: Network; rpId: string }
      platform: { storage: { tabStash: TabStash } }
    }
  }

/** The signup funnel's reports, which the web sends. */
export interface VisitorAnalytics {
  /** The visitor's way in is the link's ticket. */
  markTicket(): void
  /** The signup funnel's first ticket step. */
  ticketStarted(): void
  /** How the visitor chose to take the money. */
  chose(choice: "account" | "ethereum", ticket: boolean | undefined): void
}

export interface VisitorInputs {
  /** The session the page shows now: a signup hands the visitor's off to the account's. */
  session: Pick<Session, "registrations">
  /** A signup elsewhere sent the visitor here to pick a name. */
  sentHere: boolean
  analytics: VisitorAnalytics
}

export interface VisitorDeps {
  session: VisitorSession
  /** The link page's state. It keeps the link once it shows this page. */
  linkPage: ReadonlyStore<LinkPageState>
  /** The link the page opened on. */
  link: PaymentLink
}

export interface VisitorFlow {
  state: ReadonlyStore<VisitorState>
  /**
   * Starts a signup from the choice. `paid`: no ticket applies, and the link pays the name's own
   * price when its note covers it. False when the signup can't start yet.
   */
  startSignup(paid?: boolean): boolean
  /** Back from the ticket signup to the choice, dropping a ticket intent nothing committed. */
  exitSignup(): void
  openCashOut(): void
  closeCashOut(): void
  /** Reads the link's voucher again. */
  retryVoucher(): void
  start(signal: AbortSignal): void
}

export function openVisitorFlow(
  { session, linkPage, link: opened }: VisitorDeps,
  latest: () => VisitorInputs,
): VisitorFlow {
  const { tabStash } = session.page.platform.storage
  const decimals = tokenDecimalsForNetwork(session.page.config.network)
  /** The link as the page shows it: past its window once the chain's time says so. */
  const shown = () =>
    withExpiry(linkPage.get().link ?? opened, chainSeconds(session.page.chainClock.get()))
  const { fragment } = opened
  // The link page decoded the fragment, so it names its withdrawal.
  const withdrawalId = linkWithdrawalIdentity(fragment).id
  const state = memoryStore<VisitorState>({
    signup: false,
    ticketSignup: false,
    cashOut: false,
    voucher: null,
  })
  const dispatch = (event: VisitorEvent) => state.set(visitorTransition(state.get(), event))
  const voucherEntry = (token: string | undefined) =>
    session.linkVouchers(fragment, token, VOUCHER_ANSWER_MS)
  let offVoucher = () => {}
  let resumed = false
  let ticketShown = false

  /** What the page can offer now, from the reads it holds. */
  const read = () => {
    const link = shown()
    const { cashOut, voucher } = state.get()
    const resumable = ticketSignupResumable(session, fragment)
    const amount = linkBaseUnits(link.amount, decimals)
    const choice = visitorChoice({
      offered: shownOffer(session.page.ticketOffer.get()),
      spent: ticketKnownSpent(session.device.get(), fragment),
      voucher: (voucher ? voucherEntry(voucher.token) : UNREAD).get(),
      unclaimed: link.status === "unclaimed",
      amount,
      withdrawal: selectLinkWithdrawal(session.withdrawals.list.get().records, withdrawalId),
      cashOut,
      resumable,
    })
    return { ...choice, link, resumable, amount }
  }

  /**
   * Holds the voucher read once the link's status reads are over, with the token the page's own
   * read had found then: the voucher read skips its own read of the note, and a token found later
   * doesn't start it again.
   */
  const holdVoucher = () => {
    const link = shown()
    const { statusSettled } = linkPage.get()
    const can = link.status === "unclaimed" && statusSettled
    if (can === !!state.get().voucher) return
    offVoucher()
    offVoucher = () => {}
    const began = can ? { token: link.tokenAddress } : null
    dispatch({ type: "voucher", read: began })
    if (began) offVoucher = voucherEntry(began.token).subscribe(react)
  }

  const reportTicketStart = () => {
    if (ticketShown) return
    ticketShown = true
    latest().analytics.ticketStarted()
  }

  const begin = (linkPays = false): boolean => {
    const r = read()
    if (r.offer === undefined || !r.known) return false
    // The past-user check's link pays the name its grant earned, and never spends a ticket. Once
    // the grant is spent, it pays the name's own price.
    const pastUser = pastUserClaimLink(tabStash, fragment)
    const waived = pastUser && pastUserPickFree(session.pastUser.state.get().verified)
    const paid = linkPays || pastUser
    const ticket = r.canCashOut && (paid || !!r.offer)
    if (!paid && r.eligibility !== undefined && r.eligibility !== "eligible") return false
    // The link pays the name only with its amount in the marker: a later read never reaches it.
    if (ticket && paid && r.amount === undefined) return false
    const { analytics } = latest()
    analytics.chose("account", !paid && r.ticketOffered)
    if (ticket) {
      const { link, amount, offer } = r
      stashTicketSignup(
        tabStash,
        ticketSignupMarker({ fragment, link, amount, offer, paid, pastUser, waived }),
      )
    } else clearTicketSignup(tabStash)
    if (ticket && paid) reportTicketStart()
    if (ticket) analytics.markTicket()
    dispatch({ type: "signup", ticket })
    return true
  }

  /**
   * A link whose ticket signup already holds a passkey or a registration goes straight back into
   * it, as after the reload that follows the passkey's creation. The choice was already made, so
   * this tab's marker keeps its mode, ticket or paid. So does a link a signup elsewhere sent here
   * to pick a name: its free tag when the ticket is eligible, else the name's own price.
   */
  const resume = () => {
    const r = read()
    if (resumed || state.get().signup || r.tracking) return r
    if (r.offer === undefined || !r.known) return r
    const { sentHere, analytics } = latest()
    if (r.resumable && peekTicketSignup(tabStash)?.fragment === fragment) {
      resumed = true
      analytics.markTicket()
      dispatch({ type: "resume" })
    } else if (r.resumable || (sentHere && r.eligibility === "eligible")) {
      resumed = true
      begin()
    } else if (sentHere && r.eligibility !== "unknown") resumed = begin(true)
    return r
  }

  /**
   * A claimed link this browser burned nothing of: another browser may have cashed it out to
   * Ethereum. It waits for the status reads, as the voucher read does, and a ticket signup of the
   * link registers the escrow itself.
   */
  const rebuildCashOut = () => {
    const { records, hydrated } = session.withdrawals.list.get()
    if (!hydrated || !linkPage.get().statusSettled || shown().status !== "claimed") return
    if (state.get().signup || ticketSignupResumable(session, fragment)) return
    const burned = records.some((r) => r.phase !== "failed" && r.paylinkId === withdrawalId)
    if (!burned) session.linkCashOutRescan.want(fragment)
  }

  function react() {
    holdVoucher()
    rebuildCashOut()
    const r = resume()
    // The signup funnel's first ticket step, once per page: the page offered to pay for the
    // account, or opened the signup a link sent here pays for at the name's price.
    if (!r.tracking && r.ticketOffered === true) reportTicketStart()
  }

  /**
   * Leaving the ticket signup (Close, back, another route) before the tag is claimed drops the
   * ticket intent; the link stays stashed for an ordinary claim. Once the ticket bought a
   * registration, the marker is that signup's continuation and outlives this page.
   */
  const dropTicketIntent = () => {
    if (state.get().ticketSignup && !ticketSignupCommitted(latest().session, fragment))
      clearTicketSignup(tabStash)
  }

  return {
    state: state.readonly,
    startSignup(paid) {
      const started = begin(paid)
      react()
      return started
    },
    exitSignup() {
      dropTicketIntent()
      dispatch({ type: "exitSignup" })
      react()
    },
    openCashOut() {
      latest().analytics.chose("ethereum", read().ticketOffered)
      dispatch({ type: "cashOut", open: true })
      react()
    },
    closeCashOut() {
      dispatch({ type: "cashOut", open: false })
      react()
    },
    retryVoucher() {
      const { voucher } = state.get()
      if (voucher) voucherEntry(voucher.token).refresh()
    },
    start(signal) {
      stashClaimLink(tabStash, fragment)
      const stops = [
        linkPage.subscribe(react),
        session.page.ticketOffer.subscribe(react),
        session.device.subscribe(react),
        session.registrations.view.subscribe(react),
        session.withdrawals.list.subscribe(react),
        // The chain's time, as the page's countdown reads it: its reads wait for the wallet.
        session.page.chainClock.subscribe(react),
      ]
      signal.addEventListener("abort", () => {
        stops.forEach((stop) => stop())
        offVoucher()
        offVoucher = () => {}
        dispatch({ type: "voucher", read: null })
        dropTicketIntent()
      })
      react()
    },
  }
}
