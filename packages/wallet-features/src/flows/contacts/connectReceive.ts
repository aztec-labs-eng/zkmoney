/**
 * /connect receive orchestration: the inbound `/connect#<packet>` fragment is stashed for the tab
 * at the app shell BEFORE any gate redirect can drop it, then replayed post-unlock
 * as a two-phase flow — `previewConnect` decodes and verifies only; the contact write and the
 * connect-back queue happen in `confirmConnect`, after the user's explicit confirmation (AE10).
 * The fragment is the whole identity: the sharer's tag is inside the packet, not the URL.
 */
import type { ErrorCode } from "@obsidion/core/errors"
import {
  HANDSHAKE_LINK_HOST,
  buildHandshakeLink,
  commitQRHandshake,
  navigateIdFor,
  previewQRHandshake,
  type ConnectTagRecord,
  type Contact,
  type HandshakeInlinePacket,
  type QRHandshakePreview,
} from "@obsidion/front-core/headless"
import type { ConnectStash } from "../../connectStash"

/**
 * Rebuild the canonical scan payload from the stash so the shared parser re-validates the packet
 * charset exactly as a scanned link is validated. The anchor origin is arbitrary here — the
 * parser reads no identity from the host — so this never has to match the minting origin.
 */
export function stashToPayload(stash: ConnectStash): string {
  return buildHandshakeLink(HANDSHAKE_LINK_HOST, stash.hash.slice(1))
}

/* ------------------------------ preview phase ------------------------------ */

export type ConnectPreview = QRHandshakePreview

export type ConnectPreviewResult =
  | { kind: "confirm"; preview: ConnectPreview }
  | { kind: "self-scan" }
  /** `detail`: what went wrong, for a report only. */
  | { kind: "error"; code: ErrorCode; detail?: string }

export interface ConnectPreviewDeps {
  decodeInline: (packet: string) => HandshakeInlinePacket
  /** scanCore's registry read of the packet's tag; throws on a transient failure. */
  verifyTag?: (tag: string) => Promise<ConnectTagRecord>
  ownTag?: string
  ownL2Address?: string
}

/**
 * Decode + verify only — front-core's `previewQRHandshake` with the web self-scan predicate (own
 * tag / L2 address) and `not-a-connect` collapsed to an invalid-link error (the web has no
 * bare-tag scan path to fall back to).
 */
export async function previewConnect(
  payload: string,
  deps: ConnectPreviewDeps,
): Promise<ConnectPreviewResult> {
  const result = await previewQRHandshake(payload, {
    decodeInline: deps.decodeInline,
    verifyTag: deps.verifyTag,
    isSelfScan: (packet) => {
      const ownL2 = deps.ownL2Address?.toLowerCase()
      const ownTag = deps.ownTag?.toLowerCase()
      return Boolean(
        (ownL2 && packet.l2Address?.toLowerCase() === ownL2) || (ownTag && packet.tag === ownTag),
      )
    },
  })
  if (result.kind === "not-a-connect") return { kind: "error", code: "connect.invalid" }
  if (result.kind === "preview") return { kind: "confirm", preview: result.preview }
  return result
}

/* ------------------------------ confirm phase ------------------------------ */

export type ConnectConfirmResult =
  | { kind: "added"; contact: Contact; navigateId: string; pending: boolean }
  /** Nothing was added: `contact`, a stored row under another tag, matched the scan. */
  | { kind: "conflict"; contact: Contact }
  | { kind: "error"; code: ErrorCode }

export interface ConnectConfirmDeps {
  addOrMergeContact: (entry: Contact) => Promise<Contact>
  /** Over the account's client. Absent in a session that runs no messaging: no connect-back goes. */
  sendConnectBack?: (
    peerXmtp: string,
    content: { version: number; uuid: string; tag?: string },
  ) => Promise<{ ok: boolean; reason?: string }>
  connectBackVersion: number
  /** Scanner's own tag, stamped onto the connect-back when valid. */
  ownTag?: string
}

/** Write side, run only on the user's explicit "Add contact". A failed send never blocks the add. */
export async function confirmConnect(
  preview: ConnectPreview,
  deps: ConnectConfirmDeps,
): Promise<ConnectConfirmResult> {
  const result = await commitQRHandshake(preview, {
    addOrMergeContact: deps.addOrMergeContact,
    connectBackVersion: deps.connectBackVersion,
    ownTag: deps.ownTag,
    sendConnectBack: deps.sendConnectBack,
    log: console.warn,
  })
  if (result.kind === "error" || result.kind === "conflict") return result
  return {
    kind: "added",
    contact: result.contact,
    navigateId: navigateIdFor(result.contact),
    pending: result.kind === "handshake-pending",
  }
}
