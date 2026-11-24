/**
 * The tab's stash of an inbound `/connect#<packet>` fragment: App stashes it at the shell BEFORE any
 * gate redirect can drop it, and contacts' /connect flow takes it once the wallet unlocks. Any
 * screen that must keep a pending connect asks here.
 */
import type { TabStash } from "@obsidion/front-core/headless"

export const CONNECT_STASH_KEY = "obsidion.pending-connect"

export interface ConnectStash {
  /** Raw `location.hash` (leading `#` included) — the packet fragment. */
  hash: string
}

interface ConnectLocation {
  pathname: string
  hash: string
}

/** Stash an inbound /connect fragment. Nothing outside the fragment is read — the URL has no identity. */
export function captureConnectStash(loc: ConnectLocation, stash: TabStash): boolean {
  if (loc.pathname !== "/connect" || loc.hash.length < 2) return false
  const packet: ConnectStash = { hash: loc.hash }
  stash.set(CONNECT_STASH_KEY, JSON.stringify(packet))
  return true
}

export function hasConnectStash(stash: TabStash): boolean {
  return stash.get(CONNECT_STASH_KEY) !== null
}

/** Consume-once read: the stash is deleted before it is returned, so a re-render can't replay it. */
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

/**
 * Browser entry for App: stash `loc`'s fragment, then drop it from the URL through `history` (the
 * packet lives in the stash).
 */
export function stashInboundConnect(
  loc: ConnectLocation & { search: string },
  history: { replaceState(data: null, unused: string, url: string): void },
  stash: TabStash,
): void {
  if (captureConnectStash(loc, stash)) {
    history.replaceState(null, "", loc.pathname + loc.search)
  }
}
