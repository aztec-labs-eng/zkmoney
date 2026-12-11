/**
 * The visitor page, for a link's visitor with no account: the choice between an account here and
 * a claim to Ethereum, and the signup it starts. The page holds the link's voucher read, which
 * waits for the link page's status reads. Once the reads answer, it goes back into a ticket signup
 * this tab began, or into the signup a link sent the visitor here for.
 */
import { REGISTRATION_SCHEDULE_DEFAULTS, tokenDecimalsForNetwork } from "@obsidion/core/constants"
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
import type { LinkPageState } from "./linkPageTransition"
import { linkWithdrawalIdentity } from "./paylinkExit"
import { NAME_SCHEDULE, ticketSignupCommitted, ticketSignupResumable } from "./ticketContinuation"
import { ticketKnownSpent } from "./ticketSpent"
import { linkBaseUnits } from "./ticketThresholdUnits"
import { visitorTransition, type VisitorEvent, type VisitorState } from "./visitorTransition"

/** A past user's schedule, base units: the earned grant's, which the link pays as any name's. */
const PAST_USER_SCHEDULE = {
  fee: REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.fee.toString(),
  minDeposit: REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.min.toString(),
}

/** The session the visitor page opens in, with the page's ticket offer and this tab's stash. */
export type VisitorSession = Pick<Session, "registrations" | "withdrawals"> &
  Pick<TicketDevice, "device"> & {
    linkVouchers: ReturnType<typeof linkVouchers>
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
  /** The visitor's way in is the link: its ticket, or the past-user check that sent it here. */
  markLink(channel: "ticket" | "welcome_back"): void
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

  // A past user's link keeps the channel its visit arrived on: the check's, not a ticket's.
  const markLink = () =>
    latest().analytics.markLink(pastUserClaimLink(tabStash, fragment) ? "welcome_back" : "ticket")

  const reportTicketStart = () => {
    if (ticketShown) return
    ticketShown = true
    markLink()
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
    const { link, offer } = r
    if (ticket) {
      stashTicketSignup(tabStash, {
        fragment,
        ...(waived
          ? {
              paid: true as const,
              pastUser: true as const,
              feeWaived: true as const,
              schedule: PAST_USER_SCHEDULE,
            }
          : pastUser
          ? { paid: true as const, pastUser: true as const, schedule: NAME_SCHEDULE }
          : paid || !offer
          ? { paid: true as const, schedule: NAME_SCHEDULE }
          : { threshold: offer.threshold, schedule: offer.schedule }),
        ...(link.memo ? { memo: link.memo } : {}),
        ...(link.senderTag ? { senderTag: link.senderTag } : {}),
        amount: r.amount,
        // Home claims off this read rather than waiting on its own.
        ...(link.claimableFrom != null ? { claimableFrom: link.claimableFrom } : {}),
        ...(link.claimableUntil != null ? { claimableUntil: link.claimableUntil } : {}),
        ...(link.tokenAddress ? { tokenAddress: link.tokenAddress } : {}),
        ...(link.txHash ? { txHash: link.txHash } : {}),
      })
    } else clearTicketSignup(tabStash)
    if (ticket) markLink()
    if (ticket && paid) reportTicketStart()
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
    const { sentHere } = latest()
    if (r.resumable && peekTicketSignup(tabStash)?.fragment === fragment) {
      resumed = true
      markLink()
      dispatch({ type: "resume" })
    } else if (r.resumable || (sentHere && r.eligibility === "eligible")) {
      resumed = true
      begin()
    } else if (sentHere && r.eligibility !== "unknown") resumed = begin(true)
    return r
  }

  function react() {
    holdVoucher()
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
