import type { Pace } from "@obsidion/core/cadence"
import type { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  batch,
  classifyInput,
  derived,
  latestChainSeconds,
  liveStore,
  memoryStore,
  paylinkView,
  resolveTagViaRegistry,
  shortLinkLookup,
  viewLink,
  type LinkPageFacts,
  type LinkReadKey,
  type PaylinkView,
  type QueryEntry,
  type QueryFactory,
  type QueryState,
  type ReadonlyStore,
  type RegistryTagResolutionOpts,
} from "@obsidion/front-core"
import {
  decodeLinkFragment,
  encodePaylinkInline,
  LINK_CLASS_REFUSAL,
  resolveShortPaylink,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { EngineLinkClaim, EngineLinkStatus, EngineLinkView } from "../protocol"

/** The pages a paylink opens on: the wallet host's, the apex's short one, and paylink-web's legacy one. */
const PAYLINK_PAGES = ["/link", "/p", "/claim"]
/** The registrable domain the wallet's link parsers anchor on. */
const ZK_MONEY = /^(?:[a-z0-9-]+\.)*zk\.money$/

/** What the page reads a paylink with, over its booted wallet and before any account signs in. */
export interface LinkReader {
  /** The view of a full link, read from chain. */
  view(fragment: string): QueryEntry<PaylinkView>
  /**
   * A short link's full fragment, undefined until the transaction that announced it lands. Throws
   * the sdk's refusal for a link made with another version.
   */
  resolveShort(seed: Uint8Array): Promise<string | undefined>
}

/**
 * Reads paylinks on `wallet`. Each link's last read stays in memory: nothing about a link goes to
 * disk. The app neither makes nor claims a link locked to an email, so it refuses one.
 */
export function openLinkReader(deps: {
  wallet: ObsidionWallet
  network: Network
  l1ChainId: number
  /** The rollup the config profile pins: a link made on another rollup of the chain is retired. */
  profileRollupVersion: string
  /** Where the name registry checks the creator's tag: a fresh manifest's, with no account. */
  registry: RegistryTagResolutionOpts
  query: QueryFactory
}): LinkReader {
  const { wallet, registry } = deps
  const { contractService } = wallet
  const resolveTag = (tag: string) => resolveTagViaRegistry(tag, registry)
  const facts: LinkPageFacts = {
    network: deps.network,
    l1ChainId: deps.l1ChainId,
    profileRollupVersion: deps.profileRollupVersion,
    emailLockedLinks: false,
  }
  const reads = new Map<LinkReadKey, string>()
  return {
    view: paylinkView(deps.query, {
      facts,
      stash: {
        get: (key) => reads.get(key) ?? null,
        set: (key, value) => void reads.set(key, value),
        remove: (key) => void reads.delete(key),
      },
      view: (fragment) => viewLink({ wallet, contractService, facts, resolveTag }, fragment),
      chainSeconds: () => latestChainSeconds(wallet.node),
    }),
    async resolveShort(seed) {
      const params = await resolveShortPaylink({ node: wallet.node, contractService }, seed)
      return params && encodePaylinkInline(params)
    },
  }
}

/** What a URL opens: a paylink's full fragment, a short link's seed, or a status at once. */
type LinkTarget =
  | { fragment: string }
  | { seed: Uint8Array }
  | { status: Extract<EngineLinkStatus, "malformed" | "refused"> }

/**
 * What a URL opens, by front-core's rule for pasted, scanned and tapped text. Only an https link on
 * zk.money opens anything. A paylink's page whose fragment reads as no paylink is malformed, and
 * any other link is refused. It never throws, so no failure carries the URL out of the page.
 */
export async function linkTarget(url: string): Promise<LinkTarget> {
  try {
    const { protocol, hostname, pathname } = new URL(url)
    if (protocol !== "https:" || !ZK_MONEY.test(hostname)) return { status: "refused" }
    const destination = await classifyInput(url, { contacts: [] })
    if (destination.kind === "paylink") {
      const short = decodeLinkFragment(destination.fragment)
      return short ? { seed: short.seed } : { fragment: destination.fragment }
    }
    return { status: PAYLINK_PAGES.includes(pathname) ? "malformed" : "refused" }
  } catch {
    return { status: "refused" }
  }
}

/**
 * A read that found a note other than the one the link was made for. Every read finds it again, so
 * the view stops reading, where it reads a failed one again.
 */
const refusedRead = (state: QueryState<PaylinkView>) =>
  state.status === "failed" &&
  state.error instanceof WalletError &&
  state.error.code === "paylink.termsMismatch"

/** What the app sees of a link's read. The fragment and the note's token stay in the page. */
function shown(id: string, state: QueryState<PaylinkView>): EngineLinkView {
  if (refusedRead(state)) return { id, flavor: "direct", status: "refused", noteRead: false }
  if (state.status !== "ready")
    return { id, flavor: "direct", status: "resolving", noteRead: false }
  const read = state.value
  if (!("noteRead" in read)) return { id, flavor: "direct", status: read.status, noteRead: false }
  return {
    id,
    flavor: "direct",
    status: read.status,
    amount: read.amount,
    memo: read.memo,
    senderTag: read.senderTag,
    tx: read.txHash,
    claimableFrom: read.claimableFrom,
    claimableUntil: read.claimableUntil,
    chainNow: read.chainNow,
    noteRead: read.noteRead,
  }
}

/** One opened link: its view, and what a claim of it reads. */
interface LinkOpening {
  view: ReadonlyStore<EngineLinkView>
  /** The link's full fragment, once the page has it: a short link's comes with its lookup. */
  fragment(): string | undefined
  /** Reads the link from chain again. */
  reread(): void
}

/**
 * One opened link's view, read while subscribed over the reader of the wallet that has booted. A
 * short link is looked up first, every 5 s until its transaction lands, for ten minutes at most.
 */
function linkView(
  id: string,
  target: LinkTarget,
  reader: ReadonlyStore<LinkReader | undefined>,
  clock: { pace: Pick<Pace, "after" | "mark">; now: () => number },
): LinkOpening {
  const resolving: EngineLinkView = { id, flavor: "direct", status: "resolving", noteRead: false }
  if ("status" in target) {
    const view = memoryStore({ ...resolving, status: target.status }).readonly
    return { view, fragment: () => undefined, reread: () => {} }
  }
  let fragment = "fragment" in target ? target.fragment : undefined
  let lookup: { reader: LinkReader; store: ReturnType<typeof shortLinkLookup> } | undefined
  const view = liveStore(resolving, {
    whileSubscribed(set) {
      let following = () => {}
      const follow = <T>(store: ReadonlyStore<T>, show: (value: T) => void) => {
        following()
        following = store.subscribe(() => show(store.get()))
        show(store.get())
      }
      const read = (held: LinkReader, full: string) =>
        follow(held.view(full), (state) => {
          set(shown(id, state))
          if (refusedRead(state)) following()
        })
      const open = () => {
        const held = reader.get()
        if (!held) {
          following()
          following = () => {}
          return set(resolving)
        }
        if (fragment !== undefined) return read(held, fragment)
        if (!("seed" in target)) return
        if (lookup?.reader !== held) {
          const { seed } = target
          lookup = {
            reader: held,
            store: shortLinkLookup(
              clock,
              () => held.resolveShort(seed),
              (e) => e instanceof Error && e.message === LINK_CLASS_REFUSAL,
            ),
          }
        }
        follow(lookup.store, (found) => {
          if (found.status === "looking") return set(resolving)
          if (found.status !== "found") return set({ ...resolving, status: found.status })
          fragment = found.fragment
          read(held, found.fragment)
        })
      }
      const stop = reader.subscribe(open)
      open()
      return () => {
        stop()
        following()
      }
    },
  })
  return {
    view,
    fragment: () => fragment,
    reread() {
      if (fragment !== undefined) reader.get()?.view(fragment).refresh()
    },
  }
}

/** An opened link the app has open, with how its claim stands. */
interface Opening extends LinkOpening {
  id: string
  showClaim(claim: EngineLinkClaim): void
}

/**
 * The paylink the app has open, at most one. The page holds the link in memory and shows the app
 * only its view. A link opened while another is open replaces it. One opened with no account
 * signed in stays pending through a sign-in, until it is claimed, closed or forgotten.
 */
export function openedLinks(deps: {
  reader: ReadonlyStore<LinkReader | undefined>
  pace: Pick<Pace, "after" | "mark">
  now: () => number
}) {
  const current = memoryStore<Opening | undefined>(undefined)
  /** The open link's id while it is pending. */
  const pending = memoryStore<string | undefined>(undefined)
  /** Counts each open and close, so a classification that lands after a later one is dropped. */
  let turn = 0
  const view = liveStore<EngineLinkView | undefined>(undefined, {
    whileSubscribed(set) {
      let following = () => {}
      const follow = () => {
        following()
        const held = current.get()?.view
        following = held?.subscribe(() => set(held.get())) ?? (() => {})
        set(held?.get())
      }
      const stop = current.subscribe(follow)
      follow()
      return () => {
        stop()
        following()
      }
    },
  })
  const forgetPending = () => pending.set(undefined)
  return {
    view,
    pending: pending.readonly,
    async open(url: string, { signedOut }: { signedOut: () => boolean }): Promise<void> {
      const opening = ++turn
      const target = await linkTarget(url)
      if (opening !== turn) return
      const id = crypto.randomUUID()
      const link = linkView(id, target, deps.reader, deps)
      const claim = memoryStore<EngineLinkClaim | undefined>(undefined)
      const view = derived([link.view, claim], (seen, claimed) =>
        claimed ? { ...seen, claim: claimed } : seen,
      )
      batch(() => {
        current.set({ ...link, id, view, showClaim: claim.set })
        pending.set(signedOut() ? id : undefined)
      })
    },
    close(): void {
      turn++
      batch(() => {
        current.set(undefined)
        pending.set(undefined)
      })
    },
    /** Leaves the link open, no longer pending. A claim of the link calls it once the claim lands. */
    forgetPending,
    /**
     * The open link `id`, to claim: its fragment, and what shows how the claim stands. Throws while
     * no open link by `id` has its full fragment.
     */
    claiming(id: string) {
      const held = current.get()
      const fragment = held?.id === id ? held.fragment() : undefined
      if (!held || fragment === undefined)
        throw new WalletError("invariant", "no open link by that id can be claimed")
      return {
        fragment,
        show: held.showClaim,
        /** The claim landed: the link, while still open, is no longer pending and reads again. */
        landed() {
          if (current.get() !== held) return
          forgetPending()
          held.reread()
        },
      }
    },
  }
}
