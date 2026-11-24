import { Network } from "@obsidion/core/constants"
import type { LinkOrigins } from "@obsidion/front-core/headless"
import { decodePaylinkInline, encodeLinkFragment, LinkKind } from "@obsidion/sdk"

/** The zk.money apex for this network, once it routes short links. */
function apex(links: LinkOrigins, network: Network): string | undefined {
  if (!links.linkHost) return undefined
  return network === Network.MAINNET ? "https://zk.money" : "https://staging.zk.money"
}

function seedOf(fragment: string): Uint8Array | undefined {
  try {
    return decodePaylinkInline(fragment).seed
  } catch {
    return undefined
  }
}

function shortPaylinkUrl(links: LinkOrigins, seed: Uint8Array, network: Network): string {
  const short = encodeLinkFragment(LinkKind.Paylink, seed)
  const host = apex(links, network)
  return host ? `${host}/p#${short}` : `${links.origin}/link#${short}`
}

/** The full link a paylink row stores, which refunds, migration and status reads decode. */
export function paylinkRowUrl(links: LinkOrigins, fragment: string): string {
  return `${links.origin}/link#${fragment}`
}

/** The URL to share for a row's stored full link: its short link, or the link as stored. */
export function paylinkRowShareUrl(links: LinkOrigins, stored: string, network: Network): string {
  const seed = seedOf(stored.slice(stored.indexOf("#") + 1))
  return seed ? shortPaylinkUrl(links, seed, network) : stored
}

/** The URL to share for a paylink fragment: the short link when the fragment carries its seed. */
export function paylinkShareUrl(links: LinkOrigins, fragment: string, network: Network): string {
  const seed = seedOf(fragment)
  return seed ? shortPaylinkUrl(links, seed, network) : `${links.origin}/link#${fragment}`
}

/**
 * A path, not a fragment, so link-preview bots read it, on the host that serves the link's X card
 * at `/d/`; the card opens the wallet's `/d/` to donate.
 */
export function shortDonationUrl(cardOrigin: string, seed: Uint8Array): string {
  return `${cardOrigin}/d/${encodeLinkFragment(LinkKind.Donation, seed)}`
}

/** No tag in the path: a path reaches the host and link-preview bots, and the payload names the payee. */
export function shortRequestUrl(links: LinkOrigins, seed: Uint8Array, network: Network): string {
  const fragment = encodeLinkFragment(LinkKind.Request, seed)
  const host = apex(links, network)
  return host ? `${host}/r#${fragment}` : `${links.requestOrigin(network)}/request#${fragment}`
}
