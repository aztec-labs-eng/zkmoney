import type { Contact } from "@obsidion/front-core"
import type { HandshakeConnectPayload } from "@obsidion/sdk"
import { parseConnectLink, parseUserTagFromQRPayload } from "../utils/qrPayload"
import { CONNECT_FORMAT_VERSION } from "./useQRHandshakeShare.core"

/**
 * Pure scanner-side core for the QR / link contact handshake.
 *
 * Split out from the React `useQRHandshakeScan` hook so the
 * parse→resolve→add→connect-back orchestration is unit-testable without the
 * native crypto / storage / XMTP / expo-router import chain. This module
 * imports only TYPES from the workspace packages plus the two leaf qrPayload
 * parsers.
 *
 * The scanner is the SINGLE owner of a scan: it tries `parseConnectLink` FIRST
 * and only falls back to the legacy bare-tag `openTag` path when that returns
 * `null`. A `/connect#…` scan therefore never also fires the bare-tag add path
 * (no double-add / double-fire).
 */

/* -------------------------------------------------------------------------- */
/*  Error copy (distinct, user-facing)                                        */
/* -------------------------------------------------------------------------- */

/**
 * 404 / revoked (single-use code already redeemed). The U1 backend returns
 * `404` for BOTH a deleted (redeemed) connect and a TTL-expired one, so the
 * service can't tell them apart on the wire — the only signal is HTTP 404.
 * We therefore map a fetch 404 to the "already used" copy (the common case
 * for single-use codes); a genuine TTL-expiry surfaces the same message. This
 * is an accepted limitation of the indistinguishable-404 backend contract,
 * not an invented signal.
 */
export const ERR_CODE_USED = "This code has already been used"
/** TTL-expired. Reserved for when the backend can distinguish expiry (it can't today). */
export const ERR_CODE_EXPIRED = "This code has expired — ask for a new one"
/** Decrypt / parse / MAC failure / unknown version → opaque "invalid". */
export const ERR_INVALID = "Invalid QR code"
/**
 * The link's tag IS registered, but the connect's claimed address(es) don't
 * match the registry (source of truth) — a spoof/forgery. We reject hard (no
 * contact, no connect-back). A tag the registry doesn't know is NOT a mismatch
 * (that's a non-discoverable user — allowed through unverified).
 */
export const ERR_TAG_MISMATCH = "Couldn't verify this code — it may be unsafe"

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
 *                       to open the chat for. `connectBack` was kicked off
 *                       fire-and-forget (its result does not gate this status).
 *   • `error`        — clean failure (404/expired/decrypt/unknown-version);
 *                       NO partial contact was added and NO connect-back fired.
 */
export type QRHandshakeScanResult =
  | { kind: "not-a-connect"; bareTag: string | null }
  | { kind: "self-scan" }
  | { kind: "handshake"; contact: Contact; navigateId: string }
  | { kind: "error"; message: string }

/** Collaborators the pure scan core needs — injected so the flow is testable. */
export interface QRHandshakeScanDeps {
  /** Fetch + decrypt the connect. Throws cleanly on 404/expired/tampered/wrong-key. */
  resolve: (handle: string, key: string) => Promise<HandshakeConnectPayload>
  /** Add (or no-op-merge) the sharer as a contact. Returns the resulting contact. */
  addOrMergeContact: (entry: Contact) => Promise<Contact>
  /**
   * Send the connect-back to the sharer. Fire-and-forget: the scan succeeds
   * even when this rejects or reports `recipient-not-reachable`.
   */
  sendConnectBack: (
    peerXmtp: string,
    content: { version: number; uuid: string },
  ) => Promise<unknown>
  /** Connect-back wire schema version (sdk `CONNECT_BACK_VERSION`). */
  connectBackVersion: number
  /** Own XMTP handle (lowercased compare) for self-scan detection; may be undefined. */
  ownXmtpHandle?: string
  /** Own L2 address (lowercased compare) for self-scan detection; may be undefined. */
  ownL2Address?: string
  /** Optional logger seam (defaults to console). */
  log?: (msg: string, ...args: unknown[]) => void
  /**
   * Authoritative registry forward-resolve for the link's tag. Resolves to the
   * tag's registered identity, `null` when the tag isn't registered (404 /
   * retired → the user is non-discoverable, which is fine), and THROWS on a
   * transient failure (5xx / network) so the caller can fail open. MUST hit the
   * registry directly (not a local-contact cache) so a previously-added
   * malicious contact can't "confirm" itself. Optional: when absent the scan
   * behaves as before (no cross-check).
   */
  verifyTag?: (tag: string) => Promise<{ l2Address?: string; xmtpAddress?: string } | null>
}

/* -------------------------------------------------------------------------- */
/*  Version validation (R2 / R11)                                             */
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

function isSelfScan(payload: HandshakeConnectPayload, deps: QRHandshakeScanDeps): boolean {
  const handle = payload.xmtpHandle?.toLowerCase()
  const l2 = payload.l2Address?.toLowerCase()
  if (deps.ownXmtpHandle && handle && deps.ownXmtpHandle.toLowerCase() === handle) return true
  if (deps.ownL2Address && l2 && deps.ownL2Address.toLowerCase() === l2) return true
  return false
}

/* -------------------------------------------------------------------------- */
/*  Contact construction                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Build the `Contact` entry for a scanned sharer. The link `name` is the
 * sharer's tag (we mint `{name}.zk.money/connect#…` from the owner's tag in Unit
 * 7), so it doubles as the display name AND the L2 `tag` used to route
 * payments / open the chat. When the link is name-less (v5 forward-compat) we
 * fall back to the handle as the display name and leave `tag` unset.
 *
 * `address` prefers the connect's `l2Address`; absent that we fall back to the
 * `xmtpHandle` so the contact still persists (an address is required by the
 * `Contact` shape). `provenance: "qr-scan"` tags how it entered the book.
 */
export function buildScannedContact(
  payload: HandshakeConnectPayload,
  linkName: string | undefined,
  verified = false,
): Contact {
  const tag = linkName?.toLowerCase()
  const address = payload.l2Address ?? payload.xmtpHandle
  const contact: Contact = {
    name: tag ?? payload.xmtpHandle,
    address,
    addressKind: "aztec-l2",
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
 * `xmtpHandle`/`xmtpAddress` are EVM addresses, so a lowercase compare is
 * sufficient — no `@aztec/stdlib` runtime import needed here.
 */
export function matchesRegistry(
  payload: HandshakeConnectPayload,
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

/**
 * The id the payments tab navigates by (`openContactId`). For an L2 contact
 * the directory keys rows by `tag` when present, else by address — mirror that
 * here so a freshly-added sharer resolves on navigation.
 */
export function navigateIdFor(contact: Contact): string {
  return contact.tag ?? contact.address
}

/* -------------------------------------------------------------------------- */
/*  Orchestration                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Drive one scanned payload to a terminal result. Pure orchestration over the
 * injected collaborators — no React, no singletons, never throws (errors are
 * mapped to a `{ kind: "error" }` result).
 *
 * Ordering is load-bearing:
 *   1. `parseConnectLink` FIRST — a non-connect payload returns `not-a-connect` and the
 *      caller falls back to the bare-tag path. A `/connect#…` link never reaches
 *      the bare-tag parser, so the two paths can't both fire for one scan.
 *   2. resolve → version-check → self-scan → add (ALL must complete before the
 *      caller navigates; the contact isn't added otherwise).
 *   3. connect-back is kicked off fire-and-forget and does NOT gate the result.
 */
export async function runQRHandshakeScan(
  payload: string,
  deps: QRHandshakeScanDeps,
): Promise<QRHandshakeScanResult> {
  const log = deps.log ?? (() => {})

  const connect = parseConnectLink(payload)
  if (!connect) {
    // Not a handshake link — hand the scan to the legacy bare-tag path.
    return { kind: "not-a-connect", bareTag: parseUserTagFromQRPayload(payload) }
  }

  let resolved: HandshakeConnectPayload
  try {
    resolved = await deps.resolve(connect.handle, connect.key)
  } catch (err) {
    return { kind: "error", message: mapResolveError(err) }
  }

  // Reject an unknown wire format (R2/R11) — no add, no connect-back.
  if (!isSupportedConnectVersion(resolved.version)) {
    log("[useQRHandshakeScan] rejecting unknown connect version", resolved.version)
    return { kind: "error", message: ERR_INVALID }
  }

  // Self-scan: scanning your own code adds nothing and connects back to nobody.
  if (isSelfScan(resolved, deps)) {
    log("[useQRHandshakeScan] ignoring self-scan")
    return { kind: "self-scan" }
  }

  // Cross-check the link's tag against the registry (source of truth). A
  // discoverable tag whose claimed address(es) DON'T match is a spoof → reject.
  // A tag the registry doesn't know (`null`) is non-discoverable → proceed
  // unverified. A transient registry failure FAILS OPEN (proceed unverified) —
  // the gateway is off the handshake critical path by design. Only runs when
  // the link carries a tag AND a verifier is wired.
  let verified = false
  if (connect.name && deps.verifyTag) {
    let record: { l2Address?: string; xmtpAddress?: string } | null = null
    try {
      record = await deps.verifyTag(connect.name)
    } catch (err) {
      log("[useQRHandshakeScan] tag verify unavailable — proceeding unverified", err)
      record = null
    }
    if (record) {
      const match = matchesRegistry(resolved, record)
      if (match === "mismatch") {
        log("[useQRHandshakeScan] registry mismatch — rejecting scan", {
          tag: connect.name,
          claimedXmtpHandle: resolved.xmtpHandle,
          claimedL2Address: resolved.l2Address,
        })
        return { kind: "error", message: ERR_TAG_MISMATCH }
      }
      verified = match === "match"
    }
  }

  // Add the sharer (blocking — the contact must exist before we navigate).
  let contact: Contact
  try {
    contact = await deps.addOrMergeContact(buildScannedContact(resolved, connect.name, verified))
  } catch (err) {
    // A failed add is the only thing that can leave nothing useful; surface
    // it as a generic error so no half-state navigation happens.
    log("[useQRHandshakeScan] addOrMergeContact failed", err)
    return { kind: "error", message: ERR_INVALID }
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

  // Connect-back is fire-and-forget — a `recipient-not-reachable` (or any
  // rejection) must NOT error the flow or block navigation.
  void deps
    .sendConnectBack(resolved.xmtpHandle, {
      version: deps.connectBackVersion,
      uuid: resolved.uuid,
    })
    .catch((err) => log("[useQRHandshakeScan] sendConnectBack failed (ignored)", err))

  return { kind: "handshake", contact, navigateId: navigateIdFor(contact) }
}

/* -------------------------------------------------------------------------- */
/*  Synchronous re-entrancy guard                                             */
/* -------------------------------------------------------------------------- */

/** A 1-cell mutable holder (a `useRef`-like seam, but plain so it's testable). */
export interface ReentrancyGuard {
  inFlight: boolean
}

/** The result a re-entrant (already-in-flight) `scan` returns. */
export const ERR_SCAN_IN_FLIGHT = "Already processing a scan"

/**
 * Run `body` under a SYNCHRONOUS in-flight guard. A native camera can fire
 * `onScanResult` twice in the same event-loop turn (before any `busy`
 * re-render lands), so the gate must flip BEFORE the first `await` — async
 * state can't catch the second call. The guard flips synchronously here and
 * resets in `finally`; a second call while the first is in flight returns the
 * `error` short-circuit without running `body` (no double add / connect-back).
 *
 * Pulled out of the React hook as a pure helper so the same-tick double-fire
 * guarantee is unit-testable without the expo-router / XMTP / native-crypto
 * import chain the full hook drags in.
 */
export async function withReentrancyGuard(
  guard: ReentrancyGuard,
  body: () => Promise<QRHandshakeScanResult>,
): Promise<QRHandshakeScanResult> {
  if (guard.inFlight) {
    return { kind: "error", message: ERR_SCAN_IN_FLIGHT }
  }
  guard.inFlight = true
  try {
    return await body()
  } finally {
    guard.inFlight = false
  }
}

/**
 * Map a thrown `resolve` error to user-facing copy. The U1 backend returns
 * `404` for both a redeemed (deleted) and a TTL-expired connect — they are
 * indistinguishable on the wire — so a fetch 404 maps to the "already used"
 * copy (the common single-use case). MAC / decrypt / wrong-key / parse
 * failures map to the opaque "Invalid QR code".
 */
export function mapResolveError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  // `PaylinkStorageClient.fetchConnect` throws with the HTTP status in the
  // message on a non-2xx; a 404 means the connect is gone (redeemed or expired).
  if (/\b404\b/.test(message) || /not found/i.test(message)) {
    return ERR_CODE_USED
  }
  // Everything else (MAC auth failure, wrong key, malformed JSON, too-short
  // connect) is an integrity / parse failure — opaque to the user.
  return ERR_INVALID
}
