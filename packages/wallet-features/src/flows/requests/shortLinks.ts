import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  derived,
  memoryStore,
  requestKey,
  requestLinkCursor,
  requestLinkKey,
  scanRequestLinks,
  signerKitOf,
  type IndexedLinkKey,
  type Money,
  type Page,
  type QueryState,
  type ReadonlyStore,
  type RegistrationSeedStores,
  type Requests,
  type Session,
  type Store,
} from "@obsidion/front-core/headless"
import { findLinkPayloads, LinkKind, shortLinksEnabled, type LinkKey } from "@obsidion/sdk"
import { shortRequestUrl } from "../shortLinks"
import { publishCode, requestIn, type AnnounceDeps } from "./shortRequest"

/** `idle` until handed out; a `failed` link is published again by the next hand-out. */
export type ShortLinkStatus = "idle" | "publishing" | "ready" | "failed"

/** A request's short link: the key whose hash is the link's seed, and how its announce stands. */
export interface ShortLink extends IndexedLinkKey {
  status: ShortLinkStatus
}

/** What this page did with a request's link: `link` is unset until a hand-out takes one. */
interface HandOut {
  status: ShortLinkStatus
  link?: IndexedLinkKey
}

type HandOutEvent =
  | { type: "publish"; link: IndexedLinkKey }
  | { type: "published" }
  | { type: "failed" }
  | { type: "conflict" }

/**
 * A hand-out publishes an idle or failed link once. A failed announce keeps the link, so a retry
 * makes the one already shared open. A link that is another request's is let go, and the next
 * hand-out takes a free one.
 */
function handOutTransition(current: HandOut, event: HandOutEvent): HandOut | undefined {
  if (event.type === "publish") {
    return current.status === "idle" || current.status === "failed"
      ? { status: "publishing", link: event.link }
      : undefined
  }
  if (current.status !== "publishing") return undefined
  switch (event.type) {
    case "published":
      return { ...current, status: "ready" }
    case "failed":
      return { ...current, status: "failed" }
    case "conflict":
      return { status: "failed" }
  }
}

/** The link keys a hand-out draws on, as the chain and the saved requests have them. */
export interface LinkKeys {
  /** The free ones, lowest first; none while the session can't publish. */
  free: readonly IndexedLinkKey[]
  /** The open requests' own, by request: `ready` once saved as published, else `idle`. */
  taken: ReadonlyMap<string, ShortLink>
}

/** What the short links read and write outside the session's memory. */
export interface ShortLinkDeps {
  keys: ReadonlyStore<QueryState<LinkKeys>>
  /** Saves the link's index on its request, or clears it. Resolves once committed. */
  take(requestId: string, index: number | undefined): Promise<unknown>
  /** The request `key`'s link opens on chain: undefined for none, null for one that does not read. */
  opens(key: LinkKey): Promise<string | null | undefined>
  /**
   * Publishes a request's bytes under its link's key, unless `unpublished` resolves false; resolves
   * once the chain includes them. The operation runs `unpublished` first, so the bell lists its
   * failure too.
   */
  announce(
    requestId: string,
    key: LinkKey,
    bytes: Uint8Array,
    amount: Money,
    unpublished: () => Promise<boolean>,
  ): Promise<void>
  /** Saves the published link on its request. */
  save(requestId: string, key: LinkKey): Promise<unknown>
}

/**
 * The session's short request links, one per request. A request shows the next free key until its
 * first hand-out takes it, and its announce tx goes out then: codes re-mint unseen, so only a tap
 * may take an index or send. The index is saved before the send, and read off the chain once more,
 * since another device may have published under it.
 */
export function shortLinks(deps: ShortLinkDeps) {
  const requests = new Map<
    string,
    { handOut: Store<HandOut>; view: ReadonlyStore<ShortLink | undefined> }
  >()
  /** The highest index this page handed out. */
  const last = memoryStore(-1)
  const next = derived([deps.keys, last.readonly], (keys, last) =>
    keys.status === "ready" ? keys.value.free.find(({ index }) => index > last) : undefined,
  )
  const linkOf = (requestId: string) => {
    let request = requests.get(requestId)
    if (!request) {
      const handOut = memoryStore<HandOut>({ status: "idle" })
      const view = derived(
        [handOut.readonly, deps.keys, next],
        ({ status, link }, keys, next): ShortLink | undefined => {
          if (link) return { ...link, status }
          const saved =
            status === "idle" && keys.status === "ready"
              ? keys.value.taken.get(requestId)
              : undefined
          return saved ?? (next && { ...next, status })
        },
        (a, b) => a?.index === b?.index && a?.status === b?.status,
      )
      requests.set(requestId, (request = { handOut, view }))
    }
    return request
  }
  const apply = (handOut: Store<HandOut>, event: HandOutEvent) => {
    const changed = handOutTransition(handOut.get(), event)
    if (changed) handOut.set(changed)
    return changed !== undefined
  }
  return {
    /** The request's link; undefined while the session has none to give. */
    of: (requestId: string): ReadonlyStore<ShortLink | undefined> => linkOf(requestId).view,
    /** Hands the request's link out: publishes it unless it is publishing or published. */
    async publish(requestId: string, bytes: Uint8Array, amount: Money): Promise<void> {
      const { handOut, view } = linkOf(requestId)
      const shown = view.get()
      if (!shown || shown.status === "ready") return
      const link = { index: shown.index, key: shown.key }
      if (!apply(handOut, { type: "publish", link })) return
      last.update((index) => Math.max(index, link.index))
      // Saved at once: the tab may close while the operation waits for the prover, and no other
      // request may take the index. The operation awaits it.
      const taken = deps.take(requestId, link.index)
      void bestEffort("storage.unavailable", taken)
      const unpublished = async () => {
        await taken
        const opened = await deps.opens(link.key)
        if (opened === undefined) return true
        if (opened !== null && requestKey(opened) === requestKey(requestId)) return false
        await deps.take(requestId, undefined)
        apply(handOut, { type: "conflict" })
        throw new WalletError("request.undelivered", `link ${link.index} is another request's`)
      }
      const sent = await bestEffort(
        "request.undelivered",
        deps.announce(requestId, link.key, bytes, amount, unpublished).then(() => true),
      )
      if (!sent) {
        // The bell row and Receive tell the user; no dialog for a background publish.
        apply(handOut, { type: "failed" })
        return
      }
      apply(handOut, { type: "published" })
      // Later shares of this request, from Activity too, use the short link.
      await bestEffort("storage.unavailable", deps.save(requestId, link.key))
    },
  }
}

/** What the session's short links take of it: its signer, its operations, its records and its page. */
export type ShortLinkSession = Pick<Session, "wallet" | "account" | "contractService" | "db"> &
  Parameters<typeof publishCode>[0] &
  AnnounceDeps["session"] & {
    auth: Pick<RegistrationSeedStores["auth"], "getSecretKey">
    page: Pick<Page, "query" | "config">
  }

/**
 * How often a shown link reads the next free index again. Another device's hand-out moves it, and
 * a link copied before this device sees that opens the other's request.
 */
const NEXT_LINK_POLL_MS = 60_000

/** The keys the account's next hand-outs take; none for a visitor or with no locator deployed. */
function linkKeys(session: ShortLinkSession, requests: Pick<Requests, "all">) {
  const needs = { wallet: session.wallet, contractService: session.contractService }
  return session.page.query<[], LinkKeys, typeof needs>("requestLinkKeys", {
    needs,
    load: async (_signal, { wallet, contractService }) => {
      const none = { free: [], taken: new Map() }
      if (!(await shortLinksEnabled(contractService))) return none
      const secret = await session.auth.getSecretKey()
      if (!secret) return none
      const [held, cursor] = await Promise.all([requests.all(), requestLinkCursor.read(session.db)])
      const from = held.reduce((next, r) => Math.max(next, (r.linkIndex ?? -1) + 1), cursor.next)
      const keyAt = (index: number) => requestLinkKey(secret, wallet.networkId, index)
      const { free } = await scanRequestLinks(wallet.node, contractService, keyAt, from)
      const taken = held.flatMap(({ id, linkIndex: index, shortLink, status }) => {
        if (index === undefined || status !== "pending") return []
        const link: ShortLink = { index, key: keyAt(index), status: shortLink ? "ready" : "idle" }
        return [[id, link] as const]
      })
      return { free, taken: new Map(taken) }
    },
    poll: NEXT_LINK_POLL_MS,
  })()
}

/** The session's short links: each announce runs as the request's operation, sponsored, with no passkey. */
export const sessionShortLinks = (
  session: ShortLinkSession,
  requests: Pick<Requests, "all" | "setShortLink" | "setLinkIndex">,
) =>
  shortLinks({
    keys: linkKeys(session, requests),
    take: (requestId, index) => requests.setLinkIndex(requestId, index),
    opens: async (key) => {
      const { wallet, contractService } = await signerKitOf(session)
      const [first] = await findLinkPayloads(
        wallet.node,
        contractService,
        LinkKind.Request,
        key.seed,
      )
      return first && (requestIn(first.bytes)?.requestId ?? null)
    },
    announce: async (requestId, key, bytes, amount, unpublished) =>
      publishCode(
        session,
        { session, ...(await signerKitOf(session)) },
        requestId,
        key,
        bytes,
        amount,
        unpublished,
      ),
    save: (requestId, key) =>
      requests.setShortLink(
        requestId,
        shortRequestUrl(session.page.platform.links, key.seed, session.page.config.network),
      ),
  })

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    shortLinks: ReturnType<typeof shortLinks>
  }
}
