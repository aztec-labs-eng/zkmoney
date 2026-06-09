import type { CreatedConnect, HandshakeConnectPayload } from "@obsidion/sdk"
import type { Address } from "viem"
import { buildConnectLink } from "../utils/qrPayload"

/**
 * Pure generate-side core for the QR / link contact handshake.
 *
 * Split out from the React `useQRHandshakeShare` hook so the mint→upload→record
 * flow is unit-testable without dragging in the native crypto / storage /
 * XMTP import chain. This module imports only TYPES from `@obsidion/sdk` plus
 * the leaf `buildConnectLink` helper.
 */

/** The connect format version this build mints. Coupled with the chain below. */
export const CONNECT_FORMAT_VERSION = "1.0"

/** Collaborators the pure mint core needs — injected so the flow is testable. */
export interface MintQRHandshakeShareDeps {
  /** The owner's tag, used as the link `name` (omitted when absent). */
  name: string | undefined
  /** The owner's own XMTP handle (Ethereum-format address) — connect-back target. */
  ownXmtpHandle: Address
  /** Chain segment of the connect `version` (e.g. "testnet"). */
  chain: string
  /** Optional own L2 (Aztec) address for direct display / payment. */
  l2Address?: string
  /** Optional own L1 stealth address (web-fallback deposit target — v5). */
  stealthAddress?: Address
  /** Fresh per-share UUID generator. */
  uuid: () => string
  /** Wall clock (epoch ms), injectable for tests. */
  now: () => number
  /** Encrypt + upload the connect; returns the link parts + device-held secrets. */
  create: (payload: HandshakeConnectPayload) => Promise<CreatedConnect>
  /** Persist `uuid → { handle, deletionKey }` AFTER a confirmed upload. */
  record: (uuid: string, handle: string, deletionKey: string) => Promise<void>
}

/**
 * Mint one fresh handshake connect and return its QR payload. Pure orchestration
 * over injected collaborators — no React, no module-level singletons.
 *
 * Ordering is load-bearing: we `create` (encrypt + upload) FIRST and only
 * `record` the local entry on success, so an upload failure leaves no dangling
 * local record (Unit 7 error scenario).
 */
export async function mintQRHandshakeShare(deps: MintQRHandshakeShareDeps): Promise<string> {
  const uuid = deps.uuid()
  const payload: HandshakeConnectPayload = {
    version: `${CONNECT_FORMAT_VERSION}:${deps.chain}`,
    xmtpHandle: deps.ownXmtpHandle,
    uuid,
    time: deps.now(),
  }
  if (deps.l2Address) payload.l2Address = deps.l2Address
  if (deps.stealthAddress) payload.stealthAddress = deps.stealthAddress

  const { handle, key, deletionKey } = await deps.create(payload)
  // Record only AFTER a confirmed upload — a failed `create` throws above and
  // never reaches here, so there is no orphaned live local record.
  await deps.record(uuid, handle, deletionKey)

  return buildConnectLink(deps.name, handle, key)
}

/** A fresh 128-bit random UUID as hex, via the RN crypto polyfill. */
export function freshUuid(): string {
  const bytes = new Uint8Array(16)
  // `crypto.getRandomValues` is installed by `src/polyfills.ts` on RN.
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}
