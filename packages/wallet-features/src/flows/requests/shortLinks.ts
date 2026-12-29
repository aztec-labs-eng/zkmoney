import { bestEffort } from "@obsidion/core/errors"
import {
  derived,
  memoryStore,
  signerKitOf,
  type Money,
  type Page,
  type QueryFactory,
  type ReadonlyStore,
  type Requests,
  type Service,
  type Session,
  type Store,
} from "@obsidion/front-core/headless"
import { randomLinkKey, shortLinksEnabled, type LinkAnnouncer, type LinkKey } from "@obsidion/sdk"
import { shortRequestUrl } from "../shortLinks"
import type { SponsoredDeps } from "../operations/sponsoredSend"
import { publishCode } from "./shortRequest"

/** `idle` until handed out; `failed` already holds the fresh key the next hand-out publishes. */
export type ShortLinkStatus = "idle" | "publishing" | "ready" | "failed"

/** A request's short link: the key whose hash is the link's seed, and how its announce stands. */
export interface ShortLink {
  key: LinkKey
  status: ShortLinkStatus
}

type ShortLinkEvent = { type: "publish" } | { type: "published" } | { type: "failed"; key: LinkKey }

/**
 * A hand-out publishes an idle or failed link once; a failed announce leaves a fresh key, so the
 * next hand-out shares a link that resolves rather than one that never will.
 */
function shortLinkTransition(link: ShortLink, event: ShortLinkEvent): ShortLink | undefined {
  switch (event.type) {
    case "publish":
      return link.status === "idle" || link.status === "failed"
        ? { ...link, status: "publishing" }
        : undefined
    case "published":
      return link.status === "publishing" ? { ...link, status: "ready" } : undefined
    case "failed":
      return link.status === "publishing" ? { key: event.key, status: "failed" } : undefined
  }
}

/** What the short links read and write outside the session's memory. */
export interface ShortLinkDeps {
  contractService: Service<LinkAnnouncer>
  /** Publishes a request's bytes under its link's key; resolves once the chain includes them. */
  announce(requestId: string, key: LinkKey, bytes: Uint8Array, amount: Money): Promise<void>
  /** Saves the published link on its request. */
  save(requestId: string, key: LinkKey): Promise<unknown>
}

/**
 * The session's short request links, one per request. Each request gets one key, whose hash is
 * the link's seed, and its announce tx goes out once, on the first hand-out: codes re-mint unseen,
 * so only a tap may send it.
 */
export function shortLinks(query: QueryFactory, deps: ShortLinkDeps) {
  const links = new Map<string, Store<ShortLink>>()
  const linkOf = (requestId: string) => {
    let link = links.get(requestId)
    if (!link)
      links.set(
        requestId,
        (link = memoryStore<ShortLink>({ key: randomLinkKey(), status: "idle" })),
      )
    return link
  }
  const apply = (link: Store<ShortLink>, event: ShortLinkEvent) => {
    const next = shortLinkTransition(link.get(), event)
    if (next) link.set(next)
    return next !== undefined
  }
  const needs = { contractService: deps.contractService }
  const enabled = query<[], boolean, typeof needs>("shortLinksEnabled", {
    needs,
    load: (_signal, { contractService }) => shortLinksEnabled(contractService),
  })()
  return {
    /** The request's link, its key minted on the first read. */
    of: (requestId: string): ReadonlyStore<ShortLink> => linkOf(requestId).readonly,
    /** Hands the request's link out: publishes it unless it is publishing or published. */
    async publish(requestId: string, bytes: Uint8Array, amount: Money): Promise<void> {
      const link = linkOf(requestId)
      const { key } = link.get()
      if (!apply(link, { type: "publish" })) return
      const published = await bestEffort(
        "request.undelivered",
        deps.announce(requestId, key, bytes, amount).then(() => true),
      )
      if (!published) {
        // The next hand-out shares and publishes a fresh link rather than one that never resolves.
        apply(link, { type: "failed", key: randomLinkKey() })
        // The bell row and Receive tell the user; no dialog for a background publish.
        return
      }
      apply(link, { type: "published" })
      // Later shares of this request, from Activity too, use the short link.
      await bestEffort("storage.unavailable", deps.save(requestId, key))
    },
    /** Whether this deployment announces short links; false until read. */
    enabled: derived([enabled], (state) => state.status === "ready" && state.value),
  }
}

/** What the session's short links take of it: its signer, its operations and its page. */
export type ShortLinkSession = Pick<Session, "wallet" | "account" | "contractService"> &
  Parameters<typeof publishCode>[0] &
  SponsoredDeps["session"] & { page: Pick<Page, "query" | "config"> }

/** The session's short links: each announce runs as the request's operation, sponsored, with no passkey. */
export const sessionShortLinks = (
  session: ShortLinkSession,
  requests: Pick<Requests, "setShortLink">,
) =>
  shortLinks(session.page.query, {
    contractService: session.contractService,
    announce: async (requestId, key, bytes, amount) =>
      publishCode(
        session,
        { session, ...(await signerKitOf(session)) },
        requestId,
        key,
        bytes,
        amount,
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
