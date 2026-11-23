import { useEffect, useRef, useState } from "react"
import type { Network } from "@obsidion/core/constants"

/**
 * What the short-link builders run of the SDK's link codec and of the front they build for. A front
 * builds one at its composition point and hands it over on its page.
 */
export interface ShortLinkDeps {
  /** The page's origin: a full link opens on it, and so does a short one the apex doesn't route. */
  origin: string
  /** Whether the zk.money apex routes short links. */
  linkHost: boolean
  /** The origin a request link opens on, while the apex doesn't route short links. */
  requestOrigin(network: Network): string
  /** A short link's fragment for its seed: the SDK's `encodeLinkFragment` of that kind. */
  linkFragment(kind: "paylink" | "request", seed: Uint8Array): string
  /** The SDK's paylink codec, which throws on a fragment that is not a paylink. */
  decodePaylinkInline(fragment: string): { seed?: Uint8Array }
}

/** The zk.money apex for this network, once it routes short links. */
function apex(links: ShortLinkDeps, network: Network): string | undefined {
  if (!links.linkHost) return undefined
  return network === "mainnet" ? "https://zk.money" : "https://staging.zk.money"
}

function seedOf(links: ShortLinkDeps, fragment: string): Uint8Array | undefined {
  try {
    return links.decodePaylinkInline(fragment).seed
  } catch {
    return undefined
  }
}

function shortPaylinkUrl(links: ShortLinkDeps, seed: Uint8Array, network: Network): string {
  const short = links.linkFragment("paylink", seed)
  const host = apex(links, network)
  return host ? `${host}/p#${short}` : `${links.origin}/link#${short}`
}

/** The full link a paylink row stores, which refunds, migration and status reads decode. */
export function paylinkRowUrl(links: ShortLinkDeps, fragment: string): string {
  return `${links.origin}/link#${fragment}`
}

/** The URL to share for a row's stored full link: its short link, or the link as stored. */
export function paylinkRowShareUrl(links: ShortLinkDeps, stored: string, network: Network): string {
  const seed = seedOf(links, stored.slice(stored.indexOf("#") + 1))
  return seed ? shortPaylinkUrl(links, seed, network) : stored
}

/** The URL to share for a paylink fragment: the short link when the fragment carries its seed. */
export function paylinkShareUrl(links: ShortLinkDeps, fragment: string, network: Network): string {
  const seed = seedOf(links, fragment)
  return seed ? shortPaylinkUrl(links, seed, network) : `${links.origin}/link#${fragment}`
}

/** No tag in the path: a path reaches the host and link-preview bots, and the payload names the payee. */
export function shortRequestUrl(links: ShortLinkDeps, seed: Uint8Array, network: Network): string {
  const fragment = links.linkFragment("request", seed)
  const host = apex(links, network)
  return host ? `${host}/r#${fragment}` : `${links.requestOrigin(network)}/request#${fragment}`
}

/** How often a short link that isn't on chain yet is looked up again. */
const SHORT_LINK_RETRY_MS = 5_000

/**
 * Look a short link up until its announcing tx lands, then hand its full fragment to `open`.
 * `refusal` names an error that ends the lookup; the hook returns its message.
 */
export function useShortLinkLookup(
  resolve: (() => Promise<string | undefined>) | undefined,
  open: (fragment: string) => void,
  refusal?: (error: unknown) => string | undefined,
): string | undefined {
  const [refused, setRefused] = useState<string>()
  const latest = useRef({ open, refusal })
  latest.current = { open, refusal }

  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    if (!resolve) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const attempt = async () => {
      try {
        const fragment = await resolve()
        if (stopped) return
        if (fragment) return latest.current.open(fragment)
      } catch (e) {
        if (stopped) return
        const message = latest.current.refusal?.(e)
        if (message) return setRefused(message)
        console.warn("[short link] lookup failed:", e)
      }
      // eslint-disable-next-line local/timer-in-view -- ZKM-1941
      timer = setTimeout(() => void attempt(), SHORT_LINK_RETRY_MS)
    }
    void attempt()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [resolve])

  return refused
}
