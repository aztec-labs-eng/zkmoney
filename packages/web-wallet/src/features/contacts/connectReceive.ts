/**
 * /connect receive orchestration (KTD-6): the inbound `{tag}.zk.money/connect#<packet>` link is
 * stashed to sessionStorage at the app shell BEFORE any gate redirect can drop the fragment, then
 * replayed post-unlock as a two-phase flow — `previewConnect` decodes and verifies only; the
 * contact write and the connect-back queue happen in `confirmConnect`, after the user's explicit
 * confirmation (AE10). The pre-redirect source tag rides in the stash (`?tag=` from the gateway
 * forward, or the original `{tag}.zk.money` href) — never the wallet's own origin (KTD-11).
 */
import {
  ERR_INVALID,
  HANDSHAKE_LINK_HOST,
  buildHandshakeLink,
  commitQRHandshake,
  navigateIdFor,
  parseConnectLink,
  previewQRHandshake,
  type Contact,
  type HandshakeInlinePacket,
  type QRHandshakePreview,
} from "@obsidion/front-core"

export const CONNECT_STASH_KEY = "obsidion.pending-connect"

export interface ConnectStash {
  /** Raw `location.hash` (leading `#` included) — the packet fragment. */
  hash: string
  /** Pre-redirect source tag; absent for the name-less / unverified form. */
  tag?: string
  ts: number
}

/** sessionStorage-shaped seam. */
interface StringStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

interface ConnectLocation {
  pathname: string
  search: string
  hash: string
  href: string
}

/**
 * Stash an inbound /connect fragment. The source tag comes from the gateway's `?tag=` forward, or
 * (dev / direct open) from the original href when it is a `{tag}.zk.money` connect link — the
 * shared parser's `zk.money` anchor means the wallet's own origin can never yield a tag.
 */
export function captureConnectStash(
  loc: ConnectLocation,
  store: StringStore,
  now: () => number = Date.now,
): boolean {
  if (loc.pathname !== "/connect" || loc.hash.length < 2) return false
  const tag =
    new URLSearchParams(loc.search).get("tag")?.toLowerCase() ??
    parseConnectLink(loc.href)?.name?.toLowerCase()
  const stash: ConnectStash = { hash: loc.hash, ts: now() }
  if (tag) stash.tag = tag
  store.setItem(CONNECT_STASH_KEY, JSON.stringify(stash))
  return true
}

export function hasConnectStash(store: StringStore = sessionStorage): boolean {
  return store.getItem(CONNECT_STASH_KEY) !== null
}

/** Consume-once read: the stash is deleted before it is returned, so a re-render can't replay it. */
export function takeConnectStash(store: StringStore = sessionStorage): ConnectStash | null {
  const raw = store.getItem(CONNECT_STASH_KEY)
  if (raw === null) return null
  store.removeItem(CONNECT_STASH_KEY)
  try {
    const parsed = JSON.parse(raw) as ConnectStash
    return typeof parsed.hash === "string" && parsed.hash.startsWith("#") ? parsed : null
  } catch {
    return null
  }
}

/**
 * Rebuild the canonical scan payload from the stash so the shared parser re-validates the tag and
 * packet charset exactly as mobile validates a scanned link. A hostile `?tag=` fails the parse.
 */
export function stashToPayload(stash: ConnectStash): string {
  return buildHandshakeLink(HANDSHAKE_LINK_HOST, stash.tag, stash.hash.slice(1))
}

/** Browser entry for App: stash, then drop the fragment from the URL (the packet lives in the stash). */
export function stashInboundConnect(): void {
  if (captureConnectStash(window.location, window.sessionStorage)) {
    history.replaceState(null, "", window.location.pathname + window.location.search)
  }
}

/* ------------------------------ preview phase ------------------------------ */

export type ConnectPreview = QRHandshakePreview

export type ConnectPreviewResult =
  | { kind: "confirm"; preview: ConnectPreview }
  | { kind: "self-scan" }
  | { kind: "error"; message: string }

export interface ConnectPreviewDeps {
  decodeInline: (packet: string) => HandshakeInlinePacket
  /** scanCore's registry cross-check contract: record | null (non-discoverable) | throws (transient). */
  verifyTag?: (tag: string) => Promise<{ l2Address?: string; xmtpAddress?: string } | null>
  ownTag?: string
  ownL2Address?: string
  log?: (msg: string, ...args: unknown[]) => void
}

/**
 * Decode + verify only — front-core's `previewQRHandshake` with the web self-scan predicate (own
 * tag / L2 address; the web has no XMTP handle at preview time) and `not-a-connect` collapsed to
 * an invalid-link error (the web has no bare-tag scan path to fall back to).
 */
export async function previewConnect(
  payload: string,
  deps: ConnectPreviewDeps,
): Promise<ConnectPreviewResult> {
  const result = await previewQRHandshake(payload, {
    decodeInline: deps.decodeInline,
    verifyTag: deps.verifyTag,
    log: deps.log,
    isSelfScan: (packet, linkName) => {
      const ownL2 = deps.ownL2Address?.toLowerCase()
      const ownTag = deps.ownTag?.toLowerCase()
      return Boolean(
        (ownL2 && packet.l2Address?.toLowerCase() === ownL2) ||
          (ownTag && linkName?.toLowerCase() === ownTag),
      )
    },
  })
  if (result.kind === "not-a-connect") return { kind: "error", message: ERR_INVALID }
  if (result.kind === "preview") return { kind: "confirm", preview: result.preview }
  return result
}

/* ------------------------------ confirm phase ------------------------------ */

export type ConnectConfirmResult =
  | { kind: "added"; contact: Contact; navigateId: string; pending: boolean }
  | { kind: "error"; message: string }

export interface ConnectConfirmDeps {
  addOrMergeContact: (entry: Contact) => Promise<Contact>
  /** Persist the connect-back for the U9 XMTP flusher — the web has no client yet, so every confirm queues. */
  queueConnectBack: (entry: {
    uuid: string
    peerXmtp: string
    content: { version: number; uuid: string }
  }) => Promise<void>
  connectBackVersion: number
  log?: (msg: string, ...args: unknown[]) => void
}

/** Write side, run only on the user's explicit "Add contact". Queue failure never blocks the add. */
export async function confirmConnect(
  preview: ConnectPreview,
  deps: ConnectConfirmDeps,
): Promise<ConnectConfirmResult> {
  // No `sendConnectBack` → front-core's commit enqueues every connect-back for the U9 flusher.
  const result = await commitQRHandshake(preview, {
    addOrMergeContact: deps.addOrMergeContact,
    connectBackVersion: deps.connectBackVersion,
    enqueueFailedConnectBack: (entry) =>
      deps.queueConnectBack({ uuid: entry.content.uuid, ...entry }),
    log: deps.log,
  })
  if (result.kind === "error") return result
  return {
    kind: "added",
    contact: result.contact,
    navigateId: navigateIdFor(result.contact),
    pending: result.kind === "handshake-pending",
  }
}

/**
 * /connect receive orchestration: the inbound `{tag}.zk.money/connect#<packet>` link is
 * stashed to sessionStorage at the app shell BEFORE any gate redirect can drop the fragment, then
 * replayed post-unlock as a two-phase flow — `previewConnect` decodes and verifies only; the
 * contact write and the connect-back queue happen in `confirmConnect`, after the user's explicit
 * confirmation (AE10). The pre-redirect source tag rides in the stash (`?tag=` from the gateway
 * forward, or the original `{tag}.zk.money` href) — never the wallet's own origin.
 */
import {
  ERR_INVALID,
  HANDSHAKE_LINK_HOST,
  buildHandshakeLink,
  commitQRHandshake,
  navigateIdFor,
  parseConnectLink,
  previewQRHandshake,
  type Contact,
  type HandshakeInlinePacket,
  type QRHandshakePreview,
} from "@obsidion/front-core"

export const CONNECT_STASH_KEY = "obsidion.pending-connect"

export interface ConnectStash {
  /** Raw `location.hash` (leading `#` included) — the packet fragment. */
  hash: string
  /** Pre-redirect source tag; absent for the name-less / unverified form. */
  tag?: string
  ts: number
}

/** sessionStorage-shaped seam. */
interface StringStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

interface ConnectLocation {
  pathname: string
  search: string
  hash: string
  href: string
}

/**
 * Stash an inbound /connect fragment. The source tag comes from the gateway's `?tag=` forward, or
 * (dev / direct open) from the original href when it is a `{tag}.zk.money` connect link — the
 * shared parser's `zk.money` anchor means the wallet's own origin can never yield a tag.
 */
export function captureConnectStash(
  loc: ConnectLocation,
  store: StringStore,
  now: () => number = Date.now,
): boolean {
  if (loc.pathname !== "/connect" || loc.hash.length < 2) return false
  const tag =
    new URLSearchParams(loc.search).get("tag")?.toLowerCase() ??
    parseConnectLink(loc.href)?.name?.toLowerCase()
  const stash: ConnectStash = { hash: loc.hash, ts: now() }
  if (tag) stash.tag = tag
  store.setItem(CONNECT_STASH_KEY, JSON.stringify(stash))
  return true
}

export function hasConnectStash(store: StringStore = sessionStorage): boolean {
  return store.getItem(CONNECT_STASH_KEY) !== null
}

/** Consume-once read: the stash is deleted before it is returned, so a re-render can't replay it. */
export function takeConnectStash(store: StringStore = sessionStorage): ConnectStash | null {
  const raw = store.getItem(CONNECT_STASH_KEY)
  if (raw === null) return null
  store.removeItem(CONNECT_STASH_KEY)
  try {
    const parsed = JSON.parse(raw) as ConnectStash
    return typeof parsed.hash === "string" && parsed.hash.startsWith("#") ? parsed : null
  } catch {
    return null
  }
}

/**
 * Rebuild the canonical scan payload from the stash so the shared parser re-validates the tag and
 * packet charset exactly as mobile validates a scanned link. A hostile `?tag=` fails the parse.
 */
export function stashToPayload(stash: ConnectStash): string {
  return buildHandshakeLink(HANDSHAKE_LINK_HOST, stash.tag, stash.hash.slice(1))
}

/** Browser entry for App: stash, then drop the fragment from the URL (the packet lives in the stash). */
export function stashInboundConnect(): void {
  if (captureConnectStash(window.location, window.sessionStorage)) {
    history.replaceState(null, "", window.location.pathname + window.location.search)
  }
}

/* ------------------------------ preview phase ------------------------------ */

export type ConnectPreview = QRHandshakePreview

export type ConnectPreviewResult =
  | { kind: "confirm"; preview: ConnectPreview }
  | { kind: "self-scan" }
  | { kind: "error"; message: string }

export interface ConnectPreviewDeps {
  decodeInline: (packet: string) => HandshakeInlinePacket
  /** scanCore's registry cross-check contract: record | null (non-discoverable) | throws (transient). */
  verifyTag?: (tag: string) => Promise<{ l2Address?: string; xmtpAddress?: string } | null>
  ownTag?: string
  ownL2Address?: string
  log?: (msg: string, ...args: unknown[]) => void
}

/**
 * Decode + verify only — front-core's `previewQRHandshake` with the web self-scan predicate (own
 * tag / L2 address; the web has no XMTP handle at preview time) and `not-a-connect` collapsed to
 * an invalid-link error (the web has no bare-tag scan path to fall back to).
 */
export async function previewConnect(
  payload: string,
  deps: ConnectPreviewDeps,
): Promise<ConnectPreviewResult> {
  const result = await previewQRHandshake(payload, {
    decodeInline: deps.decodeInline,
    verifyTag: deps.verifyTag,
    log: deps.log,
    isSelfScan: (packet, linkName) => {
      const ownL2 = deps.ownL2Address?.toLowerCase()
      const ownTag = deps.ownTag?.toLowerCase()
      return Boolean(
        (ownL2 && packet.l2Address?.toLowerCase() === ownL2) ||
          (ownTag && linkName?.toLowerCase() === ownTag),
      )
    },
  })
  if (result.kind === "not-a-connect") return { kind: "error", message: ERR_INVALID }
  if (result.kind === "preview") return { kind: "confirm", preview: result.preview }
  return result
}

/* ------------------------------ confirm phase ------------------------------ */

export type ConnectConfirmResult =
  | { kind: "added"; contact: Contact; navigateId: string; pending: boolean }
  | { kind: "error"; message: string }

export interface ConnectConfirmDeps {
  addOrMergeContact: (entry: Contact) => Promise<Contact>
  /** Persist the connect-back for the U9 XMTP flusher — the web has no client yet, so every confirm queues. */
  queueConnectBack: (entry: {
    uuid: string
    peerXmtp: string
    content: { version: number; uuid: string }
  }) => Promise<void>
  connectBackVersion: number
  log?: (msg: string, ...args: unknown[]) => void
}

/** Write side, run only on the user's explicit "Add contact". Queue failure never blocks the add. */
export async function confirmConnect(
  preview: ConnectPreview,
  deps: ConnectConfirmDeps,
): Promise<ConnectConfirmResult> {
  // No `sendConnectBack` → front-core's commit enqueues every connect-back for the U9 flusher.
  const result = await commitQRHandshake(preview, {
    addOrMergeContact: deps.addOrMergeContact,
    connectBackVersion: deps.connectBackVersion,
    enqueueFailedConnectBack: (entry) =>
      deps.queueConnectBack({ uuid: entry.content.uuid, ...entry }),
    log: deps.log,
  })
  if (result.kind === "error") return result
  return {
    kind: "added",
    contact: result.contact,
    navigateId: navigateIdFor(result.contact),
    pending: result.kind === "handshake-pending",
  }
}
