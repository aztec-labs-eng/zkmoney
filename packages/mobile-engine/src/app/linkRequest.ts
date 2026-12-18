// The request link the app opened last, as the request sheet reads it (internal-docs/mobile/README.md,
// "Paying a request link"). The page runs the web's checks of it, wallet-features' request landing
// flow, and the app pays a request that passes them with `send`.
import { WalletError } from "@obsidion/core/errors"
import {
  derived,
  memoryStore,
  normalizeTag,
  requestAmountBucket,
  within,
  type ReadonlyStore,
  type RequestInlinePacket,
} from "@obsidion/front-core/headless"
import { decodeLinkFragment, LinkKind } from "@obsidion/sdk"
import { fireRequestOpened } from "@obsidion/wallet-features/flows/requestOpened"
import {
  landingPacket,
  openSignedInRequestFlow,
} from "@obsidion/wallet-features/flows/requests/requestLandingFlow"
import type { SignedInLanding } from "@obsidion/wallet-features/flows/requests/requestLandingTransition"
import { requestAmountDisplay } from "@obsidion/wallet-features/flows/requests/requestLink"
import { resolveShortRequest } from "@obsidion/wallet-features/flows/requests/shortRequest"
import { shortRequestUrl } from "@obsidion/wallet-features/flows/shortLinks"
import type { LinkRequest, RequestProblem } from "../protocol"
import { lookUpShortLink, type HeldLink } from "./links"
import type { MobilePage } from "./session"

/** How long a short link's lookup runs before the sheet offers Try again. */
export const SHORT_LINK_MS = 60_000

/** A request link the page holds. */
export type HeldRequest = Extract<HeldLink, { kind: "request" }>

/** The booted wallet's page, and the rollup its boot checks settled on. */
export interface RequestPage {
  page: MobilePage
  rollupAddress: string
}

export interface LinkRequestDeps {
  /** The request link the app opened last. */
  shown: ReadonlyStore<HeldRequest | undefined>
  /** The booted wallet: its page reads and checks the link before any sign-in. */
  booted: ReadonlyStore<RequestPage | undefined>
  /** The signed-in account, which pays the request unless it is its own. */
  account: ReadonlyStore<{ tag?: string } | undefined>
}

export interface LinkRequests {
  /** The `linkRequest` Store. */
  view: ReadonlyStore<LinkRequest | undefined>
  /** Checks the shown request link `id` again, once its checks failed. */
  readAgain(id: string): void
  close(): void
}

/** What the page found of the shown request link, before who is signed in places it. */
export interface RequestRead {
  held: HeldRequest
  /** The request the link carries, once read: a short link's once its lookup found it. */
  packet?: RequestInlinePacket
  /** The link to share, as the page read it: a short link stays short. */
  link?: string
  refused?: "unreadable"
  /** Where the landing flow's checks stand, until they pass. */
  landing?: SignedInLanding
  /** The checks passed: what the send that pays the request takes. */
  pay?: NonNullable<LinkRequest["pay"]>
}

/** The request asks for the account's own @tag. */
const ownRequest = (packet: RequestInlinePacket, account: { tag?: string } | undefined) =>
  !!account?.tag && normalizeTag(account.tag) === packet.requesterTag

/** The request sheet's view of `read`, for the account signed in, if any. */
export function linkRequestView(
  read: RequestRead,
  account: { tag?: string } | undefined,
): LinkRequest {
  const { held, packet, link, refused, landing, pay } = read
  const amount = packet && requestAmountDisplay(packet)
  const own = !!packet && !!link && ownRequest(packet, account)
  return {
    id: held.id,
    ...(refused && { refused }),
    reading: !refused && !pay && landing?.kind !== "problem" && landing?.kind !== "failed",
    ...(packet && { tag: packet.requesterTag }),
    ...(amount && { amount }),
    ...(packet?.note && { note: packet.note }),
    // `openSignedInRequestFlow` checks a link's packet alone, with `validateRequestPacket`.
    ...(landing?.kind === "problem" && { problem: landing.problem as RequestProblem }),
    ...(landing?.kind === "failed" && { failed: true as const }),
    ...(pay && { pay }),
    ...(own && link && { own: { link } }),
    signedIn: !!account,
  }
}

/**
 * Reads the request link the app opened last, on the page's own wallet: a short link's lookup, then
 * wallet-features' `openSignedInRequestFlow`, which checks the request as the web's pay page does
 * before it hands the request to the send screen. Its checks read no account, so the page runs them
 * whether or not one is signed in. A sign-in runs them again, as the web's pay page does when Log in
 * brings the person back to it, since the request may have expired meanwhile.
 */
export function openLinkRequests(deps: LinkRequestDeps): LinkRequests {
  const read = memoryStore<RequestRead | undefined>(undefined)
  const view = derived([read, deps.account], (r, account) => r && linkRequestView(r, account))
  let reading: { id: string; booted?: RequestPage } | undefined
  let stop = () => {}

  const update = (id: string, patch: Partial<RequestRead>) => {
    const r = read.get()
    if (r?.held.id === id) read.set({ ...r, ...patch })
  }

  const readLink = async (
    held: HeldRequest,
    { page, rollupAddress }: RequestPage,
    signal: AbortSignal,
  ) => {
    const set = (patch: Partial<RequestRead>) => signal.aborted || update(held.id, patch)
    let fragment: string | undefined = held.fragment
    const short = decodeLinkFragment(fragment)
    if (short) {
      if (short.kind !== LinkKind.Request) return set({ refused: "unreadable" })
      const lookup = new AbortController()
      signal.addEventListener("abort", () => lookup.abort())
      const found = await within(
        lookUpShortLink(
          page,
          short.seed,
          { wallet: page.wallet, contractService: page.contractService },
          (seed, _signal, { wallet, contractService }) =>
            resolveShortRequest(wallet.node, contractService, seed),
          lookup.signal,
        ),
        "a short request link's lookup",
        { ms: SHORT_LINK_MS },
      ).catch((e: unknown) => {
        lookup.abort()
        if (e instanceof WalletError && e.code === "timeout") return null
        throw e
      })
      if (signal.aborted) return
      // A link whose publish never landed, or a node the phone can't reach: Try again looks again.
      if (found === null) return set({ landing: { kind: "failed" } })
      if (!found) return set({ refused: "unreadable" })
      fragment = found
    }
    const packet = landingPacket(fragment, held.tag)
    // The web asks for whole cents. Only a hand-built link asks for less, which the sheet can't show.
    const cent = 10n ** BigInt(Math.max((packet?.tokenDecimals ?? 6) - 2, 0))
    if (!packet || packet.amountAtomic % cent !== 0n) return set({ refused: "unreadable" })
    const { links } = page.platform
    const { network } = page.config
    set({
      packet,
      link: short
        ? shortRequestUrl(links, short.seed, network)
        : `${links.requestOrigin(network)}/request#${held.fragment}`,
    })
    const opened = () =>
      fireRequestOpened(
        page.platform.telemetry,
        "link",
        packet.requestId,
        requestAmountBucket(packet.amountAtomic, packet.tokenDecimals ?? 6),
        { tag: packet.requesterTag },
      )
    // A visitor's open counts once the page reads the request, as the web's pay page counts it.
    if (!deps.account.get()) opened()
    const flow = openSignedInRequestFlow(
      // A request link always carries its request: a bare `/pay/<tag>` opens Send instead.
      {
        page,
        packet,
        standing: false,
        rollupAddress: async () => rollupAddress,
        claims: page.paidClaims,
      },
      () => ({
        // The web's send screen links back to its pay page, which the app has none of.
        link: "",
        // The app has no paid page to sign in from, so a hand-off always carries its request.
        fromPaid: false,
        navigate: (_to, { state }) => {
          if (signal.aborted || !state) return
          // A set amount hands off as a split's share does, and any amount as the send screen's.
          const { id, requesterPin } =
            "request" in state
              ? state.request
              : { id: state.openLinkShare.share.id, ...state.openLinkShare.link }
          set({ pay: { requestId: id, ...(requesterPin && { requesterPin }) } })
          // An account's open counts where the web's send screen counts it: once the checks pass.
          const account = deps.account.get()
          if (account && !ownRequest(packet, account)) opened()
        },
      }),
    )
    const follow = () => set({ landing: flow.state.get() })
    signal.addEventListener("abort", flow.state.subscribe(follow))
    follow()
    flow.start(signal)
  }

  /** Reads the shown link again when it or the page changes, or when the app asks. */
  const restart = (again = false) => {
    const held = deps.shown.get()
    const booted = deps.booted.get()
    if (!again && reading?.id === held?.id && reading?.booted === booted && !!reading === !!held)
      return
    stop()
    reading = held && { id: held.id, ...(booted && { booted }) }
    if (!held) {
      read.set(undefined)
      return
    }
    const r = read.get()
    // A link checked again keeps what it read, so the sheet keeps the amount while the checks run.
    read.set(
      again && r?.held.id === held.id && r.packet
        ? { held, packet: r.packet, ...(r.link && { link: r.link }) }
        : { held },
    )
    if (!booted) return
    const controller = new AbortController()
    stop = () => controller.abort()
    void readLink(held, booted, controller.signal).catch((e: unknown) => {
      if (controller.signal.aborted) return
      booted.page.platform.errors.report(e, "request:landing")
      update(held.id, { landing: { kind: "failed" } })
    })
  }
  let signedIn = !!deps.account.get()
  const stops = [
    ...[deps.shown, deps.booted].map((store) => store.subscribe(() => restart())),
    deps.account.subscribe(() => {
      const was = signedIn
      signedIn = !!deps.account.get()
      if (signedIn && !was && reading?.booted) restart(true)
    }),
  ]
  restart()

  return {
    view,
    readAgain(id) {
      const r = read.get()
      if (r?.held.id !== id)
        throw new WalletError("invariant", "the page shows no request link by that id")
      restart(true)
    },
    close() {
      stop()
      for (const off of stops) off()
    },
  }
}
