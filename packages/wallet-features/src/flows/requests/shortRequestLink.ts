import type { Network } from "@obsidion/core/constants"
import {
  derived,
  NO_SERVICE,
  requestMoney,
  serviceStatus,
  type LinkOrigins,
  type Page,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { shortRequestUrl } from "../shortLinks"
import { codePayload, type ShareableRequest } from "./shortRequest"
import type { ShortLink, ShortLinkStatus, shortLinks } from "./shortLinks"

/** What a request's share and its QR show. */
export interface ShortRequestView {
  /** The link a copy or a share hands out: the short one while the session can publish it. */
  url: string
  /** What the QR encodes: the request's own link until its short one is published. */
  qrUrl: string
  status: ShortLinkStatus
}

/** What a request's short link reads of the session. */
export type ShortRequestSession = Pick<
  Session,
  "wallet" | "account" | "contractService" | "network"
> & {
  shortLinks: ReturnType<typeof shortLinks>
  page: Pick<Page, "platform">
}

/**
 * A request's view from its short link, which is undefined while the session can't publish it: the
 * wallet isn't ready, the deployment states no locator, or the request is too big to announce.
 */
export function shortRequestView(
  request: ShareableRequest,
  link: ShortLink | undefined,
  links: LinkOrigins,
  network: Network,
): ShortRequestView {
  if (!link) return { url: request.url, qrUrl: request.url, status: "idle" }
  const url = shortRequestUrl(links, link.key.seed, network)
  return { url, qrUrl: link.status === "ready" ? url : request.url, status: link.status }
}

/**
 * A request's short link, from the session's short links: its view, and the hand-out that publishes
 * it. The request's own link stands in while the wallet can't publish, on a deployment that states
 * no locator, and in the QR until the short one resolves.
 */
export function shortRequestLink(
  session: ShortRequestSession,
  request: ShareableRequest,
): { view: ReadonlyStore<ShortRequestView>; publish(): void } {
  const bytes = codePayload(request)
  const publishable = derived(
    [
      session.wallet,
      session.account ?? NO_SERVICE,
      session.contractService,
      session.shortLinks.enabled,
    ] as const,
    (wallet, account, contracts, enabled) =>
      !!bytes &&
      enabled &&
      [wallet, account, contracts].every((state) => serviceStatus(state) === "ready"),
  )
  return {
    view: derived([publishable, session.shortLinks.of(request.requestId)] as const, (ok, link) =>
      shortRequestView(
        request,
        ok ? link : undefined,
        session.page.platform.links,
        session.network,
      ),
    ),
    /** Publishes the link unless the session can't, or it is publishing or published. */
    publish() {
      if (bytes && publishable.get())
        void session.shortLinks.publish(request.requestId, bytes, requestMoney(request))
    },
  }
}
