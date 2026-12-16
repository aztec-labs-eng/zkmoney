/**
 * A split's link, as a payer opens it. They pick their share, or the open place when they are not on
 * the list, then a way to pay it. Where the list names nobody, they take the split's next open place
 * without a pick. A payer with an account goes on to pay the share from their balance. A payer with
 * none pays by crypto wallet at a deposit address the requester was told of, or by one of the
 * requester's own ways and says so. What only the web builds reaches the flow as deps: the rollup
 * the tab verified, and the L1 client over the web's transport.
 */
import type { PublicClient } from "viem"
import { bestEffort } from "@obsidion/core/errors"
import {
  memoryStore,
  splitShareRequestId,
  type Page,
  type PaidClaims,
  type ReadonlyStore,
  type RequestInlinePacket,
  type Split,
} from "@obsidion/front-core/headless"
import { decodeLinkFragment, LinkKind } from "@obsidion/sdk"
import { splitPicker, type SentShare } from "./splitLanding"
import type { resolveAccountlessRequest } from "../requests/accountlessRequest"
import { resolvePanel, type AccountlessRequestDeps } from "../requests/requestLandingFlow"
import { reportPaidAnotherWay } from "../requests/requestReports"
import { reportDepositAddress, shareRequest, type ShareReport } from "./splitReports"
import type { Claim } from "../requests/requestLandingTransition"
import {
  splitLandingStep,
  splitLandingTransition,
  type CryptoPay,
  type SplitLanding,
  type SplitLandingEvent,
} from "./splitLandingTransition"

/** The seed a split's link fragment carries; undefined for any other fragment. */
export function splitSeed(fragment: string): Uint8Array | undefined {
  const decoded = decodeLinkFragment(fragment)
  return decoded?.kind === LinkKind.Split ? decoded.seed : undefined
}

/** What a payer tells the requester; a test replaces the messaging client's. */
export interface ShareReports {
  depositAddress(share: ShareReport, sipaAddress: string): Promise<void>
  paidAnotherWay(share: ShareReport, method: number): Promise<void>
}

export interface SplitLandingDeps {
  page: AccountlessRequestDeps["page"] & Page
  seed: Uint8Array
  /** The rollup the tab verified before the app mounted. */
  rollupAddress: () => Promise<string>
  /** The L1 client the deposit address resolves over. */
  publicClient: () => PublicClient
  resolveRequest: typeof resolveAccountlessRequest
  /** Every token a SIPA of the table accepts: the page's deposit tokens unless a test replaces it. */
  acceptedTokens?: AccountlessRequestDeps["acceptedTokens"]
  reports?: ShareReports
  /** What this device told requesters it paid: the page's unless a test replaces it. */
  claims?: PaidClaims
}

export interface SplitLandingInputs {
  /** The split as the payer's page last read it. */
  split: Split
  /** The payer has an account, so a share is paid from their balance, in Home's pay sheet. */
  signedIn: boolean
  /** The signed-in payer's tag, which picks their own share where the split lists it. */
  payer?: string
  /** The share of this split the signed-in payer's sends already pay, or whether that is known. */
  sent: SentShare
  /** With an account: on to pay share `share` from the balance, in Home's pay sheet. */
  payShare(share: number): void
}

export interface SplitLandingFlow {
  state: ReadonlyStore<SplitLanding>
  start(signal: AbortSignal): void
  pick(share: number): void
  /**
   * On with the share the list has chosen: to its ways to pay, or with an account, to pay it from
   * the balance.
   */
  next(): void
  back(): void
  /** Opens the crypto wallet's pay sheet once its address reached the requester. */
  payCrypto(): void
  /** Resolves and reports again: Try again, or a fee that moved under the sheet. */
  retryCrypto(): void
  cryptoPaid(): void
  closeCrypto(): void
  payZkMoney(): void
  payMethod(method: number): void
  /** The payer paid by the way on screen: the requester hears so, and confirms it. */
  sent(): void
  /** Says again that the payer paid the share, for a requester who hasn't confirmed it. */
  remind(): void
}

/** The request a share is paid as: the share's id, its amount, and the requester's tag and pin. */
function sharePacket(
  split: Split,
  seed: Uint8Array,
  share: number,
  networkId: string,
): RequestInlinePacket {
  const { token, requester, note } = split
  return {
    requestId: splitShareRequestId(seed, share),
    requesterTag: requester.tag,
    amountAtomic: split.shares[share]!.amountAtomic,
    tokenSymbol: token.symbol,
    tokenDecimals: token.decimals,
    tokenAddress: token.address,
    networkId,
    ...(note && { note }),
    ...(requester.address && { requesterAddress: requester.address }),
  }
}

export function openSplitLandingFlow(
  deps: SplitLandingDeps,
  latest: () => SplitLandingInputs,
): SplitLandingFlow {
  const { page, seed } = deps
  const reports: ShareReports = deps.reports ?? {
    depositAddress: (share, address) => reportDepositAddress(page, share, address),
    paidAnotherWay: (share, method) => reportPaidAnotherWay(page, shareRequest(share), method),
  }
  const claims = deps.claims ?? page.paidClaims
  const state = memoryStore<SplitLanding>({ step: "pick", restoring: true })
  // Each command and event starts from the step as the split now reads.
  const current = () => {
    const { split, signedIn, payer, sent } = latest()
    return splitLandingStep(
      state.get(),
      split,
      signedIn ? { ...(payer && { payer }), sent } : undefined,
    )
  }
  const dispatch = (event: SplitLandingEvent) => state.set(splitLandingTransition(current(), event))
  let shown: AbortSignal | undefined
  let attempts = 0

  /** Tells the requester the payer paid `share` by `method`, and keeps the claim on this device. */
  const claim = async (share: number, method: number): Promise<Claim> => {
    await reports.paidAnotherWay(await shareReport(share), method)
    const at = page.now()
    await bestEffort(
      "unknown",
      claims.save({ requestId: splitShareRequestId(seed, share), method, at }),
    )
    return { method, at }
  }

  /** The first share still owed that this device said it paid. */
  const savedClaim = async (): Promise<{ share: number; claim: Claim } | undefined> => {
    const { split } = latest()
    if (split.cancelled) return undefined
    for (const [share, { state: owed }] of split.shares.entries()) {
      if (owed !== "owed") continue
      const saved = await claims.get(splitShareRequestId(seed, share))
      if (saved) return { share, claim: { method: saved.method, at: saved.at } }
    }
    return undefined
  }

  /** The link opens on a share this device said it paid; until that is read, nothing is paid. */
  const restore = async (signal: AbortSignal) => {
    const found = await bestEffort("unknown", savedClaim())
    if (signal.aborted) return
    dispatch(found ? { type: "claimed", ...found } : { type: "restored" })
  }

  const shareReport = async (share: number): Promise<ShareReport> => ({
    seed,
    share,
    requesterTag: latest().split.requester.tag,
    networkId: await deps.rollupAddress(),
  })

  /**
   * The open place pays the split's own address while it is current and unpaid; any other share,
   * or an open place whose address is gone, gets a fresh one, which the requester hears of before
   * the payer sees it.
   */
  const prepareCrypto = async (share: number, attempt: number): Promise<CryptoPay> => {
    const { split } = latest()
    const shared = "open" in split.shares[share]!.payer ? split.deposit : undefined
    const fresh = sharePacket(split, seed, share, await deps.rollupAddress())
    const resolve = (packet: RequestInlinePacket) =>
      resolvePanel({ ...deps, packet, standing: false })
    const offered: RequestInlinePacket = shared
      ? { ...fresh, sipaAddress: shared.address, sipaDeployment: shared.deployment }
      : fresh
    let packet = offered
    let panel = await resolve(packet)
    if (shared && panel.kind === "resolved" && panel.result.deployment === "expired") {
      packet = fresh
      panel = await resolve(packet)
    }
    if (panel.kind === "problem") return { attempt, kind: "problem", problem: panel.problem }
    if (panel.kind !== "resolved")
      return panel.kind === "error" && panel.final !== undefined
        ? { attempt, kind: "failed", error: panel.final, final: true }
        : { attempt, kind: "failed" }
    const { result } = panel
    if (result.sipaAddress.toLowerCase() !== shared?.address.toLowerCase()) {
      try {
        await reports.depositAddress(await shareReport(share), result.sipaAddress)
      } catch (error) {
        return { attempt, kind: "failed", error }
      }
    }
    return { attempt, kind: "ready", packet, result }
  }

  const quote = () => {
    const now = current()
    if (now.step !== "route") return
    const attempt = ++attempts
    const signal = shown
    dispatch({ type: "crypto", attempt })
    void bestEffort("unknown", prepareCrypto(now.share, attempt)).then((crypto) => {
      if (!signal?.aborted)
        dispatch({ type: "cryptoSettled", crypto: crypto ?? { attempt, kind: "failed" } })
    })
  }

  return {
    state: state.readonly,
    start(signal) {
      shown = signal
      void restore(signal)
    },
    pick: (share) => dispatch({ type: "pick", share }),
    next() {
      const now = current()
      if (now.step !== "pick" || now.checking) return
      const { split, signedIn, payer, payShare } = latest()
      const share = splitPicker(split, payer, now.picked).chosen
      if (share === undefined) return
      if (signedIn) payShare(share)
      else dispatch({ type: "continue", share })
    },
    back: () => dispatch({ type: "back" }),
    payCrypto: quote,
    retryCrypto: quote,
    cryptoPaid: () => dispatch({ type: "cryptoPaid" }),
    closeCrypto: () => dispatch({ type: "cryptoClosed" }),
    payZkMoney: () => dispatch({ type: "zkMoney" }),
    payMethod: (method) => dispatch({ type: "method", method }),
    sent() {
      const now = current()
      if (now.step !== "method" || now.report.kind === "sending") return
      const signal = shown
      dispatch({ type: "reporting" })
      void claim(now.share, now.method).then(
        (said) => !signal?.aborted && dispatch({ type: "reported", claim: said }),
        (error: unknown) => !signal?.aborted && dispatch({ type: "reportFailed", error }),
      )
    },
    remind() {
      const now = current()
      if (now.step !== "paid" || !now.claim || now.remind?.kind === "sending") return
      const { split } = latest()
      if (split.cancelled || split.shares[now.share]?.state !== "owed") return
      const signal = shown
      dispatch({ type: "reminding" })
      void claim(now.share, now.claim.method).then(
        (said) => !signal?.aborted && dispatch({ type: "reminded", claim: said }),
        (error: unknown) => !signal?.aborted && dispatch({ type: "remindFailed", error }),
      )
    },
  }
}
