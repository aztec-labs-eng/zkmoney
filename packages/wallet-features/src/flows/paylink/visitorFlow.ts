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

const PAST_USER_SCHEDULE = {
  fee: REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.fee.toString(),
  minDeposit: REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.min.toString(),
}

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

export interface VisitorAnalytics {
  markTicket(): void
  ticketStarted(): void
  chose(choice: "account" | "ethereum", ticket: boolean | undefined): void
}

export interface VisitorInputs {
  session: Pick<Session, "registrations">
  sentHere: boolean
  analytics: VisitorAnalytics
}

export interface VisitorDeps {
  session: VisitorSession
  linkPage: ReadonlyStore<LinkPageState>
  link: PaymentLink
}

export interface VisitorFlow {
  state: ReadonlyStore<VisitorState>
  startSignup(paid?: boolean): boolean
  exitSignup(): void
  openCashOut(): void
  closeCashOut(): void
  retryVoucher(): void
  start(signal: AbortSignal): void
}

export function openVisitorFlow(
  { session, linkPage, link: opened }: VisitorDeps,
  latest: () => VisitorInputs,
): VisitorFlow {
  const { tabStash } = session.page.platform.storage
  const decimals = tokenDecimalsForNetwork(session.page.config.network)
  const shown = () =>
    withExpiry(linkPage.get().link ?? opened, chainSeconds(session.page.chainClock.get()))
  const { fragment } = opened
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
    const pastUser = pastUserClaimLink(tabStash, fragment)
    const waived = pastUser && pastUserPickFree(session.pastUser.state.get().verified)
    const paid = linkPays || pastUser
    const ticket = r.canCashOut && (paid || !!r.offer)
    if (!paid && r.eligibility !== undefined && r.eligibility !== "eligible") return false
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
        ...(link.claimableFrom != null ? { claimableFrom: link.claimableFrom } : {}),
        ...(link.claimableUntil != null ? { claimableUntil: link.claimableUntil } : {}),
        ...(link.tokenAddress ? { tokenAddress: link.tokenAddress } : {}),
        ...(link.txHash ? { txHash: link.txHash } : {}),
      })
    } else clearTicketSignup(tabStash)
    if (ticket && paid) reportTicketStart()
    if (ticket) analytics.markTicket()
    dispatch({ type: "signup", ticket })
    return true
  }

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

  function react() {
    holdVoucher()
    const r = resume()
    if (!r.tracking && r.ticketOffered === true) reportTicketStart()
  }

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
