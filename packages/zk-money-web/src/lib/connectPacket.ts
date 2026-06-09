// Connect-packet format: link parsing, the read-side payload schema, the
// version gate, and the pure post-decrypt classifier. No I/O — `App.tsx`
// supplies `window.location` parts and `resolveConnect.ts` supplies the
// decrypted payload.
//
// The payment-request type marker lives in the LINK PATH (`/request` vs
// `/connect`), not in the blob: the path stays on the SPA route and never
// reaches the paylink server (the server sees only `/paylink/connect/:handle`,
// and the handle/key live in the never-sent URL fragment). Amount + memo
// travel encrypted in the blob.

import { isAddress, getAddress } from "viem"

/* -------------------------------------------------------------------------- */
/*  Link parse                                                                */
/* -------------------------------------------------------------------------- */

// LOCKSTEP: charset + first-dot fragment split mirror the mobile parser
// (`packages/mobile/wallet-mobile/src/utils/qrPayload.ts` parseConnectLink).
// The signature differs deliberately: the mobile parser takes one scanned
// string and only knows `/connect`; here the path and hash arrive separately
// from `window.location`, and `/request` is the payment-request marker.
const CONNECT_TOKEN = /^[A-Za-z0-9_-]+$/

export interface ConnectLink {
  handle: string
  key: string
  /** True for `/request` links — the payment-request type marker (path, not blob). */
  isRequest: boolean
}

/**
 * Parse `/connect#<handle>.<key>` | `/request#<handle>.<key>` from the page
 * location. Exact path match (one trailing slash tolerated; mixed case and
 * nested paths rejected); the fragment is mandatory and splits on the FIRST
 * `.` (both tokens are dot-free base64url/hex).
 *
 * NOTE: the `/request` form is not minted by the sharer side yet — parsing it
 * here is deliberately dormant until the XMTP request-money workstream ships.
 */
export function parseConnectLink(pathname: string, hash: string): ConnectLink | null {
  const path = pathname.endsWith("/") && pathname.length > 1 ? pathname.slice(0, -1) : pathname
  let isRequest: boolean
  if (path === "/connect") isRequest = false
  else if (path === "/request") isRequest = true
  else return null

  const fragment = hash.startsWith("#") ? hash.slice(1) : hash
  if (!fragment) return null

  const dot = fragment.indexOf(".")
  if (dot <= 0) return null

  const handle = fragment.slice(0, dot)
  const key = fragment.slice(dot + 1)
  if (!handle || !key) return null
  if (!CONNECT_TOKEN.test(handle) || !CONNECT_TOKEN.test(key)) return null

  return { handle, key, isRequest }
}

/* -------------------------------------------------------------------------- */
/*  Version gate                                                              */
/* -------------------------------------------------------------------------- */

// LOCKSTEP: duplicated from the mobile share/scan pair
// (`packages/mobile/wallet-mobile/src/hooks/useQRHandshakeShare.core.ts`).
const CONNECT_FORMAT_VERSION = "1.0"

/**
 * A payload version `{format}:{chain}` is supported iff it is EXACTLY two
 * colon-separated parts, the format part equals `CONNECT_FORMAT_VERSION`, and
 * the chain part equals this page's configured network. Unlike the mobile
 * scanner (which gates only the format), the chain IS gated here: this page
 * renders an EIP-681 URI with its OWN config token + chainId, so honoring a
 * cross-chain packet would solicit payment on the wrong chain. A chain-less,
 * foreign, or extra-segmented version degrades (gateway / download), it does
 * not error — the packet is authentic, just uninterpretable here.
 */
export function isSupportedConnectVersion(version: string, network: string): boolean {
  const parts = version.split(":")
  return parts.length === 2 && parts[0] === CONNECT_FORMAT_VERSION && parts[1] === network
}

/* -------------------------------------------------------------------------- */
/*  Read-side payload schema                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The receive-relevant slice of the decrypted connect payload. Everything else
 * in the blob (`xmtpHandle`, `l2Address`, `uuid`, `time`, …) is deliberately
 * NOT read — this page is receive-only and must never surface app-connection
 * details (plan R6).
 *
 * `amount`/`memo` mirror the app's send-transfer conventions
 * (`packages/sdk/src/xmtp/` AztecSendTransferContentSchema): amount is a
 * base-unit integer string dropped verbatim into EIP-681 `uint256`, memo is
 * ≤500 chars. These are a provisional contract until the sharer-side request
 * codec ratifies them.
 */
export interface ConnectPayload {
  version: string
  stealthAddress?: `0x${string}`
  amount?: string
  memo?: string
}

// Canonical base-unit integer: no leading zeros (a non-canonical "007" would
// otherwise flow verbatim into an EIP-681 `uint256` when /request ships).
const AMOUNT_REGEX = /^(0|[1-9][0-9]*)$/
const UINT256_MAX = 2n ** 256n - 1n
const MEMO_MAX_LENGTH = 500

/**
 * Fail-closed validation of the decrypted JSON. `version` is REQUIRED (a
 * packet without one is malformed, not degraded); the optional fields may be
 * absent, but a PRESENT field with a malformed value rejects the whole packet.
 * Unknown keys are ignored, which both strips the non-receive fields (R6) and
 * stays forward-compatible with future additive fields.
 */
export function parseConnectPayload(
  json: unknown,
): { ok: true; payload: ConnectPayload } | { ok: false } {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return { ok: false }
  const obj = json as Record<string, unknown>

  const { version, stealthAddress, amount, memo } = obj
  if (typeof version !== "string" || version.length === 0) return { ok: false }

  const payload: ConnectPayload = { version }

  if (stealthAddress !== undefined) {
    if (typeof stealthAddress !== "string" || !isAddress(stealthAddress)) return { ok: false }
    payload.stealthAddress = getAddress(stealthAddress)
  }

  if (amount !== undefined) {
    if (typeof amount !== "string" || !AMOUNT_REGEX.test(amount)) return { ok: false }
    if (amount.length > 78 || BigInt(amount) > UINT256_MAX) return { ok: false } // uint256 overflow
    payload.amount = amount
  }

  if (memo !== undefined) {
    if (typeof memo !== "string" || memo.length > MEMO_MAX_LENGTH) return { ok: false }
    payload.memo = memo
  }

  return { ok: true, payload }
}

/* -------------------------------------------------------------------------- */
/*  Classifier                                                                */
/* -------------------------------------------------------------------------- */

export type ConnectClassification =
  | { kind: "embedded"; stealthAddress: `0x${string}`; amount?: string }
  | { kind: "gateway" }
  | { kind: "download" }

/**
 * Pure decision matrix over a valid decrypted payload:
 *
 *   - `/request` + usable address       → embedded (+amount), named or not —
 *     the requester pre-committed this address and watches it.
 *   - `/connect` + address + named      → gateway — a fresh per-visit address
 *     beats a reusable embedded one for unlinkability.
 *   - `/connect` + address + name-less  → embedded (no amount).
 *   - no usable address                 → gateway if named, download if not.
 *
 * "Usable" requires the version gate (format AND chain) to pass; an
 * unsupported packet degrades along the no-address rows. `amount` is surfaced
 * only for `/request` — a stray amount on a `/connect` handshake is ignored.
 */
export function classifyConnectPayload(
  payload: ConnectPayload,
  opts: { hasName: boolean; isRequest: boolean; network: string },
): ConnectClassification {
  const { hasName, isRequest, network } = opts
  const { stealthAddress } = payload
  const supported = isSupportedConnectVersion(payload.version, network)

  if (supported && stealthAddress !== undefined && (isRequest || !hasName)) {
    const result: ConnectClassification = { kind: "embedded", stealthAddress }
    if (isRequest && payload.amount !== undefined) result.amount = payload.amount
    return result
  }

  return hasName ? { kind: "gateway" } : { kind: "download" }
}
