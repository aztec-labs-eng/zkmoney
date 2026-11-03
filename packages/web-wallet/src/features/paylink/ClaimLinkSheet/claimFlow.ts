/** Home's claim sheet for one stashed link: its state, its commands, and the reads it runs. */
import {
  memoryStore,
  readyValue,
  TxInFlightError,
  valueOf,
  type ReadonlyStore,
  type RegistrationTerms,
} from "@obsidion/front-core"
import type { RegistrationSchedule } from "@obsidion/core/types"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { EmailMismatchError } from "@obsidion/sdk"
import { showErrorModal, showReportableError } from "../../../errors/errorModal"
import { errorMessage } from "../../../errors/catalog"
import { failureCode, fireEvent } from "../../../lib/analytics"
import { fmt } from "../../../lib/fmt"
import { TimeoutError } from "../../../lib/withTimeout"
import type { Session } from "../../../session/session"
import type { WithdrawStage } from "../../withdraw/withdrawGateway"
import type { ClaimBeat, ClaimStage } from "../ClaimLinkModal"
import type { ClaimToL1Choice } from "../ClaimToL1Modal"
import { claimWaitSeconds, claimWindowRevertCopy, withExpiry } from "../claimWindow"
import { clearClaimStash } from "../claimStash"
import { obtainEmailClaimProof, type EmailClaimOwner } from "../emailClaim"
import { GoogleSignInCancelled } from "../googleAuth"
import { LINK_READ_BUDGET_MS, readBefore, seededLink, watchLink } from "../linkStatus"
import {
  claimLinkToL1,
  claimSponsoredLink,
  emitLinkOpened,
  VoucherReadError,
  type SponsoredPaylinkDeps,
  type ViewLinkDeps,
} from "../sponsoredPaylink"
import {
  fundingRefusalCopy,
  releaseLinkDeposit,
  ticketSignupCommitted,
  ticketSignupContinuation,
} from "../ticketContinuation"
import { committedProverTip } from "../../registration/registrationTerms"
import { paylinkSignupQuote, type PaylinkSignupQuote } from "../paylinkSignupQuote"
import type { PaymentLink } from "../types"
import copy from "./ClaimLinkSheet.copy"
import { CLAIM_START, claimTransition, type ClaimEvent, type ClaimState } from "./claimTransition"

/** How long the sheet waits to learn whether the link funds a registration before the prompt. */
const DETECT_BUDGET_MS = 15_000

export type ClaimOwn = Pick<
  Session,
  | "claims"
  | "registrations"
  | "withdrawals"
  | "wallet"
  | "contractService"
  | "account"
  | "auth"
  | "zkJwtProofs"
> &
  Partial<Pick<Session, "token" | "teeSigner">>

/** What the sheet's render knows that the flow reads at a command. */
export interface ClaimInputs {
  requested: boolean
  onDone(): void
  chainNow: number | undefined
  /** The sheet is still deciding whether the link funds the account's registration. */
  detecting: boolean
}

/** What the flow calls out to; tests stand in for any of them. */
export const CLAIM_IO = {
  watch: ((...a) => watchLink(...a)) as typeof watchLink,
  claim: runClaim,
  claimToL1: ((...a) => claimLinkToL1(...a)) as typeof claimLinkToL1,
  opened: ((...a) => emitLinkOpened(...a)) as typeof emitLinkOpened,
  release: ((...a) => releaseLinkDeposit(...a)) as typeof releaseLinkDeposit,
}

/** Everything a sponsored paylink call needs, once every resource is ready. */
export function paylinkDepsOf(own: ClaimOwn): SponsoredPaylinkDeps | undefined {
  const wallet = valueOf(own.wallet)
  const account = own.account && valueOf(own.account)
  const tokenService = own.token && valueOf(own.token)
  const teeSigner = own.teeSigner && valueOf(own.teeSigner)
  const contractService = valueOf(own.contractService)
  return wallet && account && tokenService && teeSigner && contractService
    ? {
        wallet,
        account,
        tokenService,
        teeSigner,
        contractService,
        rollupAddress: wallet.networkId,
      }
    : undefined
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
  sweepFee?: bigint
}): PaylinkSignupQuote | undefined {
  const { terms } = i
  const proverTip = i.quoting ? i.live.tip : committedProverTip(terms)
  const withdrawalFee =
    i.quoting || terms?.withdrawalFee === undefined ? i.live.fee : BigInt(terms.withdrawalFee)
  if (!i.schedule || proverTip === undefined || withdrawalFee === undefined) return undefined
  return paylinkSignupQuote({
    ...(i.paylink !== undefined ? { paylink: i.paylink } : {}),
    schedule: i.schedule,
    sweepFee: i.sweepFee,
    proverTip,
    withdrawalFee,
    ticket: !terms?.paylinkDeposit,
  })
}

/** A failure a later try may get past: a read that timed out behind other work. */
export function retryable(e: unknown): boolean {
  return (
    e instanceof VoucherReadError ||
    e instanceof TimeoutError ||
    (e instanceof Error && e.cause instanceof TimeoutError)
  )
}

const cancelled = (e: unknown) => isPasskeyCancelled(e) || e instanceof GoogleSignInCancelled

/** Why a claim failed, for its review; undefined for a cancel, which says nothing. */
export function claimFailureReason(e: unknown): string | undefined {
  if (cancelled(e)) return undefined
  return (
    claimWindowRevertCopy(e)?.message ??
    fundingRefusalCopy(e) ??
    (e instanceof Error ? errorMessage(e) : copy.unknownFailure)
  )
}

/** The error sheet for a failed claim. */
export function showClaimFailure(e: unknown, reason: string): void {
  const windowCopy = claimWindowRevertCopy(e)
  if (e instanceof EmailMismatchError) {
    showErrorModal({ title: copy.emailMismatch, message: reason, context: "paylink:claim" })
  } else if (windowCopy) {
    showErrorModal({ ...windowCopy, context: "paylink:claim" })
  } else {
    showReportableError(e, "paylink:claim", { title: copy.claimFailed, message: reason })
  }
}

/** Resolves to the claim tx hash. `saved`: the terms write the burn is priced off. */
async function runClaim(
  own: EmailClaimOwner,
  deps: SponsoredPaylinkDeps,
  fragment: string,
  link: PaymentLink,
  onStage: (stage: ClaimStage) => void,
  fundRegistration: boolean,
  saved: Promise<void>,
  signal?: AbortSignal,
): Promise<string> {
  try {
    await saved
    const zkProof =
      link.flavor === "email"
        ? await obtainEmailClaimProof(
            own,
            deps.account.getAddress(),
            {
              paylinkType: DEFAULT_CONTRACTS.paylinkEmail,
              email: link.email,
              commitment: link.commitment,
            },
            onStage,
            signal,
          )
        : undefined
    const txHash = await claimSponsoredLink(
      deps,
      fragment,
      onStage,
      zkProof,
      fundRegistration ? { fundRegistration: true } : undefined,
    )
    // A link that funds the name stays stashed: its review reports the claim and the registration
    // until the funds land.
    if (!fundRegistration) clearClaimStash(fragment)
    return txHash
  } catch (e) {
    if (e instanceof TxInFlightError) {
      // The node has the claim: a reload must not re-offer Accept for a note this wallet spent.
      clearClaimStash(fragment)
    } else if (!(e instanceof EmailMismatchError) && !cancelled(e)) {
      console.error("paylink claim failed", e)
      fireEvent("action_failed", { action: "paylink:claim", code: failureCode(e) })
    }
    throw e
  }
}

export interface ClaimFlow {
  state: ReadonlyStore<ClaimState>
  start(signal: AbortSignal): void
  /**
   * Starts a tapped claim; false when nothing could start. `ticket`: the review of the signup the
   * link funds, read again at the tap.
   */
  claim(fundRegistration: boolean, saved: Promise<void>, ticket?: boolean): boolean
  claimToL1(choice: ClaimToL1Choice, onStage: (stage: WithdrawStage) => void): Promise<void>
  /** The sheet leaves: from here the claim's row reports it. */
  handOff(): void
  dismiss(): void
  retryRead(): void
  openL1(open: boolean): void
  cancelSignIn(): void
}

/**
 * The claim sheet of one stashed link. It seeds the link off this tab's earlier read and reads it
 * again; a read that does not answer within the reads' budget ends where reads that kept missing
 * the note do, on the re-read, though a claim of this link holds that budget. It follows the
 * registration the link may fund: a signup moved past the claim clears the link, and a fresh read
 * that finds the link closed hands the deposit it was to pay back to the user.
 */
export function openClaimFlow(
  own: ClaimOwn,
  fragment: string,
  live: () => ClaimInputs,
  io = CLAIM_IO,
): ClaimFlow {
  const state = memoryStore<ClaimState>(CLAIM_START)
  const send = (e: ClaimEvent) => state.set(claimTransition(state.get(), e))
  let shown = false
  let handedOff = false
  let signIn: AbortController | null = null
  let stopWatch: (() => void) | undefined
  let stall: ReturnType<typeof setTimeout> | undefined
  const released = new Set<string>()
  const running = () => own.claims.state.get().running.has(fragment)
  const busy = () => state.get().claiming || running()
  const account = () => (own.account ? valueOf(own.account) : undefined)

  const armStall = () => {
    clearTimeout(stall)
    if (state.get().readSettled) return
    stall = setTimeout(() => {
      if (busy()) return armStall()
      send({ type: "settled", noteRead: false })
      react()
    }, LINK_READ_BUDGET_MS)
  }

  const statusDeps = (): ViewLinkDeps | undefined => {
    const wallet = valueOf(own.wallet)
    const contractService = valueOf(own.contractService)
    return wallet && contractService ? { wallet, contractService, account: account() } : undefined
  }
  let watched: ViewLinkDeps | undefined
  const watch = () => {
    stopWatch?.()
    stopWatch = undefined
    const deps = statusDeps()
    watched = deps
    if (!deps || !shown) return
    armStall()
    stopWatch = io.watch(
      deps,
      fragment,
      (fresh) => {
        send({ type: "read", link: fresh })
        armStall()
        react()
      },
      (e) =>
        showReportableError(e, "paylink:status", {
          message: fmt(copy.statusFailed, { reason: errorMessage(e) }),
        }),
      (noteRead) => {
        clearTimeout(stall)
        send({ type: "settled", noteRead })
        react()
      },
    )
  }
  const depsChanged = () => {
    const next = statusDeps()
    if (
      next?.wallet !== watched?.wallet ||
      next?.contractService !== watched?.contractService ||
      next?.account !== watched?.account
    ) {
      send({ type: "reread" })
      watch()
    }
  }

  /** What the link's registration asks of this sheet as the reads and the records move. */
  const react = () => {
    const burns = own.withdrawals.list.get()
    const address = account()?.getAddress().toString()
    if (!shown || !burns.hydrated || address === undefined) return
    const continuation = ticketSignupContinuation(fragment, address, burns.records)
    if (continuation === null) {
      if (!ticketSignupCommitted(fragment)) return
      // The registration moved past the claim, its funds seen: the link is done with.
      clearClaimStash(fragment)
      return live().onDone()
    }
    const s = state.get()
    const link = s.link && withExpiry(s.link, live().chainNow)
    const closed = !s.seedOnly && link !== null && link.status !== "unclaimed" && !busy()
    const { activation, record } = continuation
    const key = `${record.account}:${record.tag}`
    if (closed && activation.state !== "submitted" && !released.has(key)) {
      released.add(key)
      io.release(record)
    }
    const unreadable = s.readSettled && link?.status === "unclaimed" && link.claimableFrom == null
    // What the automatic claim cannot get past on its own: the hero asks for the tap.
    if (activation.state === "ready" && (link?.flavor === "email" || unreadable || closed))
      own.claims.gaveUp(fragment)
  }

  const handOff = () => {
    if (handedOff) return
    handedOff = true
    live().onDone()
  }
  const onScreen = () => shown && !handedOff

  return {
    state: state.readonly,
    start(signal) {
      // The claim funnel's top on Home: /link redirects a signed-in visitor here without it.
      void readyValue(own.wallet, signal).then(
        (wallet) => io.opened(wallet.networkId, fragment),
        () => undefined,
      )
      let link: PaymentLink
      try {
        link = seededLink(fragment)
      } catch {
        // A fragment that doesn't decode has nothing to prompt for.
        clearClaimStash(fragment)
        live().onDone()
        return
      }
      // Already claiming: the notification row owns it, unless the review was asked for.
      if (running() && !live().requested) return live().onDone()
      shown = true
      send({ type: "seeded", link, seedOnly: readBefore(fragment) })
      const detect = setTimeout(
        () => live().detecting && send({ type: "detectExpired" }),
        DETECT_BUDGET_MS,
      )
      const stops = [
        own.wallet.subscribe(depsChanged),
        own.contractService.subscribe(depsChanged),
        ...(own.account ? [own.account.subscribe(depsChanged)] : []),
        own.withdrawals.list.subscribe(react),
        own.registrations.view.subscribe(react),
      ]
      watch()
      react()
      signal.addEventListener("abort", () => {
        shown = false
        stopWatch?.()
        clearTimeout(stall)
        clearTimeout(detect)
        for (const stop of stops) stop()
      })
    },
    claim(fundRegistration, saved, ticket = fundRegistration) {
      const { link } = state.get()
      const inputs = live()
      const wait = link && claimWaitSeconds(link.claimableFrom, inputs.chainNow)
      const offered = state.get().seedOnly || state.get().noteMissed ? undefined : wait
      const burns = own.withdrawals.list.get()
      const address = account()?.getAddress().toString()
      if (
        !link ||
        withExpiry(link, inputs.chainNow).status !== "unclaimed" ||
        running() ||
        offered !== 0 ||
        // An entered account's link may fund its registration: nothing is claimed before the burns load.
        (address !== undefined && !burns.hydrated)
      )
        return false
      // Read again at the tap: the terms can lapse, and the burn go out elsewhere, after the render.
      if (
        ticket &&
        (address === undefined ||
          ticketSignupContinuation(fragment, address, burns.records)?.activation.state !== "ready")
      )
        return false
      const deps = paylinkDepsOf(own)
      if (!deps) {
        showReportableError(new Error(copy.loading), "paylink:claim")
        return false
      }
      own.claims.start(fragment)
      send({ type: "started", tapped: true })
      // Only the Google popup is abortable; once the proof or the claim is running, nothing is.
      const abort = new AbortController()
      signIn = abort
      const stage = (s: ClaimStage) => {
        // Proving and submitting start before the passkey prompt; the sheet keeps its last beat.
        if (onScreen() && s !== "proving" && s !== "submitting")
          send({ type: "beat", beat: s as ClaimBeat })
      }
      void io.claim(own, deps, fragment, link, stage, fundRegistration, saved, abort.signal).then(
        () => {
          own.claims.end(fragment)
          signIn = null
          if (onScreen()) handOff()
        },
        (e: unknown) => {
          own.claims.end(fragment)
          signIn = null
          // The claim reached the node and the bell follows it; offering Accept again would burn
          // the note twice.
          if (e instanceof TxInFlightError) return onScreen() && handOff()
          const reason = claimFailureReason(e)
          if (reason !== undefined) own.claims.failed(fragment, reason)
          // Failed after the hand-off: the reopened prompt is the retry, and its review says why.
          if (!onScreen()) return
          send({ type: "ended" })
          if (reason !== undefined) showClaimFailure(e, reason)
        },
      )
      return true
    },
    claimToL1(choice, onStage) {
      const { link } = state.get()
      if (!link || running()) return Promise.resolve()
      const wait = claimWaitSeconds(link.claimableFrom, live().chainNow)
      const offered = state.get().seedOnly || state.get().noteMissed ? undefined : wait
      if (withExpiry(link, live().chainNow).status !== "unclaimed" || offered !== 0)
        return Promise.reject(new Error(copy.notClaimable))
      const deps = paylinkDepsOf(own)
      if (!deps) return Promise.reject(new Error(copy.loading))
      // Running like an ordinary claim, so a remount mid-burn shows nothing instead of Accept. The
      // withdrawal record's own row reports the burn; the stash clears only once it mined.
      own.claims.start(fragment)
      const { recipient, screener, walletName, receiveAsset, quote, zkProof, swap, proverTip } =
        choice
      return io
        .claimToL1(
          deps,
          fragment,
          recipient,
          screener,
          onStage,
          walletName,
          receiveAsset,
          quote,
          zkProof,
          swap,
          proverTip,
        )
        .then(() => clearClaimStash(fragment))
        .finally(() => own.claims.end(fragment))
    },
    handOff,
    dismiss() {
      clearClaimStash(fragment)
      live().onDone()
    },
    retryRead() {
      send({ type: "reread" })
      watch()
    },
    openL1: (open) => send({ type: "l1", open }),
    cancelSignIn: () => signIn?.abort(),
  }
}
