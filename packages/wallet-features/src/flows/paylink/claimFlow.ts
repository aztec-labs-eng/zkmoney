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

export interface ClaimToL1Choice {
  recipient: Address
  screener: AddressScreener
  walletName?: string
  receiveAsset: WithdrawalReceiveAsset
  quote?: SwapCommit
  bridge?: BridgeOutChoice
  proverTip: bigint
}

type ClaimPlatform = Pick<WalletPlatform, "passkey" | "errors">

export type ClaimFlowSession = Session & {
  claims: Claims
  page: StashPage &
    LinkPage &
    Pick<Page, "platform" | "seconds" | "now"> & {
      chain: Pick<PageChainCore, "resolveTag">
      chainClock: ChainClock
    }
}

export interface ClaimState {
  link: PaymentLink | null
  seedOnly: boolean
  readSettled: boolean
  noteMissed: boolean
  claiming: boolean
  l1Open: boolean
  detectExpired: boolean
}

export const DETECT_BUDGET_MS = 60_000

export interface ClaimInputs {
  requested: boolean
  onDone(): void
  claimDeps: SponsoredPaylinkDeps | undefined
  chainNow: number | undefined
  detecting: boolean
  funding: LinkFunding | null
}

export const CLAIM_IO = {
  chainSeconds: ((...a) => subscribeToChainSeconds(...a)) as typeof subscribeToChainSeconds,
  claim: runClaim,
  claimToL1: ((...a) => claimLinkToL1(...a)) as typeof claimLinkToL1,
  opened: ((...a) => emitLinkOpened(...a)) as typeof emitLinkOpened,
  release: ((...a) => releaseLinkDeposit(...a)) as typeof releaseLinkDeposit,
}

export function reviewQuote(i: {
  quoting: boolean
  live: { tip?: bigint; fee?: bigint }
  terms: RegistrationTerms | null
  schedule?: RegistrationSchedule
  paylink?: bigint
  sweepFee?: bigint
}): PaylinkSignupQuote | undefined {
  const { terms } = i
  const proverTip = i.quoting ? i.live.tip : committedProverTip(terms)
  const withdrawalFee =
    i.quoting || terms?.withdrawalFee === undefined ? i.live.fee : BigInt(terms.withdrawalFee)
  if (!i.schedule || proverTip === undefined || withdrawalFee === undefined) return undefined
  const figures = {
    ...(i.paylink !== undefined ? { paylink: i.paylink } : {}),
    schedule: i.schedule,
    sweepFee: i.sweepFee,
    proverTip,
    withdrawalFee,
    ticket: !terms?.paylinkDeposit || terms?.feeWaived === true,
  }
  return paylinkSignupQuote({ ...figures, funding: ticketSignupFunding(figures) })
}

export function retryable(e: unknown): boolean {
  return retryableFailure(failureCodeOf(e))
}

const cancelled = (platform: Pick<ClaimPlatform, "passkey">, e: unknown) =>
  platform.passkey.isCancelled(e)

export function claimFailureReason(e: unknown, platform: ClaimPlatform): ErrorCode | undefined {
  if (cancelled(platform, e)) return undefined
  return toFailure(e).code
}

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
    if (!fundRegistration) clearClaimStash(tabStash, fragment)
    return txHash
  } catch (e) {
    if (e instanceof TxInFlightError) {
      clearClaimStash(tabStash, fragment)
    } else if (!cancelled(platform, e)) {
      console.error("paylink claim failed", e)
      actionFailed(platform.telemetry.event, "paylink:claim", e)
    }
    throw e
  }
}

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
  let mine = false
  let stopWatch: (() => void) | undefined
  let readSince = session.page.now()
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
  const followAuto = () => {
    if (running() && !mine && !latest().requested) handOff()
  }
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
        clearClaimStash(tabStash, fragment)
        latest().onDone()
        return
      }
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
    claim(fundRegistration: boolean, saved: Promise<void>, ticket = fundRegistration) {
      const { link } = state.get()
      const burns = session.withdrawals.list.get()
      const address = entered?.getAddress().toString()
      if (!claimable(link) || (address !== undefined && !burns.hydrated)) return false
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
            if (e instanceof TxInFlightError) return onScreen() && handOff()
            const reason = claimFailureReason(e, platform)
            if (reason === undefined) session.claims.decline(fragment)
            else session.claims.failed(fragment, reason)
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
