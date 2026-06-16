import { encodeInline, type HandshakeInlinePacket } from "@obsidion/front-core"
import type { Address } from "viem"
import { buildHandshakeLink } from "../utils/qrPayload"

/**
 * Pure generate-side core for the serverless QR / link contact handshake.
 *
 * Split out from the React `useQRHandshakeShare` hook so the build→record flow
 * is unit-testable without dragging in the native crypto / storage / XMTP
 * import chain. This module imports the front-core inline codec (`encodeInline`)
 * plus the leaf `buildHandshakeLink` helper.
 *
 * v2 is serverless: there is no upload and no encryption. The whole handshake
 * packet is CBOR-encoded inline into the link fragment; the `uuid` is recorded
 * locally only as the connect-back matching token.
 */

/** The connect format version this build mints. Coupled with the chain below. */
export const CONNECT_FORMAT_VERSION = "1.0"

/** Collaborators the pure mint core needs — injected so the flow is testable. */
export interface MintQRHandshakeShareDeps {
  /** The owner's tag, used as the link `name` (omitted when absent). */
  name: string | undefined
  /** The owner's own XMTP handle (Ethereum-format address) — connect-back target. */
  ownXmtpHandle: Address
  /** Chain segment of the packet `version` (e.g. "testnet"). */
  chain: string
  /** Optional own L2 (Aztec) address for direct display / payment. */
  l2Address?: string
  /** Optional own L1 stealth address (web-fallback deposit target). */
  stealthAddress?: Address
  /** Fresh per-share UUID generator. */
  uuid: () => string
  /** Wall clock (epoch ms), injectable for tests. */
  now: () => number
  /** Persist the per-share `uuid` locally for connect-back matching. */
  record: (uuid: string) => Promise<void>
}

/**
 * Mint one fresh handshake packet and return its QR payload. Pure orchestration
 * over injected collaborators — no React, no module-level singletons, no
 * network.
 *
 * Ordering is load-bearing: we `encodeInline` FIRST (a malformed packet throws
 * here) and only `record` the local entry on success, so a failed mint leaves
 * no dangling local record.
 */
export async function mintQRHandshakeShare(deps: MintQRHandshakeShareDeps): Promise<string> {
  const uuid = deps.uuid()
  const packet: HandshakeInlinePacket = {
    version: `${CONNECT_FORMAT_VERSION}:${deps.chain}`,
    kind: "handshake",
    xmtpHandle: deps.ownXmtpHandle,
    uuid,
    time: deps.now(),
  }
  if (deps.l2Address) packet.l2Address = deps.l2Address
  if (deps.stealthAddress) packet.stealthAddress = deps.stealthAddress

  const encoded = encodeInline(packet)
  // Record only AFTER a successful encode — a malformed packet throws above and
  // never reaches here, so there is no orphaned local record.
  await deps.record(uuid)

  return buildHandshakeLink(deps.name, encoded)
}

/** A fresh 128-bit random UUID as hex, via the RN crypto polyfill. */
export function freshUuid(): string {
  const bytes = new Uint8Array(16)
  // `crypto.getRandomValues` is installed by `src/polyfills.ts` on RN.
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}
