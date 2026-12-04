/**
 * A split's link, as a payer opens it. They pick their share, or the open place when they are not on
 * the list, then a way to pay it. Where the list names nobody, they take the split's next open place
 * without a pick. A payer with an account hands the share to the contact send screen. A payer with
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
  type ReadonlyStore,
  type RequestInlinePacket,
  type Split,
} from "@obsidion/front-core/headless"
import { decodeLinkFragment, LinkKind } from "@obsidion/sdk"
import { shareTokens, splitPicker } from "./splitLanding"
import type { resolveAccountlessRequest } from "../requests/accountlessRequest"
import {
  resolvePanel,
  type AccountlessRequestDeps,
  type LinkRequest,
} from "../requests/requestLandingFlow"
import { reportPaidAnotherWay } from "../requests/requestReports"
import { reportDepositAddress, shareRequest, type ShareReport } from "./splitReports"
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
}

export interface SplitLandingInputs {
  /** The split as the payer's page last read it. */
  split: Split
  /** The payer has an account, so a share hands off to the contact send screen. */
  signedIn: boolean
  /** The signed-in payer's tag, which picks their own share where the split lists it. */
  payer?: string
  navigate: (to: string, options: { state: { request: LinkRequest } }) => void
  /** The landing's path and fragment, which the send screen links back to. */
  link: string
}

export interface SplitLandingFlow {
  state: ReadonlyStore<SplitLanding>
  start(signal: AbortSignal): void
  pick(share: number): void
  /**
   * On with the share the list has chosen: to its ways to pay, or with an account, to the send
   * screen.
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
  const state = memoryStore<SplitLanding>({ step: "pick" })
  // Each command and event starts from the step as the split now reads.
  const current = () => splitLandingStep(state.get(), latest().split)
  const dispatch = (event: SplitLandingEvent) => state.set(splitLandingTransition(current(), event))
  let shown: AbortSignal | undefined
  let attempts = 0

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
    },
    pick: (share) => dispatch({ type: "pick", share }),
    next() {
      const now = current()
      if (now.step !== "pick") return
      const { split, signedIn, payer, navigate, link } = latest()
      const share = splitPicker(split, payer, now.picked).chosen
      if (share === undefined) return
      if (!signedIn) return dispatch({ type: "continue", share })
      const tag = split.requester.tag
      navigate(`/contacts/${encodeURIComponent(tag)}/send`, {
        state: {
          request: {
            id: splitShareRequestId(seed, share),
            tag,
            amount: shareTokens(split, share),
            source: "link",
            ...(split.requester.address && { requesterPin: split.requester.address }),
            ...(split.note && { note: split.note }),
            link,
            standing: false,
          },
        },
      })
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
      void shareReport(now.share)
        .then((share) => reports.paidAnotherWay(share, now.method))
        .then(
          () => !signal?.aborted && dispatch({ type: "reported" }),
          (error: unknown) => !signal?.aborted && dispatch({ type: "reportFailed", error }),
        )
    },
  }
}
