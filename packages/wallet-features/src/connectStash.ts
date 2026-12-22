import type { TabStash } from "@obsidion/front-core/headless"

export const CONNECT_STASH_KEY = "obsidion.pending-connect"

export interface ConnectStash {
  hash: string
}

interface ConnectLocation {
  pathname: string
  hash: string
}

export function captureConnectStash(loc: ConnectLocation, stash: TabStash): boolean {
  if (loc.pathname !== "/connect" || loc.hash.length < 2) return false
  const packet: ConnectStash = { hash: loc.hash }
  stash.set(CONNECT_STASH_KEY, JSON.stringify(packet))
  return true
}

export function hasConnectStash(stash: TabStash): boolean {
  return stash.get(CONNECT_STASH_KEY) !== null
}

export function takeConnectStash(stash: TabStash): ConnectStash | null {
  const raw = stash.get(CONNECT_STASH_KEY)
  if (raw === null) return null
  stash.remove(CONNECT_STASH_KEY)
  try {
    const parsed = JSON.parse(raw) as ConnectStash
    return typeof parsed.hash === "string" && parsed.hash.startsWith("#") ? parsed : null
  } catch {
    return null
  }
}

export function stashInboundConnect(
  loc: ConnectLocation & { search: string },
  history: { replaceState(data: null, unused: string, url: string): void },
  stash: TabStash,
): void {
  if (captureConnectStash(loc, stash)) {
    history.replaceState(null, "", loc.pathname + loc.search)
  }
}
