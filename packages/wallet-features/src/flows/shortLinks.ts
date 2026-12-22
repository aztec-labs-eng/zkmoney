import { Network } from "@obsidion/core/constants"
import type { LinkOrigins } from "@obsidion/front-core/headless"
import { decodePaylinkInline, encodeLinkFragment, LinkKind } from "@obsidion/sdk"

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

export function paylinkRowUrl(links: LinkOrigins, fragment: string): string {
  return `${links.origin}/link#${fragment}`
}

export function paylinkRowShareUrl(links: LinkOrigins, stored: string, network: Network): string {
  const seed = seedOf(stored.slice(stored.indexOf("#") + 1))
  return seed ? shortPaylinkUrl(links, seed, network) : stored
}

export function paylinkShareUrl(links: LinkOrigins, fragment: string, network: Network): string {
  const seed = seedOf(fragment)
  return seed ? shortPaylinkUrl(links, seed, network) : `${links.origin}/link#${fragment}`
}

export function shortRequestUrl(links: LinkOrigins, seed: Uint8Array, network: Network): string {
  const fragment = encodeLinkFragment(LinkKind.Request, seed)
  const host = apex(links, network)
  return host ? `${host}/r#${fragment}` : `${links.requestOrigin(network)}/request#${fragment}`
}

export function shortSplitUrl(links: LinkOrigins, seed: Uint8Array, network: Network): string {
  const fragment = encodeLinkFragment(LinkKind.Split, seed)
  const host = apex(links, network)
  return host ? `${host}/s#${fragment}` : `${links.requestOrigin(network)}/split#${fragment}`
}
