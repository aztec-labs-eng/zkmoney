// Connect-link format: link parsing, the chain-aware version gate, and the pure
// classifier over a decoded serverless handshake packet. No I/O — `App.tsx`
// supplies `window.location` parts and `resolveConnect.ts` supplies the decoded
// packet (via the inline CBOR codec).
//
// Serverless v2: the WHOLE handshake packet rides inline in the link fragment as
// base64url-CBOR (no server, no blob, no decryption). The payment-request type
// marker still lives in the LINK PATH (`/request` vs `/connect`), not in the
// packet. The packet carries no amount/memo — this page is receive-only and
// reads only `version` (for chain gating) + `stealthAddress` (the L1 QR target).

import { isSupportedConnectVersion, type HandshakeInlinePacket } from "./handshakeInlineCodec"

/* -------------------------------------------------------------------------- */
/*  Link parse                                                                */
/* -------------------------------------------------------------------------- */

// LOCKSTEP: the single base64url token + charset mirror the mobile/bot parser
// (`packages/mobile/wallet-mobile/src/utils/qrPayload.ts`,
// `packages/cli/xmtp-bot/src/handshake.ts` parseConnectLink). The signature
// differs deliberately: those take one scanned string and only know `/connect`;
// here the path and hash arrive separately from `window.location`, and
// `/request` is the payment-request marker.
const CONNECT_TOKEN = /^[A-Za-z0-9_-]+$/

export interface ConnectLink {
  /** The base64url-CBOR handshake packet from the `#` fragment (single token, no dots). */
  packet: string
  /** True for `/request` links — the payment-request type marker (path, not packet). */
  isRequest: boolean
}

/**
 * Parse `/connect#<packet>` | `/request#<packet>` from the page location. Exact
 * path match (one trailing slash tolerated; mixed case and nested paths
 * rejected); the fragment is a mandatory single base64url token (dot-free — a
 * fragment containing `.` is rejected by the charset check).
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
  if (!CONNECT_TOKEN.test(fragment)) return null

  return { packet: fragment, isRequest }
}

/* -------------------------------------------------------------------------- */
/*  Version gate (chain-aware)                                                */
/* -------------------------------------------------------------------------- */

/**
 * A packet version `{format}:{chain}` is supported here iff the format is one
 * this build understands (`isSupportedConnectVersion` from the codec) AND the
 * chain part equals this page's configured network. Unlike the mobile/bot
 * scanner (format only), the chain IS gated here: this page renders an EIP-681
 * URI with its OWN config token + chainId, so honoring a cross-chain packet
 * would solicit payment on the wrong chain. A foreign/chain-less version
 * degrades (download), it does not error — the packet is authentic, just
 * uninterpretable here.
 */
export function isSupportedHere(version: string, network: string): boolean {
  if (!isSupportedConnectVersion(version)) return false
  const parts = version.split(":")
  return parts.length === 2 && parts[1] === network
}

/* -------------------------------------------------------------------------- */
/*  Classifier                                                                */
/* -------------------------------------------------------------------------- */

export type ConnectClassification =
  | { kind: "embedded"; stealthAddress: `0x${string}` }
  | { kind: "download" }

/**
 * Pure decision over a decoded packet (name-less only — a named link is resolved
 * via the subdomain→gateway path in App.tsx and never reaches here):
 *
 *   - supported version (format AND chain) + usable `stealthAddress` → embedded.
 *   - otherwise (no address, or unsupported/cross-chain version)      → download.
 *
 * `isRequest` is accepted for symmetry with the dormant `/request` path but does
 * not change the outcome today: a request link with a usable address still
 * resolves to its embedded address.
 */
export function classifyConnectPayload(
  packet: HandshakeInlinePacket,
  opts: { isRequest: boolean; network: string },
): ConnectClassification {
  const { network } = opts
  const stealthAddress = packet.stealthAddress as `0x${string}` | undefined

  if (stealthAddress !== undefined && isSupportedHere(packet.version, network)) {
    return { kind: "embedded", stealthAddress }
  }

  return { kind: "download" }
}
