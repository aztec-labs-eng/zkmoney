import { Network } from "@obsidion/core/constants"

export function parseUserTagFromQRPayload(payload: string): string | null {
  if (!payload) return null

  const cleaned = payload.trim().replace(/^@/, "")

  const hostMatch = cleaned.match(/^(?:https?:\/\/)?([a-z0-9_-]+)\.zk\.money\/?(?:[?#].*)?$/i)
  if (hostMatch) return hostMatch[1].toLowerCase()

  const legacyMatch = cleaned.match(/^zkmoney\/pay\/me\/([a-z0-9_-]+)$/i)
  if (legacyMatch) return legacyMatch[1].toLowerCase()

  return null
}

const CONNECT_TOKEN = /^[A-Za-z0-9_-]+$/

export const HANDSHAKE_LINK_HOST = "https://zk.money"

export function walletBaseUrl(network: Network): string {
  return network === Network.MAINNET ? "https://wallet.zk.money" : "https://wallet.staging.zk.money"
}

export function mintableOrigin(origin: string | undefined, network: Network): string {
  const canMint = !!origin && parseConnectLink(buildHandshakeLink(origin, "AA")) !== null
  return canMint ? origin : walletBaseUrl(network)
}

export function buildHandshakeLink(baseUrl: string, packet: string): string {
  return `${baseUrl.replace(/\/$/, "")}/connect#${packet}`
}

export function parseConnectLink(payload: string): string | null {
  if (!payload) return null

  const cleaned = payload.trim().replace(/^@/, "")
  const match = cleaned.match(/^(?:https?:\/\/)?(?:[a-z0-9_-]+\.)*zk\.money\/connect#(.+)$/i)
  if (!match) return null

  return CONNECT_TOKEN.test(match[1]) ? match[1] : null
}

export interface PayLink {
  tag: string
  fragment?: string
}

export function parsePayLink(payload: string): PayLink | null {
  if (!payload) return null
  const match = payload
    .trim()
    .match(
      /^(?:https?:\/\/)?(?:[a-z0-9_-]+\.)*zk\.money\/pay\/([a-z0-9_-]+)\/?(?:#([A-Za-z0-9_-]+))?$/i,
    )
  if (!match) return null
  const tag = match[1].toLowerCase()
  return match[2] ? { tag, fragment: match[2] } : { tag }
}
