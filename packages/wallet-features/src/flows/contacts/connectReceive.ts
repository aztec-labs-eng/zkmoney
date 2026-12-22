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

export function stashToPayload(stash: ConnectStash): string {
  return buildHandshakeLink(HANDSHAKE_LINK_HOST, stash.hash.slice(1))
}

export type ConnectPreview = QRHandshakePreview

export type ConnectPreviewResult =
  | { kind: "confirm"; preview: ConnectPreview }
  | { kind: "self-scan" }
  | { kind: "error"; code: ErrorCode; detail?: string }

export interface ConnectPreviewDeps {
  decodeInline: (packet: string) => HandshakeInlinePacket
  verifyTag?: (tag: string) => Promise<ConnectTagRecord>
  ownTag?: string
  ownL2Address?: string
}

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

export type ConnectConfirmResult =
  | { kind: "added"; contact: Contact; navigateId: string; pending: boolean }
  | { kind: "conflict"; contact: Contact }
  | { kind: "error"; code: ErrorCode }

export interface ConnectConfirmDeps {
  mergeContact: (entry: Contact) => Promise<Contact>
  sendConnectBack?: (
    peerXmtp: string,
    content: { version: number; uuid: string; tag?: string },
  ) => Promise<{ ok: boolean; reason?: string }>
  connectBackVersion: number
  ownTag?: string
}

export async function confirmConnect(
  preview: ConnectPreview,
  deps: ConnectConfirmDeps,
): Promise<ConnectConfirmResult> {
  const result = await commitQRHandshake(preview, {
    mergeContact: deps.mergeContact,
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
