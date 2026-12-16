/**
 * The request landing's flows. A signed-in payer's checks the link, then hands it to the contact
 * send screen. An accountless payer's resolves the payee's address, token and amount for the two
 * ways to pay. What only the web builds reaches them as deps: the rollup the tab verified, and the
 * L1 client over the web's transport.
 */
import type { Address, PublicClient } from "viem"
import { bestEffort, WalletError, type ErrorCode } from "@obsidion/core/errors"
import {
  decodeRequestInline,
  loadDepositTokens,
  memoryStore,
  normalizeTag,
  type DepositTokenFacts,
  type FoundPayDetails,
  type PayMethod,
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
import { linkPayMethods, payAmount, requestAsk } from "./payMethods"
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

/** The registry's identity refusals: final, so the payer gets no retry. */
const FINAL_CODES: ReadonlySet<ErrorCode> = new Set(["contact.unregistered"])

/** What a landing reads of the page. */
export type LandingPage = DepositTokenFacts & {
  chain: Pick<PageChainCore, "resolveTag" | "oxideTuple">
  now: () => number
}

interface LandingDeps {
  page: LandingPage
  packet: RequestInlinePacket
  /** The packet was built here for a bare `/pay/<tag>`, so only its payee can be wrong. */
  standing: boolean
  /** The rollup the tab verified before the app mounted. */
  rollupAddress: () => Promise<string>
}

/** 31 random bytes: a valid field, so it can ride in the transfer's request reference. */
function standingRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(31))
  return `0x00${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`
}

/**
 * The request a landing opens on: the link's fragment, or for a bare `/pay/<tag>` any amount to the
 * tag on this wallet's network. Null for a link nothing can be paid to.
 */
export function landingPacket(
  fragment: string,
  pathTag: string | undefined,
): RequestInlinePacket | null {
  // The link is untrusted input and its tag derives the payee's deposit address, which a
  // different case resolves differently. Fold it once here so every consumer agrees; a tag
  // that does not survive the fold is a link nothing can be paid to.
  const payee = pathTag === undefined ? undefined : normalizeTag(pathTag)
  if (payee === null) return null
  if (!fragment) {
    if (!payee) return null
    return { requestId: standingRequestId(), requesterTag: payee, amountAtomic: 0n, networkId: "" }
  }
  try {
    const decoded = decodeRequestInline(fragment)
    const requesterTag = normalizeTag(decoded.requesterTag)
    // A pay page names one payee; a fragment for another is not its request.
    if (requesterTag === null || (payee && payee !== requesterTag)) return null
    return { ...decoded, requesterTag }
  } catch {
    return null
  }
}

/** A standing packet is built here, so only its payee can be wrong. */
async function standingProblem(payee: Promise<RegistryTagResolution>): Promise<PayProblem | null> {
  const { status } = await payee
  if (status === "staleRollup") return "notUpgraded"
  return status === "resolved" ? null : "unknownPayee"
}

/**
 * The query a link's paid page signs in or signs up through, so the landing knows the payer just
 * said they paid and opens Home bare.
 */
export const FROM_PAID = "paid"

/** `path` and `hash` with the paid page's query, for a sign-in or signup from that page. */
export const fromPaidPath = (pathname: string, hash: string): string =>
  `${pathname}?${FROM_PAID}${hash}`

/** Whether the landing's query says the payer came from its paid page. */
export const cameFromPaid = (search: string): boolean => new URLSearchParams(search).has(FROM_PAID)

/** The request the contact send screen opens on, in its router state. */
export interface LinkRequest {
  id: string
  tag: string
  /** Whole tokens as the link shows it; "" for any amount. */
  amount: string
  source: "link"
  requesterPin?: string
  note?: string
  link: string
  standing: boolean
}

/**
 * Where a signed-in payer's landing hands a link: a set amount to its pay sheet over Home, as a
 * split's link does; any amount to the send screen, which asks for it.
 */
export type SignedInHandOff = LinkPayRoute | { request: LinkRequest }

/**
 * A set amount's pay sheet over Home, in the router state a split's link opens its share with. A
 * payment this device said it made another way opens the sheet on its paid page.
 */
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
    way?: PayMethod
  }
}

export interface SignedInRequestInputs {
  /** No `state`: Home with nothing over it. */
  navigate: (to: string, options: { replace: true; state?: SignedInHandOff }) => void
  /** The landing's path and fragment, which the send screen links back to. */
  link: string
  /** The payer signed in from the link's paid page, so the payment they said they made is done. */
  fromPaid: boolean
}

export interface SignedInRequestFlow {
  state: ReadonlyStore<SignedInLanding>
  start(signal: AbortSignal): void
}

/**
 * A signed-in payer's landing: check the link, then hand it to its pay sheet or the send screen. A
 * payment this device already said it made another way is never asked for again: the pay sheet
 * opens on its paid page, and right after signing in from the link's paid page, Home opens bare.
 */
export function openSignedInRequestFlow(
  {
    page,
    packet,
    standing,
    rollupAddress,
    claims,
    payDetailsOf,
  }: LandingDeps & {
    claims: Pick<PaidClaims, "get">
    /** The requester's pay-details record by its seed, which names the way a claim says. */
    payDetailsOf: (seed: string) => { read(): Promise<FoundPayDetails | null> }
  },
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
      const ref = packet.payDetails
      const way =
        saved && ref
          ? linkPayMethods(ref, await bestEffort("unknown", payDetailsOf(ref.seed).read())).find(
              (m) => m.id === saved.method,
            )
          : undefined
      if (signal.aborted) return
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
              ...(way && { way }),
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
  /** The L1 client the resolve reads over. */
  publicClient: () => PublicClient
  resolveRequest: typeof resolveAccountlessRequest
  /** Every token a SIPA of the table accepts: the page's deposit tokens unless a test replaces it. */
  acceptedTokens?: () => Promise<readonly Address[]>
}

/** What a payer tells the requester; a test or a demo replaces the messaging client's. */
export interface RequestReports {
  paidAnotherWay(report: RequestReport, method: number): Promise<void>
}

export interface AccountlessLandingDeps extends AccountlessRequestDeps {
  page: AccountlessRequestDeps["page"] & Page
  reports?: RequestReports
  /** What this device told requesters it paid: the page's unless a test replaces it. */
  claims?: PaidClaims
}

export interface AccountlessRequestFlow {
  state: ReadonlyStore<AccountlessPanel>
  /** The requester's own way the payer opened, and what they told the requester of it. */
  way: ReadonlyStore<RequestWay>
  start(signal: AbortSignal): void
  /** Resolves again: Try again, or a fee that changed under the pay sheet. */
  retry(): void
  /** Opens the requester's way `method`. */
  payMethod(method: number): void
  /** Back from the way on screen to the ways. */
  back(): void
  /** The payer paid by the way on screen: the requester hears so, and confirms it. */
  sent(): void
  /** Says again that the payer paid, for a requester who may not have heard. */
  remind(): void
}

/** The packet's payee, token and amount, or why the payer can't pay it. */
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
    // A standing packet's one check is its payee, which the resolve pins too, so both start at
    // once. A link's checks come first: an expired link must not reach the CCIP resolver.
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
    // Registry identity failures are final and worded for the payer; anything else retries and
    // stays in the console.
    if (e instanceof WalletError && FINAL_CODES.has(e.code)) return { kind: "error", final: e }
    console.error("Payment address failed to prepare", e)
    return { kind: "error" }
  }
}

/**
 * An accountless payer's landing. Each attempt resolves once: a replayed start shares the
 * attempt's resolve, and only the latest attempt's answer reaches the panel. A payer who paid by one
 * of the requester's own ways says so, and the requester confirms it. The claim stays on this device,
 * so the link opens on it again, and Remind says it again.
 */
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
  /** Tells the requester the payer paid by `method`, and keeps the claim on this device. */
  const claim = async (method: number): Promise<Claim> => {
    const { requestId, requesterTag, networkId } = packet
    // A Receive code names no network: it is the payer page's own, the rollup the tab verified.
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

/** The paid page's line: who the payer paid, and how much. */
export function requestPaidTitle(packet: RequestInlinePacket): string {
  const { tag, decimals, amountAtomic = 0n } = requestAsk(packet)
  return fmt(copy.youPaidTag, { tag, amount: payAmount(decimals, amountAtomic) })
}
