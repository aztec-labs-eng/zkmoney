import { useCallback, useMemo, useState } from "react"
import {
  memoryStore,
  NO_SERVICE,
  serviceStatus,
  type Page,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { shortRequestUrl } from "../shortLinks"
import { codePayload, type ShareableRequest } from "./shortRequest"
import type { ShortLink, shortLinks } from "./shortLinks"

/**
 * The short link to share for a request, and the hand-out that publishes it, from the session's
 * short links. The code's own link stands in while the wallet can't publish, on a deployment that
 * states no locator, and in the QR until the short one resolves.
 */
export function useShortRequestLink(
  session: Pick<Session, "wallet" | "account" | "contractService" | "network"> & {
    shortLinks: ReturnType<typeof shortLinks>
    page: Pick<Page, "platform">
  },
  code: ShareableRequest | undefined,
) {
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const unlocked = useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready"
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const enabled = useStore(session.shortLinks.enabled)
  const deps = walletBuilt && unlocked && contracts && enabled
  const [noCode] = useState(() => memoryStore<ShortLink | undefined>(undefined).readonly)
  const held = useStore<ShortLink | undefined>(
    code ? session.shortLinks.of(code.requestId) : noCode,
  )

  const bytes = useMemo(() => (code ? codePayload(code) : undefined), [code])
  const link = code && bytes && deps ? held : undefined
  const url = link
    ? shortRequestUrl(session.page.platform.links, link.key.seed, session.network)
    : code?.url
  const status = link?.status ?? "idle"
  const qrUrl = status === "ready" ? url : code?.url

  const publish = useCallback(() => {
    if (code && bytes && deps) void session.shortLinks.publish(code.requestId, bytes, code.amount)
  }, [code, bytes, deps, session])

  return { url, qrUrl, status, publish }
}
