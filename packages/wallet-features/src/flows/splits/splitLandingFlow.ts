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

export function splitSeed(fragment: string): Uint8Array | undefined {
  const decoded = decodeLinkFragment(fragment)
  return decoded?.kind === LinkKind.Split ? decoded.seed : undefined
}

export interface ShareReports {
  depositAddress(share: ShareReport, sipaAddress: string): Promise<void>
  paidAnotherWay(share: ShareReport, method: number): Promise<void>
}

export interface SplitLandingDeps {
  page: AccountlessRequestDeps["page"] & Page
  seed: Uint8Array
  rollupAddress: () => Promise<string>
  publicClient: () => PublicClient
  resolveRequest: typeof resolveAccountlessRequest
  acceptedTokens?: AccountlessRequestDeps["acceptedTokens"]
  reports?: ShareReports
  claims?: PaidClaims
}

export interface SplitLandingInputs {
  split: Split
  signedIn: boolean
  payer?: string
  sent: SentShare
  payShare(share: number): void
}

export interface SplitLandingFlow {
  state: ReadonlyStore<SplitLanding>
  start(signal: AbortSignal): void
  pick(share: number): void
  next(): void
  back(): void
  payCrypto(): void
  retryCrypto(): void
  cryptoPaid(): void
  closeCrypto(): void
  payZkMoney(): void
  payMethod(method: number): void
  sent(): void
  remind(): void
}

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

  const claim = async (share: number, method: number): Promise<Claim> => {
    await reports.paidAnotherWay(await shareReport(share), method)
    const at = page.now()
    await bestEffort(
      "unknown",
      claims.save({ requestId: splitShareRequestId(seed, share), method, at }),
    )
    return { method, at }
  }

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
