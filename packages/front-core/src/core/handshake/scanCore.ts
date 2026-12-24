import { toFailure, type ErrorCode } from "@obsidion/core/errors"
import type { Contact } from "../../engine/contacts/contacts"
import type { HandshakeInlinePacket } from "./handshakeInlineCodec"
import { parseConnectLink, parseUserTagFromQRPayload } from "./connectLink"

/** The connect format version this build reads. Coupled with the chain segment. */
export const CONNECT_FORMAT_VERSION = "1.0"

/**
 * Pure scanner-side core for the serverless QR / link contact handshake. The platform React hooks
 * wrap this with storage / router wiring; the parse→decode→add orchestration is unit-testable with
 * plain injected collaborators — the packet is decoded by an injected `decodeInline` (the codec
 * beside this module), no server fetch.
 *
 * The scanner is the SINGLE owner of a scan: it tries `parseConnectLink` FIRST
 * and only falls back to the legacy bare-tag `openTag` path when that returns
 * `null`. A `/connect#…` scan therefore never also fires the bare-tag add path
 * (no double-add / double-fire).
 */

/* -------------------------------------------------------------------------- */
/*  Result types                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The outcome the React layer renders + navigates on. Discriminated so the
 * caller can branch without inspecting strings.
 *
 *   • `not-a-connect`   — not a handshake link; the caller falls back to the
 *                       legacy bare-tag `openTag` path (or ignores it).
 *   • `self-scan`    — the scanned code is the user's own; ignored silently.
 *   • `handshake`    — resolved + sharer added; `navigateId` is the contact id
 *                       to open the chat for.
 *   • `handshake-pending` — resolved + pending handshake row stored, but no L2
 *                       address was available from the packet or registry yet.
 *   • `error`        — clean failure (malformed/tampered packet, unknown
 *                       version/kind, a tag the registry doesn't back or couldn't
 *                       read, a failed add); NO partial contact.
 */
export type QRHandshakeScanResult =
  | { kind: "not-a-connect"; bareTag: string | null }
  | { kind: "self-scan" }
  | { kind: "handshake"; contact: Contact; navigateId: string }
  | { kind: "handshake-pending"; contact: Contact }
  /** The scanned tag was not saved: `contact`, a stored row under another tag, matched the scan. */
  | { kind: "conflict"; contact: Contact }
  | { kind: "error"; code: ErrorCode }

/** Collaborators the pure scan core needs — injected so the flow is testable. */
export interface QRHandshakeScanDeps {
  /**
   * Decode the inline packet locally (no network). Throws fail-closed on a
   * malformed / tampered packet or an unknown format/chain/kind.
   */
  decodeInline: (packet: string) => HandshakeInlinePacket
  /** Add (or no-op-merge) the sharer as a contact. Returns the resulting contact. */
  mergeContact: (entry: Contact) => Promise<Contact>
  /** Own bootstrap owner (lowercased compare) for self-scan detection; may be undefined. */
  ownBootstrapOwner?: string
  /** Own L2 address (lowercased compare) for self-scan detection; may be undefined. */
  ownL2Address?: string
  /** Optional logger seam (defaults to console). */
  log?: (msg: string, ...args: unknown[]) => void
  /**
   * Authoritative registry read of the link's tag, and THROWS on a transient failure (5xx /
   * network), which refuses the scan. MUST hit the registry directly (not a local-contact cache) so
   * a previously-added malicious contact can't "confirm" itself. Optional: when absent the scan
   * behaves as before (no cross-check).
   */
  verifyTag?: (tag: string) => Promise<ConnectTagRecord>
}

/**
 * The registry's record of a connect's tag: `resolved` on the live rollup, `notFound` when nobody
 * registered it (the sharer is non-discoverable, which is fine), `staleRollup` when the record is on
 * another rollup.
 */
export type ConnectTagRecord =
  | { status: "resolved"; l2Address?: string; bootstrapOwner?: string }
  | { status: "notFound" }
  | { status: "staleRollup" }

/* -------------------------------------------------------------------------- */
/*  Version validation                                                        */
/* -------------------------------------------------------------------------- */

/**
 * The connect `version` is `{format}:{chain}` (e.g. `"1.0:testnet"`). We accept a
 * connect only when its FORMAT part matches the format this build mints
 * (`CONNECT_FORMAT_VERSION`). The chain part is intentionally NOT gated here —
 * cross-chain handling is a richer concern; an unknown FORMAT is the hard
 * reject the plan calls for (a foreign / future wire shape we can't parse).
 */
export function isSupportedConnectVersion(version: string): boolean {
  if (typeof version !== "string" || version.length === 0) return false
  const format = version.split(":")[0]
  return format === CONNECT_FORMAT_VERSION
}

/* -------------------------------------------------------------------------- */
/*  Self-scan detection                                                       */
/* -------------------------------------------------------------------------- */

function isSelfScan(payload: HandshakeInlinePacket, deps: QRHandshakeScanDeps): boolean {
  const owner = payload.bootstrapOwner?.toLowerCase()
  const l2 = payload.l2Address?.toLowerCase()
  if (deps.ownBootstrapOwner && owner && deps.ownBootstrapOwner.toLowerCase() === owner) return true
  if (deps.ownL2Address && l2 && deps.ownL2Address.toLowerCase() === l2) return true
  return false
}

/* -------------------------------------------------------------------------- */
/*  Contact construction                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Build the `Contact` entry for a scanned sharer. The packet's `tag` doubles as the display name
 * AND the L2 `tag` used to route payments / open the chat — without it the contact is invisible to
 * the payment directory and the contact-request rail. A tag-less packet (non-discoverable sharer)
 * falls back to the bootstrap owner as the display name and leaves `tag` unset.
 *
 * `address` is a real L2 address when one is known. If the packet omitted
 * `l2Address`, the caller may pass a registry-resolved L2 address. If neither
 * exists, the contact is stored as `pending-handshake`: its address is the
 * bootstrap owner, not a payment route.
 */
export function buildScannedContact(
  payload: HandshakeInlinePacket,
  verified = false,
  resolvedL2Address = payload.l2Address,
): Contact {
  // The codec already pins the tag to the registry charset, lowercase included.
  const tag = payload.tag
  const contact: Contact = {
    name: tag ?? payload.bootstrapOwner,
    address: resolvedL2Address ?? payload.bootstrapOwner,
    addressKind: (resolvedL2Address ? "aztec-l2" : "pending-handshake") as Contact["addressKind"],
    provenance: "qr-scan",
    verified,
  }
  if (tag) contact.tag = tag
  return contact
}

/* -------------------------------------------------------------------------- */
/*  Registry cross-check (source-of-truth verification)                       */
/* -------------------------------------------------------------------------- */

export type RegistryMatch = "match" | "mismatch" | "indeterminate"

/**
 * Compare a decrypted connect payload against the registry's record for the
 * link's tag:
 *   • `mismatch`      — a claimed address contradicts the registry → a spoof.
 *   • `match`         — at least one shared field agreed and none contradicted.
 *   • `indeterminate` — no overlapping comparable field (can't confirm, but
 *                       nothing was contradicted either).
 *
 * Both `l2Address` values are canonical (`AztecAddress.toString()`) and
 * both `bootstrapOwner` values are EVM addresses, so a lowercase compare is
 * sufficient — no `@aztec-labs/stdlib` runtime import needed here.
 */
export function matchesRegistry(
  payload: HandshakeInlinePacket,
  record: { l2Address?: string; bootstrapOwner?: string },
): RegistryMatch {
  const lc = (s: string) => s.toLowerCase()
  let compared = 0
  if (payload.l2Address && record.l2Address) {
    compared++
    if (lc(payload.l2Address) !== lc(record.l2Address)) return "mismatch"
  }
  if (payload.bootstrapOwner && record.bootstrapOwner) {
    compared++
    if (lc(payload.bootstrapOwner) !== lc(record.bootstrapOwner)) return "mismatch"
  }
  return compared > 0 ? "match" : "indeterminate"
}

/**
 * The id the payments tab navigates by (`openContactId`). For an L2 contact
 * the directory keys rows by `tag` when present, else by address — mirror that
 * here so a freshly-added sharer resolves on navigation.
 */
export function navigateIdFor(contact: Contact): string {
  return contact.tag ?? contact.address
}

/* -------------------------------------------------------------------------- */
/*  Preview half (decode + verify, no writes)                                 */
/* -------------------------------------------------------------------------- */

/** Everything the commit half needs, produced by a successful preview. */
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
  /** `detail`: what went wrong, for a report only. */
  | { kind: "error"; code: ErrorCode; detail?: string }

export interface QRHandshakePreviewDeps {
  decodeInline: QRHandshakeScanDeps["decodeInline"]
  verifyTag?: QRHandshakeScanDeps["verifyTag"]
  /**
   * Platform self-scan predicate — everything it compares (bootstrap owner, L2 address, tag)
   * is in the packet. Absent → no self-scan detection.
   */
  isSelfScan?: (packet: HandshakeInlinePacket) => boolean
  log?: QRHandshakeScanDeps["log"]
}

/**
 * The read-only half of a scan: parse → decode → kind/version check →
 * self-scan → registry cross-check → build the contact. No storage write:
 * web inserts a user confirmation between this and `commitQRHandshake`; `runQRHandshakeScan` composes both.
 *
 * Ordering is load-bearing:
 *   1. `parseConnectLink` FIRST — a non-connect payload returns `not-a-connect` and the
 *      caller falls back to the bare-tag path. A `/connect#…` link never reaches
 *      the bare-tag parser, so the two paths can't both fire for one scan.
 *   2. decode → kind-check → version-check → self-scan → registry cross-check.
 */
export async function previewQRHandshake(
  payload: string,
  deps: QRHandshakePreviewDeps,
): Promise<QRHandshakePreviewResult> {
  const log = deps.log ?? (() => {})

  const encoded = parseConnectLink(payload)
  if (!encoded) {
    // Not a handshake link — hand the scan to the legacy bare-tag path.
    return { kind: "not-a-connect", bareTag: parseUserTagFromQRPayload(payload) }
  }

  let resolved: HandshakeInlinePacket
  try {
    resolved = deps.decodeInline(encoded)
  } catch (err) {
    // Fail-closed: a malformed / tampered packet (or an unknown
    // format/chain/kind) surfaces as the opaque `connect.invalid`. No add.
    log("[useQRHandshakeScan] inline decode failed", err)
    return { kind: "error", code: "connect.invalid" }
  }

  // Only the handshake kind is handled today; a known-but-unsupported future
  // kind (payment-request / privacy) is rejected here. (The codec already
  // rejects an UNKNOWN kind int — this guards a kind the codec knows but the
  // scanner doesn't yet handle.)
  if (resolved.kind !== "handshake") {
    log("[useQRHandshakeScan] unsupported connect kind", resolved.kind)
    return { kind: "error", code: "connect.invalid" }
  }

  // Reject an unknown wire format (R2/R11) — no add.
  if (!isSupportedConnectVersion(resolved.version)) {
    log("[useQRHandshakeScan] rejecting unknown connect version", resolved.version)
    return { kind: "error", code: "connect.invalid" }
  }

  // Self-scan: scanning your own code adds nothing.
  if (deps.isSelfScan?.(resolved)) {
    log("[useQRHandshakeScan] ignoring self-scan")
    return { kind: "self-scan" }
  }

  // Cross-check the packet's tag against the registry (source of truth). A
  // discoverable tag whose claimed address(es) DON'T match is a spoof → reject.
  // So is a tag whose record is on another rollup: nothing on this one confirms
  // the packet's addresses, so a forged code could name anyone who hasn't
  // upgraded yet. A tag the registry doesn't know is non-discoverable → proceed
  // unverified. A failed read refuses, since it can't tell a spoof from the
  // tag's owner. Only runs when the packet carries a tag AND a verifier is wired.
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
          claimedBootstrapOwner: resolved.bootstrapOwner,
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

/* -------------------------------------------------------------------------- */
/*  Commit half (add)                                                         */
/* -------------------------------------------------------------------------- */

export type QRHandshakeCommitResult = Extract<
  QRHandshakeScanResult,
  { kind: "handshake" | "handshake-pending" | "conflict" | "error" }
>

export interface QRHandshakeCommitDeps {
  mergeContact: QRHandshakeScanDeps["mergeContact"]
  log?: QRHandshakeScanDeps["log"]
}

/** The write half: add the sharer. */
export async function commitQRHandshake(
  preview: QRHandshakePreview,
  deps: QRHandshakeCommitDeps,
): Promise<QRHandshakeCommitResult> {
  const log = deps.log ?? (() => {})
  const resolved = preview.packet

  // Add the sharer. If no L2 address is known yet, this creates a pending row:
  // the address is a bootstrap owner and must not be treated as payment
  // routing state.
  let contact: Contact
  try {
    contact = await deps.mergeContact(preview.contact)
  } catch (err) {
    // A failed add is the only thing that can leave nothing useful; surface
    // it as its own error so no half-state navigation happens.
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
    bootstrapOwner: resolved.bootstrapOwner,
    uuid: resolved.uuid,
  })

  if ((contact.addressKind as string | undefined) === "pending-handshake") {
    return { kind: "handshake-pending", contact }
  }
  return { kind: "handshake", contact, navigateId: navigateIdFor(contact) }
}

/* -------------------------------------------------------------------------- */
/*  Orchestration                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Drive one scanned payload to a terminal result: preview + commit in one shot.
 * Never throws — errors map to a
 * `{ kind: "error" }` result. The contact is added before the caller
 * navigates.
 */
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
