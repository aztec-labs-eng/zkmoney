// The paylink the app opened last, as the claim sheet reads it, and its claim (docs/mobile/README.md,
// "Claiming a paylink"). The fragment stays in here: the view carries only what the reads found.
import {
  WALLET_TOKEN_SYMBOL,
  tokenDecimalsForNetwork,
  type Network,
} from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  derived,
  memoryStore,
  TxInFlightError,
  type ArrivalGrid,
  type ChainTime,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import {
  decodeLinkFragment,
  encodePaylinkInline,
  LINK_CLASS_REFUSAL,
  LinkKind,
  resolveShortPaylink,
} from "@obsidion/sdk"
import {
  CLAIM_IO,
  openClaimFlow,
  type ClaimFlowSession,
  type ClaimInputs,
  type ClaimState,
} from "@obsidion/wallet-features/flows/paylink/claimFlow"
import {
  readBefore,
  seededLink,
  watchLink,
} from "@obsidion/wallet-features/flows/paylink/linkStatus"
import type { SponsoredPaylinkDeps } from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import { openShortLinkFlow } from "@obsidion/wallet-features/flows/shortLinkFlow"
import { selectClaimOffer } from "@obsidion/wallet-features/paylink/claimOffer"
import { secondsToOpeningBlock } from "@obsidion/wallet-features/paylink/claimWindow"
import type { PaymentLink } from "@obsidion/wallet-features/paylink/types"
import { parseUnits } from "viem"
import type { EngineFailure, LinkClaim, LinkClaimRun, Sent } from "../protocol"
import type { HeldLink } from "./links"
import type { MobilePage } from "./session"

/** What a claim reads of the signed-in account. */
export interface ClaimAccount {
  /** The account's Session, which the shared claim flow runs in. */
  session: ClaimFlowSession
  /** What the claim pays through: the Session, on the account's rollup. */
  deps: SponsoredPaylinkDeps
}

export interface LinkClaimDeps {
  /** The paylink the app opened last. */
  shown: ReadonlyStore<HeldLink | undefined>
  /** The booted wallet's page, whose wallet reads a link before any sign-in. */
  page: ReadonlyStore<MobilePage | undefined>
  account: ReadonlyStore<ClaimAccount | undefined>
  now: () => number
  /** A claim's failure, as the app hears it. */
  failed(e: unknown): EngineFailure
}

export interface LinkClaims {
  /** The `linkClaim` Store. */
  view: ReadonlyStore<LinkClaim | undefined>
  /** What a claim of the shown link moves, for its payment's run: the amount and who sent it. */
  about(): { amount: string; tag?: string }
  /** Claims the shown paylink `id` to the signed-in account. Resolves once it is in a block. */
  claim(id: string): Promise<Sent>
  /** Reads the shown paylink `id` again in the account's Session, once the reads missed its note. */
  readAgain(id: string): void
  close(): void
}

/**
 * What the reads of the shown link found, before the chain's time places it: the claim flow's state
 * once an account is signed in, and the page's own reads before.
 */
export interface LinkRead
  extends Pick<ClaimState, "link" | "seedOnly" | "readSettled" | "noteMissed"> {
  held: HeldLink
  refused?: LinkClaim["refused"]
  claim?: LinkClaimRun
}

/** The chain's time, and when the phone heard it. */
export interface HeardTime extends ChainTime {
  at: number
}

const toSecond = (ms: number) => Math.round(ms / 1000) * 1000

/**
 * When the block that opens the window `wait` seconds past `time` lands, by the phone's clock. On
 * the slot grid it is the same moment whenever the phone heard `time`; off it, the wait counts from
 * then.
 */
function openingBlockAt(time: HeardTime, wait: number, grid: ArrivalGrid | undefined) {
  if (!grid) return toSecond(time.at + wait * 1000)
  const now = Math.floor(time.at / 1000)
  const slots = { genesis: grid.l1GenesisTime, slotDuration: grid.slotDuration }
  return (now + secondsToOpeningBlock(time.seconds + wait, now, slots, time.lead ?? 0)) * 1000
}

/**
 * The claim sheet's view of `read`, placed by the chain's time and the rollup's slot `grid`. What
 * it offers is wallet-features' `selectClaimOffer`, the web's claim sheet's rules.
 */
export function linkClaimView(
  read: LinkRead,
  time: HeardTime | undefined,
  grid: ArrivalGrid | undefined,
  network: Network | undefined,
  signedIn: boolean,
): LinkClaim {
  const offer = selectClaimOffer({
    state: read,
    chainNow: time?.seconds,
    // The view takes none of the offer's claim fields: the page claims only on a tap, and its own
    // claim run says what the claim does.
    claims: { running: new Set(), declined: new Set(), reasons: new Map() },
    fragment: read.held.fragment,
    refused: false,
  })
  const { link, offeredWait: wait } = offer
  const decimals = network === undefined ? undefined : tokenDecimalsForNetwork(network)
  const until = link?.claimableUntil
  return {
    id: read.held.id,
    ...(read.refused && { refused: read.refused }),
    // A short link has no link to show until its lookup answers.
    reading: !read.refused && (offer.loading || (!link && !read.readSettled)),
    ...(offer.offerRetry && { noteMissed: true as const }),
    ...(link?.amount !== undefined &&
      decimals !== undefined && {
        amount: {
          atomic: parseUnits(link.amount, decimals).toString(),
          symbol: WALLET_TOKEN_SYMBOL,
          decimals,
        },
      }),
    ...(link?.senderTag && { senderTag: link.senderTag }),
    ...(link?.memo && { memo: link.memo }),
    status: link?.status ?? "unclaimed",
    ...(wait === 0 && { open: true as const }),
    ...(time && wait != null && wait > 0 && { opensAt: openingBlockAt(time, wait, grid) }),
    ...(time && until != null && { closesAt: toSecond(time.at + (until - time.seconds) * 1000) }),
    signedIn,
    ...(read.claim && { claim: read.claim }),
  }
}

/** The words of a short link's lookup that ends it: a link the wallet's classes refuse. */
const refusal = (e: unknown) =>
  e instanceof Error && e.message === LINK_CLASS_REFUSAL ? e.message : undefined

/** The full fragment a short link stands for, once its create landed; undefined once refused. */
function lookUp(page: MobilePage, seed: Uint8Array, signal: AbortSignal) {
  return new Promise<string | undefined>((resolve) => {
    const flow = openShortLinkFlow(
      {
        page,
        seed,
        find: async (linkSeed, s) => {
          const wallet = await page.wallet.ready(s)
          const contractService = await page.contractService.ready(s)
          const params = await resolveShortPaylink({ node: wallet.node, contractService }, linkSeed)
          return params && encodePaylinkInline(params)
        },
        refusal,
      },
      () => ({ open: resolve }),
    )
    const stop = flow.refused.subscribe(() => resolve(undefined))
    signal.addEventListener("abort", () => {
      stop()
      resolve(undefined)
    })
    flow.start(signal)
  })
}

/**
 * Reads the paylink the app opened last: on the page's own wallet while nobody is signed in, and
 * through wallet-features' claim flow in the account's Session once one is, which also claims it.
 * A sign-in reads the link again in the Session.
 */
export function openLinkClaims(deps: LinkClaimDeps): LinkClaims {
  const read = memoryStore<LinkRead | undefined>(undefined)
  const chain = memoryStore<HeardTime | undefined>(undefined)
  const grid = memoryStore<ArrivalGrid | undefined>(undefined)
  const view = derived(
    [read, chain, grid, deps.page, deps.account],
    (r, time, slots, page, account) =>
      r && linkClaimView(r, time, slots, page?.config.network, !!account),
  )
  /** The claim flow of the shown link, while an account is signed in. */
  let flow: ReturnType<typeof openClaimFlow> | undefined
  /** The claim the flow started last, which the action waits on. */
  let started: Promise<string> | undefined
  let reading: { id: string; page?: MobilePage; account?: ClaimAccount } | undefined
  let stop = () => {}

  const update = (id: string, patch: Partial<LinkRead>) => {
    const r = read.get()
    if (r?.held.id === id) read.set({ ...r, ...patch })
  }

  const readLink = async (
    held: HeldLink,
    page: MobilePage,
    account: ClaimAccount | undefined,
    signal: AbortSignal,
  ) => {
    const set = (patch: Partial<LinkRead>) => signal.aborted || update(held.id, patch)
    let fragment: string | undefined = held.fragment
    const short = decodeLinkFragment(fragment)
    if (short) {
      fragment =
        short.kind === LinkKind.Paylink ? await lookUp(page, short.seed, signal) : undefined
      if (signal.aborted) return
      if (!fragment) return set({ refused: "unreadable", readSettled: true })
    }
    let link: PaymentLink
    try {
      link = seededLink(page, fragment)
    } catch (e) {
      const emailLocked = e instanceof WalletError && e.code === "paylink.emailUnsupported"
      const refused = emailLocked ? "emailLocked" : "unreadable"
      return set({ refused, readSettled: true })
    }
    set({ link, seedOnly: readBefore(page, fragment) })
    const hear = () => {
      const time = page.chainClock.get()
      if (time) chain.set({ ...time, at: deps.now() })
    }
    const place = () => {
      const s = page.slotGrid.get()
      if (s.status === "ready") grid.set(s.value)
    }
    signal.addEventListener("abort", page.chainClock.subscribe(hear))
    signal.addEventListener("abort", page.slotGrid.subscribe(place))
    hear()
    place()
    if (!account) {
      signal.addEventListener(
        "abort",
        watchLink(
          { linkStatus: page.linkStatus, page },
          fragment,
          (fresh) => set({ link: fresh, seedOnly: false }),
          (e) => page.platform.errors.report(e, "paylink:status"),
          (noteRead) => set({ readSettled: true, noteMissed: !noteRead }),
        ),
      )
      return
    }
    const inputs: ClaimInputs = {
      // The sheet shows the link whatever its claim's state: no other screen carries a claim.
      requested: true,
      onDone: () => {},
      claimDeps: account.deps,
      chainNow: undefined,
      detecting: false,
      funding: null,
    }
    const claiming = openClaimFlow(account.session, fragment, () => inputs, {
      ...CLAIM_IO,
      claim: (...args) => (started = CLAIM_IO.claim(...args)),
    })
    const follow = () => {
      const { link, seedOnly, readSettled, noteMissed } = claiming.state.get()
      set({ link, seedOnly, readSettled, noteMissed })
    }
    signal.addEventListener("abort", claiming.state.subscribe(follow))
    signal.addEventListener(
      "abort",
      chain.subscribe(() => (inputs.chainNow = chain.get()?.seconds)),
    )
    flow = claiming
    claiming.start(signal)
    follow()
  }

  /** Reads the shown link again when it, the page or the account changes. */
  const restart = () => {
    const held = deps.shown.get()
    const page = deps.page.get()
    const account = deps.account.get()
    if (
      reading?.id === held?.id &&
      reading?.page === page &&
      reading?.account === account &&
      !!reading === !!held
    )
      return
    stop()
    flow = undefined
    reading = held && { id: held.id, ...(page && { page }), ...(account && { account }) }
    if (!held) {
      read.set(undefined)
      return
    }
    const claim = read.get()?.held.id === held.id ? read.get()?.claim : undefined
    read.set({
      held,
      link: null,
      seedOnly: false,
      readSettled: false,
      noteMissed: false,
      ...(claim && { claim }),
    })
    if (!page) return
    const controller = new AbortController()
    stop = () => controller.abort()
    void readLink(held, page, account, controller.signal).catch((e: unknown) => {
      if (controller.signal.aborted) return
      page.platform.errors.report(e, "paylink:status")
      update(held.id, { readSettled: true })
    })
  }
  const stops = [deps.shown, deps.page, deps.account].map((store) => store.subscribe(restart))
  restart()

  return {
    view,
    about() {
      const link = read.get()?.link
      return { amount: link?.amount ?? "", ...(link?.senderTag && { tag: link.senderTag }) }
    },
    async claim(id) {
      const held = read.get()?.held
      if (held?.id !== id)
        throw new WalletError("invariant", "the page shows no paylink by that id")
      if (!flow) throw new WalletError("invariant", "no account is signed in to claim to")
      started = undefined
      const claiming = flow.claim(false, Promise.resolve()) ? started : undefined
      if (!claiming) throw new WalletError("invariant", "the paylink can't be claimed now")
      update(id, { claim: { state: "running" } })
      try {
        const txHash = await claiming
        update(id, { claim: { state: "claimed", txHash } })
        return { txHash }
      } catch (e) {
        // The node may hold the claim, so the chain decides, and its Operation says how it ends.
        update(id, {
          claim:
            e instanceof TxInFlightError
              ? { state: "sent" }
              : { state: "failed", failure: deps.failed(e) },
        })
        throw e
      }
    },
    readAgain(id) {
      if (read.get()?.held.id !== id)
        throw new WalletError("invariant", "the page shows no paylink by that id")
      if (!flow) throw new WalletError("invariant", "the page runs no claim flow of the paylink")
      flow.retryRead()
    },
    close() {
      stop()
      for (const off of stops) off()
    },
  }
}
