/** Home's claim sheet for one stashed link: its state, its commands, and the reads it runs. */
import type { ErrorCode } from "@obsidion/core/errors"
import { toFailure } from "@obsidion/core/errors"
import {
  bestEffort,
  clearClaimStash,
  clockPasses,
  committedProverTip,
  type LinkFunding,
  memoryStore,
  type RegistrationTerms,
  type AddressScreener,
  type Claims,
  type Page,
  type PageChainCore,
  type ChainClock,
  type Session,
  subscribeToChainSeconds,
  type WalletPlatform,
  TxInFlightError,
  WalletError,
  ticketSignupFunding,
} from "@obsidion/front-core/headless"
import { actionFailed } from "../../failureCode"
import type { RegistrationSchedule } from "@obsidion/core/types"
import type { ObsidionAccount } from "@obsidion/sdk"
import type { Address } from "viem"
import { fmt } from "../../fmt"
import type { SwapCommit, WithdrawStage } from "../withdraw/withdrawGateway"
import type { WithdrawalReceiveAsset } from "../../withdraw/withdrawAssets"
import type { BridgeOutChoice } from "../withdraw/bridgeOut"
import { claimWaitSeconds, withExpiry } from "../../paylink/claimWindow"
import {
  LINK_READ_BUDGET_MS,
  readBefore,
  seededLink,
  watchLink,
  type StashPage,
} from "./linkStatus"
import {
  claimLinkToL1,
  claimSponsoredLink,
  emitLinkOpened,
  type LinkPage,
  type SponsoredPaylinkDeps,
} from "./sponsoredPaylink"
import {
  releaseLinkDeposit,
  ticketSignupContinuation,
  ticketSignupSpent,
} from "./ticketContinuation"
import { paylinkSignupQuote, type PaylinkSignupQuote } from "../../paylink/paylinkSignupQuote"
import type { PaymentLink } from "../../paylink/types"
import { failureCodeOf, retryableFailure } from "../../operations/operations"
import copy from "../../paylink/ClaimLinkSheet/ClaimLinkSheet.copy"

/** What the caller needs to run `claimLinkToL1` once the user confirms. */
export interface ClaimToL1Choice {
  recipient: Address
  screener: AddressScreener
  walletName?: string
  /** What the release pays the recipient. */
  receiveAsset: WithdrawalReceiveAsset
  /** Confirm-time swap quote, persisted for the detail sheet; absent on the direct route. */
  quote?: SwapCommit
  /** Another chain: the burn pays an Across escrow for the recipient there. */
  bridge?: BridgeOutChoice
  /** Paid to the first prover of the burn's checkpoint, out of the burn. */
  proverTip: bigint
}

/** What a claim's failure reads and shows through: the front's passkey policy and its errors. */
type ClaimPlatform = Pick<WalletPlatform, "passkey" | "errors">

/**
 * The session a claim sheet runs in: the page's claims of links, its clock and this tab's stash,
 * and the account once entered.
 */
export type ClaimFlowSession = Session & {
  claims: Claims
  page: StashPage &
    LinkPage &
    Pick<Page, "platform" | "seconds" | "now"> & {
      chain: Pick<PageChainCore, "resolveTag">
      chainClock: ChainClock
    }
}

/** Home's claim sheet for one stashed link. */
export interface ClaimState {
  /** This tab's earlier read until a read here answers; null until seeded. */
  link: PaymentLink | null
  /** `link` is only this tab's earlier read: its status may be stale, so nothing is offered off it. */
  seedOnly: boolean
  /** The reads stopped: they answered, failed, or ran out of time. */
  readSettled: boolean
  /** They stopped without reading the note, which only a read here supplies. */
  noteMissed: boolean
  /** A claim this sheet started is at work. */
  claiming: boolean
  l1Open: boolean
  /** The sheet gave up deciding whether the link funds the registration: the plain prompt shows. */
  detectExpired: boolean
}

/**
 * How long the sheet waits to learn whether the link funds a registration before the prompt. A slow
 * phone takes longer than 15 s: the voucher read queues behind Home's own reads, and the quote
 * follows it.
 */
export const DETECT_BUDGET_MS = 60_000

/** What the sheet's render knows that the flow reads at a command. */
export interface ClaimInputs {
  requested: boolean
  onDone(): void
  claimDeps: SponsoredPaylinkDeps | undefined
  chainNow: number | undefined
  /** The sheet is still deciding whether the link funds the account's registration. */
  detecting: boolean
  /** What the sheet decided of that, for the hero: the flow publishes it as it reacts and ends. */
  funding: LinkFunding | null
}

/** What the flow calls out to, bound late for the suites that mock these modules. */
export const CLAIM_IO = {
  chainSeconds: ((...a) => subscribeToChainSeconds(...a)) as typeof subscribeToChainSeconds,
  claim: runClaim,
  claimToL1: ((...a) => claimLinkToL1(...a)) as typeof claimLinkToL1,
  opened: ((...a) => emitLinkOpened(...a)) as typeof emitLinkOpened,
  release: ((...a) => releaseLinkDeposit(...a)) as typeof releaseLinkDeposit,
}

/**
 * A signup review's split: quoted live while the review offers the claim, else what the claim at
 * work or sent burns, off the tip and the withdrawal fee its terms committed. Terms from an older
 * build carry no fee, and the live one stands in.
 */
export function reviewQuote(i: {
  quoting: boolean
  live: { tip?: bigint; fee?: bigint }
  terms: RegistrationTerms | null
  schedule?: RegistrationSchedule
  paylink?: bigint
}): PaylinkSignupQuote | undefined {
  const { terms } = i
  const proverTip = i.quoting ? i.live.tip : committedProverTip(terms)
  const withdrawalFee =
    i.quoting || terms?.withdrawalFee === undefined ? i.live.fee : BigInt(terms.withdrawalFee)
  if (!i.schedule || proverTip === undefined || withdrawalFee === undefined) return undefined
  return splitOf({
    paylink: i.paylink,
    schedule: i.schedule,
    proverTip,
    withdrawalFee,
    // A ticket waives the tag, and so does the signed waiver on a deposit the link pays.
    ticket: !terms?.paylinkDeposit || terms?.feeWaived === true,
  })
}

/**
 * The split a link is offered for the unfunded registration it may pay, before the tap binds it.
 * The tag is free on the terms' signed waiver, as `reviewQuote` prices it once the link is bound.
 */
export function linkDepositQuote(i: {
  terms: Pick<RegistrationTerms, "feeWaived"> | null | undefined
  schedule: RegistrationSchedule
  paylink: bigint | undefined
  proverTip: bigint
  withdrawalFee: bigint
}): PaylinkSignupQuote {
  const { terms, ...figures } = i
  return splitOf({ ...figures, ticket: terms?.feeWaived === true })
}

/** One split over front-core's funding of the same figures. */
function splitOf(i: {
  paylink: bigint | undefined
  schedule: RegistrationSchedule
  proverTip: bigint
  withdrawalFee: bigint
  ticket: boolean
}): PaylinkSignupQuote {
  const { paylink, ...rest } = i
  const figures = { ...rest, ...(paylink !== undefined ? { paylink } : {}) }
  return paylinkSignupQuote({ ...figures, funding: ticketSignupFunding(figures) })
}

/** A failure a later try may get past: a read that timed out behind other work. */
export function retryable(e: unknown): boolean {
  return retryableFailure(failureCodeOf(e))
}

const cancelled = (platform: Pick<ClaimPlatform, "passkey">, e: unknown) =>
  platform.passkey.isCancelled(e)

/** Why a claim failed, as a code for its review; undefined for a cancel, which says nothing. */
export function claimFailureReason(e: unknown, platform: ClaimPlatform): ErrorCode | undefined {
  if (cancelled(platform, e)) return undefined
  return toFailure(e).code
}

/** The error sheet for a failed claim. */
export function showClaimFailure(e: unknown, platform: Pick<WalletPlatform, "errors">): void {
  const { code } = toFailure(e)
  if (code === "paylink.windowNotOpen" || code === "paylink.windowClosed") {
    platform.errors.report(e, "paylink:claim")
  } else {
    platform.errors.report(e, "paylink:claim", {
      title: copy.claimFailed,
      message: platform.errors.message(e),
    })
  }
}

/** Resolves to the claim tx hash. `saved`: the terms write the burn is priced off. */
async function runClaim(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  fundRegistration: boolean,
  saved: Promise<void>,
  automatic = false,
): Promise<string> {
  const { platform } = deps.session.page
  const { tabStash } = platform.storage
  try {
    await saved
    const txHash = await claimSponsoredLink(deps, fragment, undefined, {
      fundRegistration,
      dropRetryable: automatic,
    })
    // A link that funds the name stays stashed: its review reports the claim and the registration
    // until the funds land.
    if (!fundRegistration) clearClaimStash(tabStash, fragment)
    return txHash
  } catch (e) {
    if (e instanceof TxInFlightError) {
      // The node has the claim: a reload must not re-offer Accept for a note this wallet spent.
      clearClaimStash(tabStash, fragment)
    } else if (!cancelled(platform, e)) {
      console.error("paylink claim failed", e)
      actionFailed(platform.telemetry.event, "paylink:claim", e)
    }
    throw e
  }
}

/**
 * The claim sheet of one stashed link. A read that does not answer within the reads' budget, on the
 * **Page**'s wall clock, settles as missed, unless a claim of the link holds the reads.
 */
export function openClaimFlow(
  session: ClaimFlowSession,
  fragment: string,
  latest: () => ClaimInputs,
  io = CLAIM_IO,
) {
  const { platform } = session.page
  const { tabStash } = platform.storage
  const state = memoryStore<ClaimState>({
    link: null,
    seedOnly: false,
    readSettled: false,
    noteMissed: false,
    claiming: false,
    l1Open: false,
    detectExpired: false,
  })
  const set = (patch: Partial<ClaimState>) => state.set({ ...state.get(), ...patch })
  let shown = false
  let handedOff = false
  /** A claim this sheet started is at work. */
  let mine = false
  let stopWatch: (() => void) | undefined
  /** When the sheet opened or the reads last moved: a budget later, they settle as missed. */
  let readSince = session.page.now()
  /** The account, once built; none for a visitor. */
  let entered: ObsidionAccount | undefined
  const released = new Set<string>()
  const running = () => session.claims.state.get().running.has(fragment)
  const begin = () => {
    mine = true
    session.claims.start(fragment)
  }
  const finish = () => {
    mine = false
    session.claims.end(fragment)
  }

  const stalled = () => {
    const { readSettled } = state.get()
    if (readSettled || running() || session.page.now() - readSince < LINK_READ_BUDGET_MS) return
    set({ readSettled: true, noteMissed: true })
    react()
  }

  /** The chain time the flow follows itself, so a link that expires on a tick is acted on. */
  let ticked: number | undefined
  const chainNow = () => ticked ?? latest().chainNow

  const watch = () => {
    stopWatch?.()
    stopWatch = undefined
    if (!shown) return
    readSince = session.page.now()
    stopWatch = watchLink(
      session,
      fragment,
      (fresh) => {
        readSince = session.page.now()
        set({ link: fresh, seedOnly: false })
        react()
      },
      (e) =>
        platform.errors.report(e, "paylink:status", {
          message: fmt(copy.statusFailed, { reason: platform.errors.message(e) }),
        }),
      (noteRead) => {
        set({ readSettled: true, noteMissed: !noteRead })
        react()
      },
    )
  }
  const reread = () => {
    set({ readSettled: false, noteMissed: false })
    watch()
  }

  /** What the link's registration asks of this sheet as the reads and the records move. */
  const react = () => {
    if (shown) session.claims.fund(latest().funding)
    const burns = session.withdrawals.list.get()
    const address = entered?.getAddress().toString()
    if (!shown || !burns.hydrated || address === undefined) return
    const continuation = ticketSignupContinuation(session, fragment, address, burns.records)
    if (continuation === null) {
      if (!ticketSignupSpent(session, fragment, burns.records)) return
      clearClaimStash(tabStash, fragment)
      return latest().onDone()
    }
    const s = state.get()
    const link = s.link && withExpiry(s.link, chainNow())
    const closed = !s.seedOnly && link !== null && link.status !== "unclaimed" && !running()
    const { activation, record } = continuation
    if (closed && activation.state !== "submitted" && !released.has(record.sipaAddress)) {
      released.add(record.sipaAddress)
      io.release(session, record)
    }
  }

  const handOff = () => {
    if (handedOff) return
    handedOff = true
    latest().onDone()
  }
  const onScreen = () => shown && !handedOff
  // Home's own claim of the link started: the bell carries it from here, as a send's does.
  const followAuto = () => {
    if (running() && !mine && !latest().requested) handOff()
  }
  /** Seconds until the claim is offered: none off this tab's earlier read or a missed note. */
  const offeredWait = (link: PaymentLink) => {
    const { seedOnly, noteMissed } = state.get()
    return seedOnly || noteMissed ? undefined : claimWaitSeconds(link.claimableFrom, chainNow())
  }
  const claimable = (link: PaymentLink | null): link is PaymentLink =>
    !!link &&
    withExpiry(link, chainNow()).status === "unclaimed" &&
    !running() &&
    offeredWait(link) === 0

  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      // The claim funnel's top on Home: /link redirects a signed-in visitor here without it.
      void bestEffort(
        "unknown",

        session.wallet
          .ready(signal)
          .then((wallet) => io.opened(platform.telemetry, wallet.networkId, fragment)),
      )
      if (session.account)
        void bestEffort(
          "unknown",
          session.account.ready(signal).then((account) => {
            entered = account
            react()
          }),
        )
      // A link can close on a chain tick with no store moving: each tick reacts.
      void bestEffort(
        "unknown",

        session.wallet.ready(signal).then(() => {
          if (signal.aborted) return
          const stop = io.chainSeconds(session.page.chainClock, (seconds) => {
            ticked = seconds
            react()
          })
          signal.addEventListener("abort", stop)
        }),
      )
      let link: PaymentLink
      try {
        link = seededLink(session.page, fragment)
      } catch {
        // A fragment that doesn't decode has nothing to prompt for.
        clearClaimStash(tabStash, fragment)
        latest().onDone()
        return
      }
      // Already claiming: the notification row owns it, unless the review was asked for.
      if (running() && !latest().requested) return latest().onDone()
      shown = true
      set({ link, seedOnly: readBefore(session.page, fragment) })
      const detectEnds = session.page.seconds.get() + DETECT_BUDGET_MS
      void clockPasses(session.page.seconds, detectEnds, signal).then((passed) => {
        if (passed && latest().detecting) set({ detectExpired: true })
      })
      const stops = [
        session.page.seconds.subscribe(stalled),
        session.withdrawals.list.subscribe(react),
        session.registrations.view.subscribe(react),
        session.claims.state.subscribe(followAuto),
        session.claims.state.subscribe(react),
      ]
      watch()
      react()
      signal.addEventListener("abort", () => {
        session.claims.fund(latest().funding)
        shown = false
        stopWatch?.()
        for (const stop of stops) stop()
      })
    },
    /**
     * Starts a tapped claim; false when nothing could start. `ticket`: the review of the signup the
     * link funds, read again at the tap.
     */
    claim(fundRegistration: boolean, saved: Promise<void>, ticket = fundRegistration) {
      const { link } = state.get()
      const burns = session.withdrawals.list.get()
      const address = entered?.getAddress().toString()
      // An entered account's link may fund its registration: nothing is claimed before the burns load.
      if (!claimable(link) || (address !== undefined && !burns.hydrated)) return false
      // Read again at the tap: the terms can lapse, and the burn go out elsewhere, after the render.
      if (
        ticket &&
        ticketSignupContinuation(session, fragment, address, burns.records)?.activation.state !==
          "ready"
      )
        return false
      const deps = latest().claimDeps
      if (!deps) {
        platform.errors.report(new WalletError("wallet.notReady"), "paylink:claim")
        return false
      }
      begin()
      set({ claiming: true })
      void io
        .claim(deps, fragment, fundRegistration, saved)
        .finally(finish)
        .then(
          () => onScreen() && handOff(),
          (e: unknown) => {
            // The claim reached the node and the bell follows it; offering Accept again would burn
            // the note twice.
            if (e instanceof TxInFlightError) return onScreen() && handOff()
            const reason = claimFailureReason(e, platform)
            // A closed prompt stops Home's own claim of the link too: the tap is the retry.
            if (reason === undefined) session.claims.decline(fragment)
            else session.claims.failed(fragment, reason)
            // Failed after the hand-off: the reopened prompt is the retry, and its review says why.
            if (!onScreen()) return
            set({ claiming: false })
            if (reason !== undefined) showClaimFailure(e, platform)
          },
        )
      return true
    },
    claimToL1(choice: ClaimToL1Choice, onStage: (stage: WithdrawStage) => void) {
      const { link } = state.get()
      if (!link || running()) return Promise.resolve()
      if (!claimable(link)) return Promise.reject(new WalletError("invariant", copy.notClaimable))
      const deps = latest().claimDeps
      if (!deps) return Promise.reject(new WalletError("wallet.notReady"))
      // Running like an ordinary claim, so a remount mid-burn shows nothing instead of Accept. The
      // withdrawal record's own row reports the burn; the stash clears only once it mined.
      begin()
      return io
        .claimToL1(
          deps,
          fragment,
          choice.recipient,
          choice.screener,
          onStage,
          choice.walletName,
          choice.receiveAsset,
          choice.quote,
          choice.proverTip,
          choice.bridge,
        )
        .then(() => clearClaimStash(tabStash, fragment))
        .finally(finish)
    },
    handOff,
    dismiss() {
      clearClaimStash(tabStash, fragment)
      latest().onDone()
    },
    retryRead: reread,
    openL1: (open: boolean) => set({ l1Open: open }),
  }
}
