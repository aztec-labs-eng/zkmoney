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

export interface ShortRequestView {
  url: string
  qrUrl: string
  status: ShortLinkStatus
}

export type ShortRequestSession = Pick<
  Session,
  "wallet" | "account" | "contractService" | "network"
> & {
  shortLinks: ReturnType<typeof shortLinks>
  page: Pick<Page, "platform">
}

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
    publish() {
      if (bytes && publishable.get())
        void session.shortLinks.publish(request.requestId, bytes, requestMoney(request))
    },
  }
}
