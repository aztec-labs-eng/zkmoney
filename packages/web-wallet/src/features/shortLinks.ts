import { useEffect, useMemo, useRef } from "react"
import { memoryStore, shortLinkLookup, useStore, type ShortLinkLookup } from "@obsidion/front-core"
import { decodePaylinkInline, encodeLinkFragment, LinkKind, Network } from "@obsidion/sdk"
import { zkMoneyLinkHostEnabled } from "../config/features"
import { useSession } from "../session/session"
import { requestLinkOrigin } from "./requests/requestLinkCreation"

/** The zk.money apex for this network, once it routes short links. */
function apex(network: Network): string | undefined {
  if (!zkMoneyLinkHostEnabled) return undefined
  return network === Network.MAINNET ? "https://zk.money" : "https://staging.zk.money"
}

function seedOf(fragment: string): Uint8Array | undefined {
  try {
    return decodePaylinkInline(fragment).seed
  } catch {
    return undefined
  }
}

function shortPaylinkUrl(seed: Uint8Array, network: Network): string {
  const short = encodeLinkFragment(LinkKind.Paylink, seed)
  const host = apex(network)
  return host ? `${host}/p#${short}` : `${location.origin}/link#${short}`
}

/** The full link a paylink row stores, which refunds, migration and status reads decode. */
export function paylinkRowUrl(fragment: string): string {
  return `${location.origin}/link#${fragment}`
}

/** The URL to share for a row's stored full link: its short link, or the link as stored. */
export function paylinkRowShareUrl(stored: string, network: Network): string {
  const seed = seedOf(stored.slice(stored.indexOf("#") + 1))
  return seed ? shortPaylinkUrl(seed, network) : stored
}

/** The URL to share for a paylink fragment: the short link when the fragment carries its seed. */
export function paylinkShareUrl(fragment: string, network: Network): string {
  const seed = seedOf(fragment)
  return seed ? shortPaylinkUrl(seed, network) : `${location.origin}/link#${fragment}`
}

/** No tag in the path: a path reaches the host and link-preview bots, and the payload names the payee. */
export function shortRequestUrl(seed: Uint8Array, network: Network): string {
  const fragment = encodeLinkFragment(LinkKind.Request, seed)
  const host = apex(network)
  return host ? `${host}/r#${fragment}` : `${requestLinkOrigin(network)}/request#${fragment}`
}

/** The lookup of a link that cannot be resolved yet, such as before the wallet is built. */
const LOOKING = memoryStore<ShortLinkLookup>({ status: "looking" }).readonly

/**
 * Look a short link up until its announcing tx lands, then hand its full fragment to `open`.
 * `refusal` names an error that ends the lookup; the hook returns its message. `notFound` says the
 * lookup gave up, and `retry` looks again.
 */
export function useShortLinkLookup(
  resolve: (() => Promise<string | undefined>) | undefined,
  open: (fragment: string) => void,
  refusal?: (error: unknown) => string | undefined,
): { refused: string | undefined; notFound: boolean; retry(): void } {
  const { page } = useSession()
  const latest = useRef({ open, refusal })
  latest.current = { open, refusal }
  const lookup = useMemo(
    () =>
      resolve &&
      shortLinkLookup(
        { pace: page.pace, now: page.now },
        resolve,
        (e) => latest.current.refusal?.(e) !== undefined,
      ),
    [page, resolve],
  )
  const state = useStore(lookup ?? LOOKING)

  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (state.status === "found") latest.current.open(state.fragment)
  }, [state])

  return {
    refused: state.status === "refused" ? refusal?.(state.error) : undefined,
    notFound: state.status === "notFound",
    retry: () => lookup?.retry(),
  }
}
