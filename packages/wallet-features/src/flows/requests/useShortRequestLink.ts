import { useCallback, useEffect, useMemo, useReducer, useState } from "react"
import {
  NO_SERVICE,
  serviceStatus,
  signerKitOf,
  type Requests,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { type LinkKey, randomLinkKey, shortLinksEnabled } from "@obsidion/sdk"
import { shortRequestUrl } from "../shortLinks"
import { codePayload, publishCode, type AnnounceDeps, type ShareableRequest } from "./shortRequest"

/** `idle` until handed out; `failed` already holds the fresh key the next hand-out publishes. */
export type ShortLinkStatus = "idle" | "publishing" | "ready" | "failed"

interface ShortLink {
  key: LinkKey
  status: ShortLinkStatus
}

// One record per request across every mount, so a remounted sheet neither re-keys nor re-sends.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1628
const links = new Map<string, ShortLink>()
// eslint-disable-next-line no-restricted-syntax -- ZKM-1628
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())

/**
 * The short link to share for a request, and the hand-out that publishes it. Each request gets
 * one key, whose hash is the link's seed, and its announce tx goes out once, on the first hand-out: codes re-mint unseen, so only
 * a tap may send it. The code's own link stands in while the wallet can't publish, on a deployment
 * that states no locator, and in the QR until the short one resolves.
 */
export function useShortRequestLink(
  session: Pick<Session, "wallet" | "account" | "contractService" | "network"> & {
    requests: Requests
  } & Parameters<typeof publishCode>[0] &
    AnnounceDeps["session"],
  code: ShareableRequest | undefined,
) {
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const unlocked = useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready"
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    listeners.add(rerender)
    return () => void listeners.delete(rerender)
  }, [])

  const enabled = useShortLinksEnabled(session.contractService, contracts)
  const deps = walletBuilt && unlocked && contracts && enabled

  const bytes = useMemo(() => (code ? codePayload(code) : undefined), [code])
  let link: ShortLink | undefined
  if (code && bytes && deps) {
    link = links.get(code.requestId) ?? { key: randomLinkKey(), status: "idle" }
    links.set(code.requestId, link)
  }
  const url = link
    ? shortRequestUrl(session.page.platform.links, link.key.seed, session.network)
    : code?.url
  const status = link?.status ?? "idle"
  const qrUrl = status === "ready" ? url : code?.url

  const publish = useCallback(() => {
    if (!code || !bytes || !deps) return
    const requestId = code.requestId
    const current = links.get(requestId)
    if (!current || current.status === "publishing" || current.status === "ready") return
    current.status = "publishing"
    changed()
    void signerKitOf(session)
      .then((kit) =>
        publishCode(session, { session, ...kit }, requestId, current.key, bytes, code.amount),
      )
      .then(
        () => {
          current.status = "ready"
          changed()
          // Later shares of this request, from Activity too, use the short link.
          void Promise.resolve()
            .then(() =>
              session.requests.setShortLink(
                requestId,
                shortRequestUrl(session.page.platform.links, current.key.seed, session.network),
              ),
            )
            .catch((e: unknown) => console.warn("[request] short link not saved:", e))
        },
        (e: unknown) => {
          // The next hand-out shares and publishes a fresh link rather than one that never resolves.
          links.set(requestId, { key: randomLinkKey(), status: "failed" })
          changed()
          // The bell row and Receive tell the user; no dialog for a background publish.
          console.warn("[request] short link not published:", e)
        },
      )
  }, [code, bytes, deps, session])

  return { url, qrUrl, status, publish }
}

function useShortLinksEnabled(
  contractService: Session["contractService"],
  contracts: boolean,
): boolean {
  const [enabled, setEnabled] = useState(false)
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    if (!contracts) return
    let stopped = false
    void contractService
      .ready()
      .then(shortLinksEnabled)
      .then((on) => !stopped && setEnabled(on))
    return () => {
      stopped = true
    }
  }, [contracts, contractService])
  return enabled
}
