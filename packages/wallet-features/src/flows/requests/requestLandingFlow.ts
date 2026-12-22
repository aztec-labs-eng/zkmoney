import type { Address, PublicClient } from "viem"
import { bestEffort, WalletError, type ErrorCode } from "@obsidion/core/errors"
import {
  decodeRequestInline,
  loadDepositTokens,
  memoryStore,
  normalizeTag,
  type DepositTokenFacts,
  type PayDetailsRef,
  type Page,
  type PageChainCore,
  type PaidClaims,
  type ReadonlyStore,
  type RegistryTagResolution,
  type RequestInlinePacket,
} from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import type { RequesterMismatch } from "../../requests/accountlessRequestErrors"
import { MISMATCH_PROBLEM, type PayProblem } from "../../requests/payProblem"
import copy from "../../requests/RequestLandingScreen/RequestLandingScreen.copy"
import { resolveTagForCommit } from "../contacts/registryResolution"
import type { PageLoaders } from "../pageChain"
import type { resolveAccountlessRequest } from "./accountlessRequest"
import { payAmount, requestAsk } from "./payMethods"
import { requestAmountDisplay, validateRequestPacket } from "./requestLink"
import {
  accountlessPanelTransition,
  requestWayTransition,
  signedInLandingTransition,
  type AccountlessPanel,
  type AccountlessPanelEvent,
  type Claim,
  type RequestWay,
  type RequestWayEvent,
  type SignedInLanding,
  type SignedInLandingEvent,
} from "./requestLandingTransition"
import { reportPaidAnotherWay, type RequestReport } from "./requestReports"

const FINAL_CODES: ReadonlySet<ErrorCode> = new Set(["contact.unregistered"])

export type LandingPage = DepositTokenFacts & {
  chain: Pick<PageChainCore, "resolveTag" | "oxideTuple">
  now: () => number
}

interface LandingDeps {
  page: LandingPage
  packet: RequestInlinePacket
  standing: boolean
  rollupAddress: () => Promise<string>
}

function standingRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(31))
  return `0x00${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`
}

export function landingPacket(
  fragment: string,
  pathTag: string | undefined,
): RequestInlinePacket | null {
  const payee = pathTag === undefined ? undefined : normalizeTag(pathTag)
  if (payee === null) return null
  if (!fragment) {
    if (!payee) return null
    return { requestId: standingRequestId(), requesterTag: payee, amountAtomic: 0n, networkId: "" }
  }
  try {
    const decoded = decodeRequestInline(fragment)
    const requesterTag = normalizeTag(decoded.requesterTag)
    if (requesterTag === null || (payee && payee !== requesterTag)) return null
    return { ...decoded, requesterTag }
  } catch {
    return null
  }
}

async function standingProblem(payee: Promise<RegistryTagResolution>): Promise<PayProblem | null> {
  const { status } = await payee
  if (status === "staleRollup") return "notUpgraded"
  return status === "resolved" ? null : "unknownPayee"
}

export const FROM_PAID = "paid"

export const fromPaidPath = (pathname: string, hash: string): string =>
  `${pathname}?${FROM_PAID}${hash}`

export const cameFromPaid = (search: string): boolean => new URLSearchParams(search).has(FROM_PAID)

export interface LinkRequest {
  id: string
  tag: string
  amount: string
  source: "link"
  requesterPin?: string
  note?: string
  link: string
  standing: boolean
}

export type SignedInHandOff = LinkPayRoute | { request: LinkRequest }

export interface LinkPayRoute {
  openLinkShare: {
    share: {
      id: string
      contactTag: string
      amountAtomic: string
      tokenDecimals: number
      note?: string
    }
    link: { requesterPin?: string }
    claim?: Claim
    payDetails?: PayDetailsRef
  }
}

export interface SignedInRequestInputs {
  navigate: (to: string, options: { replace: true; state?: SignedInHandOff }) => void
  link: string
  fromPaid: boolean
}

export interface SignedInRequestFlow {
  state: ReadonlyStore<SignedInLanding>
  start(signal: AbortSignal): void
}

export function openSignedInRequestFlow(
  {
    page,
    packet,
    standing,
    rollupAddress,
    claims,
  }: LandingDeps & { claims: Pick<PaidClaims, "get"> },
  latest: () => SignedInRequestInputs,
): SignedInRequestFlow {
  const state = memoryStore<SignedInLanding>({ kind: "checking" })
  const dispatch = (event: SignedInLandingEvent) =>
    state.set(signedInLandingTransition(state.get(), event))
  const check = async (signal: AbortSignal) => {
    try {
      const [rollup, tuple, payeeProblem, saved] = await Promise.all([
        rollupAddress(),
        page.chain.oxideTuple.read(),
        standing ? standingProblem(resolveTagForCommit(page, packet.requesterTag)) : null,
        claims.get(packet.requestId),
      ])
      if (signal.aborted) return
      const found = standing
        ? payeeProblem
        : validateRequestPacket(
            packet,
            { rollupAddress: rollup, l2Token: tuple.l2Token, requireTokenAddress: false },
            page.now(),
          )
      if (found) return dispatch({ type: "problem", problem: found })
      const { navigate, link, fromPaid } = latest()
      if (saved && fromPaid) return navigate("/", { replace: true })
      const requesterPin = packet.requesterAddress ?? packet.requesterPin
      if (packet.amountAtomic > 0n)
        return navigate("/", {
          replace: true,
          state: {
            openLinkShare: {
              share: {
                id: packet.requestId,
                contactTag: packet.requesterTag,
                amountAtomic: packet.amountAtomic.toString(),
                tokenDecimals: packet.tokenDecimals ?? 6,
                ...(packet.note && { note: packet.note }),
              },
              link: { ...(requesterPin && { requesterPin }) },
              ...(saved && { claim: { method: saved.method, at: saved.at } }),
              ...(saved && packet.payDetails && { payDetails: packet.payDetails }),
            },
          },
        })
      navigate(`/contacts/${encodeURIComponent(packet.requesterTag)}/send`, {
        replace: true,
        state: {
          request: {
            id: packet.requestId,
            tag: packet.requesterTag,
            amount: requestAmountDisplay(packet),
            source: "link",
            requesterPin,
            note: packet.note,
            link,
            standing,
          },
        },
      })
    } catch (e) {
      console.error("Payment request failed to open", e)
      if (!signal.aborted) dispatch({ type: "failed" })
    }
  }
  return {
    state: state.readonly,
    start(signal) {
      void check(signal)
    },
  }
}

export interface AccountlessRequestDeps extends LandingDeps {
  page: LandingPage & { loaders: Pick<Partial<PageLoaders>, "accountlessRequest"> }
  publicClient: () => PublicClient
  resolveRequest: typeof resolveAccountlessRequest
  acceptedTokens?: () => Promise<readonly Address[]>
}

export interface RequestReports {
  paidAnotherWay(report: RequestReport, method: number): Promise<void>
}

export interface AccountlessLandingDeps extends AccountlessRequestDeps {
  page: AccountlessRequestDeps["page"] & Page
  reports?: RequestReports
  claims?: PaidClaims
}

export interface AccountlessRequestFlow {
  state: ReadonlyStore<AccountlessPanel>
  way: ReadonlyStore<RequestWay>
  start(signal: AbortSignal): void
  retry(): void
  payMethod(method: number): void
  back(): void
  sent(): void
  remind(): void
}

export async function resolvePanel({
  page,
  packet,
  standing,
  rollupAddress,
  publicClient,
  resolveRequest,
  acceptedTokens = async () => (await loadDepositTokens(page)).options.map((t) => t.address),
}: AccountlessRequestDeps): Promise<AccountlessPanel> {
  const stub = page.loaders.accountlessRequest
  if (stub) return { kind: "resolved", result: await stub(packet) }
  try {
    const client = publicClient()
    const tupleRead = page.chain.oxideTuple.read()
    const payee = standing ? resolveTagForCommit(page, packet.requesterTag) : undefined
    const resolve = () =>
      Promise.all([tupleRead, acceptedTokens()]).then(([tuple, accepted]) =>
        resolveRequest(packet, {
          tuple,
          publicClient: client,
          resolveRequester: payee ? () => payee : (tag) => resolveTagForCommit(page, tag),
          chainId: page.config.l1ChainId,
          acceptedTokens: accepted,
        }),
      )
    const early = standing ? resolve() : undefined
    if (early) void bestEffort("unknown", early)
    const [rollup, tuple, payeeProblem] = await Promise.all([
      rollupAddress(),
      tupleRead,
      payee ? standingProblem(payee) : null,
    ])
    const problem = standing
      ? payeeProblem
      : validateRequestPacket(
          packet,
          { rollupAddress: rollup, l2Token: tuple.l2Token, requireTokenAddress: true },
          page.now(),
        )
    if (problem) return { kind: "problem", problem }
    return { kind: "resolved", result: await (early ?? resolve()) }
  } catch (e) {
    const code = e instanceof WalletError ? e.code : undefined
    if (code === "request.decimalsMismatch") return { kind: "problem", problem: "wrongToken" }
    if (code === "contact.notUpgraded") return { kind: "problem", problem: "notUpgraded" }
    if (e instanceof WalletError && code === "contact.requestMismatch") {
      const reason = e.data?.reason as RequesterMismatch
      return { kind: "problem", problem: MISMATCH_PROBLEM[reason] }
    }
    if (e instanceof WalletError && FINAL_CODES.has(e.code)) return { kind: "error", final: e }
    console.error("Payment address failed to prepare", e)
    return { kind: "error" }
  }
}

export function openAccountlessRequestFlow(deps: AccountlessLandingDeps): AccountlessRequestFlow {
  const { page, packet } = deps
  const reports: RequestReports = deps.reports ?? {
    paidAnotherWay: (report, method) => reportPaidAnotherWay(page, report, method),
  }
  const claims = deps.claims ?? page.paidClaims
  const state = memoryStore<AccountlessPanel>({ kind: "loading" })
  const dispatch = (event: AccountlessPanelEvent) =>
    state.set(accountlessPanelTransition(state.get(), event))
  const way = memoryStore<RequestWay>({ step: "ways" })
  const dispatchWay = (event: RequestWayEvent) => way.set(requestWayTransition(way.get(), event))
  let attempt: Promise<AccountlessPanel> | undefined
  let shown: AbortSignal | undefined
  const claim = async (method: number): Promise<Claim> => {
    const { requestId, requesterTag, networkId } = packet
    const network = networkId || (await deps.rollupAddress())
    await reports.paidAnotherWay({ requestId, requesterTag, networkId: network }, method)
    const at = page.now()
    await bestEffort("unknown", claims.save({ requestId, method, at }))
    return { method, at }
  }
  const restore = async (signal: AbortSignal) => {
    const saved = await claims.get(packet.requestId)
    if (saved && !signal.aborted)
      dispatchWay({ type: "claimed", claim: { method: saved.method, at: saved.at } })
  }
  const follow = () => {
    const resolving = (attempt ??= resolvePanel(deps))
    const signal = shown
    dispatch({ type: "resolving" })
    void resolving.then((panel) => {
      if (signal?.aborted || resolving !== attempt) return
      dispatch({ type: "settled", panel })
    })
  }
  return {
    state: state.readonly,
    way: way.readonly,
    start(signal) {
      shown = signal
      follow()
      void bestEffort("unknown", restore(signal))
    },
    retry() {
      attempt = undefined
      follow()
    },
    payMethod: (method) => dispatchWay({ type: "method", method }),
    back: () => dispatchWay({ type: "back" }),
    sent() {
      const now = way.get()
      if (now.step !== "method" || now.report.kind === "sending") return
      const signal = shown
      dispatchWay({ type: "reporting" })
      void claim(now.method).then(
        (said) => !signal?.aborted && dispatchWay({ type: "reported", claim: said }),
        (error: unknown) => !signal?.aborted && dispatchWay({ type: "reportFailed", error }),
      )
    },
    remind() {
      const now = way.get()
      if (now.step !== "sent" || now.remind?.kind === "sending") return
      const signal = shown
      dispatchWay({ type: "reminding" })
      void claim(now.claim.method).then(
        (said) => !signal?.aborted && dispatchWay({ type: "reminded", claim: said }),
        (error: unknown) => !signal?.aborted && dispatchWay({ type: "remindFailed", error }),
      )
    },
  }
}

export function requestPaidTitle(packet: RequestInlinePacket): string {
  const { tag, decimals, amountAtomic = 0n } = requestAsk(packet)
  return fmt(copy.youPaidTag, { tag, amount: payAmount(decimals, amountAtomic) })
}
