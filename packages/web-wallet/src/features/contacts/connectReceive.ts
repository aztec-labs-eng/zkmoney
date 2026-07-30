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
  ERR_TAG_MISMATCH,
  HANDSHAKE_LINK_HOST,
  buildHandshakeLink,
  buildScannedContact,
  isSupportedConnectVersion,
  matchesRegistry,
  navigateIdFor,
  parseConnectLink,
  type Contact,
  type HandshakeInlinePacket,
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

export interface ConnectPreview {
  contact: Contact
  packet: HandshakeInlinePacket
  verified: boolean
  pending: boolean
}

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
 * Decode + verify only — the read-side half of front-core's `runQRHandshakeScan`, split out because
 * the web flow inserts a user confirmation between verify and write. Same checks, same error copy.
 */
export async function previewConnect(
  payload: string,
  deps: ConnectPreviewDeps,
): Promise<ConnectPreviewResult> {
  const log = deps.log ?? (() => {})

  const connect = parseConnectLink(payload)
  if (!connect) return { kind: "error", message: ERR_INVALID }

  let resolved: HandshakeInlinePacket
  try {
    resolved = deps.decodeInline(connect.packet)
  } catch (err) {
    log("[connectReceive] inline decode failed", err)
    return { kind: "error", message: ERR_INVALID }
  }

  if (resolved.kind !== "handshake" || !isSupportedConnectVersion(resolved.version)) {
    return { kind: "error", message: ERR_INVALID }
  }

  const ownL2 = deps.ownL2Address?.toLowerCase()
  const ownTag = deps.ownTag?.toLowerCase()
  if (
    (ownL2 && resolved.l2Address?.toLowerCase() === ownL2) ||
    (ownTag && connect.name?.toLowerCase() === ownTag)
  ) {
    return { kind: "self-scan" }
  }

  // Registry cross-check: a discoverable tag whose claimed addresses contradict the registry is a
  // spoof → reject. Unregistered tag or a transient registry failure → proceed unverified.
  let verified = false
  let resolvedL2Address = resolved.l2Address
  if (connect.name && deps.verifyTag) {
    let record: { l2Address?: string; xmtpAddress?: string } | null = null
    try {
      record = await deps.verifyTag(connect.name)
    } catch (err) {
      log("[connectReceive] tag verify unavailable — proceeding unverified", err)
    }
    if (record) {
      const match = matchesRegistry(resolved, record)
      if (match === "mismatch") return { kind: "error", message: ERR_TAG_MISMATCH }
      verified = match === "match"
      resolvedL2Address ??= record.l2Address
    }
  }

  const contact = buildScannedContact(resolved, connect.name, verified, resolvedL2Address)
  return {
    kind: "confirm",
    preview: {
      contact,
      packet: resolved,
      verified,
      pending: contact.addressKind === "pending-handshake",
    },
  }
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
  const log = deps.log ?? (() => {})

  let contact: Contact
  try {
    contact = await deps.addOrMergeContact(preview.contact)
  } catch (err) {
    log("[connectReceive] addOrMergeContact failed", err)
    return { kind: "error", message: ERR_INVALID }
  }

  const uuid = preview.packet.uuid
  try {
    await deps.queueConnectBack({
      uuid,
      peerXmtp: preview.packet.xmtpHandle,
      content: { version: deps.connectBackVersion, uuid },
    })
  } catch (err) {
    log("[connectReceive] connect-back queue failed (dropped)", err)
  }

  return {
    kind: "added",
    contact,
    navigateId: navigateIdFor(contact),
    pending: contact.addressKind === "pending-handshake",
  }
}
