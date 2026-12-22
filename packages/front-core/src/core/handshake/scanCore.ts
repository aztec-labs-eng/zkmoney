import { bestEffort, toFailure, type ErrorCode } from "@obsidion/core/errors"
import type { Contact } from "../../engine/contacts/contacts"
import type { HandshakeInlinePacket } from "./handshakeInlineCodec"
import { parseConnectLink, parseUserTagFromQRPayload } from "./connectLink"
import { normalizeTag } from "../../utils/normalizeTag"

export const CONNECT_FORMAT_VERSION = "1.0"

export type ConnectBackWire = { version: number; uuid: string; tag?: string }

function connectBackContent(version: number, uuid: string, ownTag?: string): ConnectBackWire {
  const content: ConnectBackWire = { version, uuid }
  if (ownTag) {
    const tag = normalizeTag(ownTag)
    if (tag) content.tag = tag
  }
  return content
}

export type QRHandshakeScanResult =
  | { kind: "not-a-connect"; bareTag: string | null }
  | { kind: "self-scan" }
  | { kind: "handshake"; contact: Contact; navigateId: string }
  | { kind: "handshake-pending"; contact: Contact }
  | { kind: "conflict"; contact: Contact }
  | { kind: "error"; code: ErrorCode }

export interface QRHandshakeScanDeps {
  decodeInline: (packet: string) => HandshakeInlinePacket
  mergeContact: (entry: Contact) => Promise<Contact>
  sendConnectBack: (peerXmtp: string, content: ConnectBackWire) => Promise<unknown>
  connectBackVersion: number
  ownXmtpHandle?: string
  ownL2Address?: string
  ownTag?: string
  log?: (msg: string, ...args: unknown[]) => void
  verifyTag?: (tag: string) => Promise<ConnectTagRecord>
}

export type ConnectTagRecord =
  | { status: "resolved"; l2Address?: string; xmtpAddress?: string }
  | { status: "notFound" }
  | { status: "staleRollup" }

export function isSupportedConnectVersion(version: string): boolean {
  if (typeof version !== "string" || version.length === 0) return false
  const format = version.split(":")[0]
  return format === CONNECT_FORMAT_VERSION
}

function isSelfScan(payload: HandshakeInlinePacket, deps: QRHandshakeScanDeps): boolean {
  const handle = payload.xmtpHandle?.toLowerCase()
  const l2 = payload.l2Address?.toLowerCase()
  if (deps.ownXmtpHandle && handle && deps.ownXmtpHandle.toLowerCase() === handle) return true
  if (deps.ownL2Address && l2 && deps.ownL2Address.toLowerCase() === l2) return true
  return false
}

export function buildScannedContact(
  payload: HandshakeInlinePacket,
  verified = false,
  resolvedL2Address = payload.l2Address,
): Contact {
  const tag = payload.tag
  const contact: Contact = {
    name: tag ?? payload.xmtpHandle,
    address: resolvedL2Address ?? payload.xmtpHandle,
    addressKind: (resolvedL2Address ? "aztec-l2" : "pending-handshake") as Contact["addressKind"],
    provenance: "qr-scan",
    verified,
  }
  if (tag) contact.tag = tag
  return contact
}

export type RegistryMatch = "match" | "mismatch" | "indeterminate"

export function matchesRegistry(
  payload: HandshakeInlinePacket,
  record: { l2Address?: string; xmtpAddress?: string },
): RegistryMatch {
  const lc = (s: string) => s.toLowerCase()
  let compared = 0
  if (payload.l2Address && record.l2Address) {
    compared++
    if (lc(payload.l2Address) !== lc(record.l2Address)) return "mismatch"
  }
  if (payload.xmtpHandle && record.xmtpAddress) {
    compared++
    if (lc(payload.xmtpHandle) !== lc(record.xmtpAddress)) return "mismatch"
  }
  return compared > 0 ? "match" : "indeterminate"
}

export function navigateIdFor(contact: Contact): string {
  return contact.tag ?? contact.address
}

function isUndeliverable(res: unknown): boolean {
  return typeof res === "object" && res !== null && (res as { ok?: unknown }).ok === false
}

export interface QRHandshakePreview {
  contact: Contact
  packet: HandshakeInlinePacket
  verified: boolean
  pending: boolean
}

export type QRHandshakePreviewResult =
  | { kind: "not-a-connect"; bareTag: string | null }
  | { kind: "self-scan" }
  | { kind: "preview"; preview: QRHandshakePreview }
  | { kind: "error"; code: ErrorCode; detail?: string }

export interface QRHandshakePreviewDeps {
  decodeInline: QRHandshakeScanDeps["decodeInline"]
  verifyTag?: QRHandshakeScanDeps["verifyTag"]
  isSelfScan?: (packet: HandshakeInlinePacket) => boolean
  log?: QRHandshakeScanDeps["log"]
}

export async function previewQRHandshake(
  payload: string,
  deps: QRHandshakePreviewDeps,
): Promise<QRHandshakePreviewResult> {
  const log = deps.log ?? (() => {})

  const encoded = parseConnectLink(payload)
  if (!encoded) {
    return { kind: "not-a-connect", bareTag: parseUserTagFromQRPayload(payload) }
  }

  let resolved: HandshakeInlinePacket
  try {
    resolved = deps.decodeInline(encoded)
  } catch (err) {
    log("[useQRHandshakeScan] inline decode failed", err)
    return { kind: "error", code: "connect.invalid" }
  }

  if (resolved.kind !== "handshake") {
    log("[useQRHandshakeScan] unsupported connect kind", resolved.kind)
    return { kind: "error", code: "connect.invalid" }
  }

  if (!isSupportedConnectVersion(resolved.version)) {
    log("[useQRHandshakeScan] rejecting unknown connect version", resolved.version)
    return { kind: "error", code: "connect.invalid" }
  }

  if (deps.isSelfScan?.(resolved)) {
    log("[useQRHandshakeScan] ignoring self-scan")
    return { kind: "self-scan" }
  }

  let verified = false
  let resolvedL2Address = resolved.l2Address
  if (resolved.tag && deps.verifyTag) {
    let record: ConnectTagRecord
    try {
      record = await deps.verifyTag(resolved.tag)
    } catch (err) {
      log("[useQRHandshakeScan] registry read failed, refusing scan", err)
      return { kind: "error", code: "connect.unchecked", detail: toFailure(err).detail }
    }
    if (record.status === "staleRollup") {
      log("[useQRHandshakeScan] tag's record is on another rollup, rejecting scan", {
        tag: resolved.tag,
      })
      return { kind: "error", code: "connect.tagMismatch" }
    }
    if (record.status === "resolved") {
      const match = matchesRegistry(resolved, record)
      if (match === "mismatch") {
        log("[useQRHandshakeScan] registry mismatch — rejecting scan", {
          tag: resolved.tag,
          claimedXmtpHandle: resolved.xmtpHandle,
          claimedL2Address: resolved.l2Address,
        })
        return { kind: "error", code: "connect.tagMismatch" }
      }
      verified = match === "match"
      resolvedL2Address ??= record.l2Address
    }
  }

  const contact = buildScannedContact(resolved, verified, resolvedL2Address)
  return {
    kind: "preview",
    preview: {
      contact,
      packet: resolved,
      verified,
      pending: (contact.addressKind as string) === "pending-handshake",
    },
  }
}

export type QRHandshakeCommitResult = Extract<
  QRHandshakeScanResult,
  { kind: "handshake" | "handshake-pending" | "conflict" | "error" }
>

export interface QRHandshakeCommitDeps {
  mergeContact: QRHandshakeScanDeps["mergeContact"]
  connectBackVersion: number
  sendConnectBack?: QRHandshakeScanDeps["sendConnectBack"]
  log?: QRHandshakeScanDeps["log"]
  ownTag?: string
}

export async function commitQRHandshake(
  preview: QRHandshakePreview,
  deps: QRHandshakeCommitDeps,
): Promise<QRHandshakeCommitResult> {
  const log = deps.log ?? (() => {})
  const resolved = preview.packet

  let contact: Contact
  try {
    contact = await deps.mergeContact(preview.contact)
  } catch (err) {
    log("[useQRHandshakeScan] mergeContact failed", err)
    return { kind: "error", code: "contact.unsaved" }
  }

  const scannedTag = preview.contact.tag?.toLowerCase()
  if (scannedTag && contact.tag?.toLowerCase() !== scannedTag) {
    log("[useQRHandshakeScan] scanned tag not saved: a contact under another tag matched", {
      scannedTag,
      existingTag: contact.tag,
    })
    return { kind: "conflict", contact }
  }

  log("[useQRHandshakeScan] added contact from QR scan", {
    name: contact.name,
    tag: contact.tag,
    address: contact.address,
    addressKind: contact.addressKind,
    provenance: contact.provenance,
    verified: contact.verified,
    sharerXmtpHandle: resolved.xmtpHandle,
    uuid: resolved.uuid,
  })

  const content = connectBackContent(deps.connectBackVersion, resolved.uuid, deps.ownTag)
  const sent = deps.sendConnectBack?.(resolved.xmtpHandle, content)
  if (sent)
    void bestEffort(
      "messaging.failed",
      sent.then((res) => {
        if (isUndeliverable(res)) log("[useQRHandshakeScan] connect-back undeliverable", res)
      }),
    )

  if ((contact.addressKind as string | undefined) === "pending-handshake") {
    return { kind: "handshake-pending", contact }
  }
  return { kind: "handshake", contact, navigateId: navigateIdFor(contact) }
}

export async function runQRHandshakeScan(
  payload: string,
  deps: QRHandshakeScanDeps,
): Promise<QRHandshakeScanResult> {
  const previewed = await previewQRHandshake(payload, {
    decodeInline: deps.decodeInline,
    verifyTag: deps.verifyTag,
    isSelfScan: (packet) => isSelfScan(packet, deps),
    log: deps.log,
  })
  if (previewed.kind !== "preview") return previewed
  return commitQRHandshake(previewed.preview, deps)
}
