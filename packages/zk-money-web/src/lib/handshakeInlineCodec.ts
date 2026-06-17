/**
 * handshakeInlineCodec — DECODE-ONLY mirror of the serverless QR / link
 * contact-handshake wire codec, for the standalone zk.money web SPA.
 *
 * LOCKSTEP — this is the THIRD copy of the inline codec. The canonical
 * implementation is `packages/front-core/src/core/handshake/handshakeInlineCodec.ts`
 * (full encode + decode); `packages/cli/xmtp-bot/src/handshake.ts` is a Node
 * mirror. This file is the web mirror, DECODE-ONLY (the SPA never mints links).
 * All three are duplicated — not imported — because this SPA is intentionally a
 * zero-`@obsidion`/zero-`@aztec` package (importing front-core would drag
 * `@aztec/stdlib` + the `@aztec/viem` fork into the bundle and install closure).
 * A committed golden vector
 * (`packages/front-core/test/handshake/fixtures/inline-golden-vector.json`, read
 * by ALL THREE test suites) guards the copies against drift: **change one,
 * change all three.**
 *
 * Two deliberate divergences from the canonical/bot codec, both safe for a
 * receive-only web page that reads ONLY `version` + `stealthAddress`:
 *   - `l2Address` is decoded as opaque 32-byte hex (no `AztecAddress`), but its
 *     acceptance set is kept identical — 32 bytes, non-zero, and BELOW the BN254
 *     field modulus, which is exactly what `AztecAddress.fromBuffer` enforces.
 *   - base64url is decoded with browser-native `atob` (no Node `Buffer`), and a
 *     byte-length ceiling is applied BEFORE `cborDecode` so a crafted oversized
 *     payload can't lock the main thread. cbor-x is imported from its
 *     `decode-no-eval` entry so a strict edge CSP (no `unsafe-eval`) is fine.
 *
 * Decode is fail-closed: malformed base64url / oversized input / non-CBOR /
 * unknown format/chain/kind int / unknown map key / wrong-length byte string /
 * missing required field / zero or out-of-range address all collapse to a single
 * opaque `HandshakeDecodeError` — no partial packet ever escapes.
 */

import { decode as cborDecode } from "cbor-x/decode-no-eval"
import { bytesToHex, getAddress } from "viem"

/** The connect format version this build understands. */
export const CONNECT_FORMAT_VERSION = "1.0"

/* -------------------------------------------------------------------------- */
/*  Packet type                                                               */
/* -------------------------------------------------------------------------- */

export type HandshakeKind = "handshake"

export interface HandshakeInlinePacket {
  version: string
  kind: HandshakeKind
  xmtpHandle: string
  uuid: string
  stealthAddress?: string
  l2Address?: string
  time?: number
}

/* -------------------------------------------------------------------------- */
/*  Pinned maps (mirror handshakeInlineCodec.ts) — reverse direction only     */
/* -------------------------------------------------------------------------- */

const FORMAT_TO_CBOR: Readonly<Record<string, number>> = { "1.0": 1 }
const CHAIN_TO_CBOR: Readonly<Record<string, number>> = { sandbox: 0, testnet: 1, mainnet: 2 }
const KIND_TO_CBOR: Readonly<Record<HandshakeKind, number>> = { handshake: 0 }

const CBOR_TO_FORMAT = invert(FORMAT_TO_CBOR)
const CBOR_TO_CHAIN = invert(CHAIN_TO_CBOR)
const CBOR_TO_KIND = invert(KIND_TO_CBOR) as Readonly<Record<number, HandshakeKind>>

const KEY_FORMAT = 1
const KEY_CHAIN = 2
const KEY_KIND = 3
const KEY_XMTP = 4
const KEY_UUID = 5
const KEY_STEALTH = 6
const KEY_L2 = 7
const KEY_TIME = 8
const KNOWN_KEYS = new Set<number>([
  KEY_FORMAT,
  KEY_CHAIN,
  KEY_KIND,
  KEY_XMTP,
  KEY_UUID,
  KEY_STEALTH,
  KEY_L2,
  KEY_TIME,
])

const EVM_SIZE = 20
const UUID_SIZE = 16
const AZTEC_SIZE = 32
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

// BN254 (alt_bn128) scalar field modulus — the upper bound `AztecAddress`
// enforces on its x-coordinate. Replicated here so the opaque l2Address check
// rejects exactly what the canonical codec rejects, WITHOUT pulling @aztec/stdlib.
const BN254_FIELD_MODULUS =
  0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n

// The largest valid packet is ~96 bytes; cap well above that and reject anything
// larger BEFORE handing bytes to cbor-x, so a crafted oversized/deeply-nested
// payload can't stall the browser main thread. Keep this bound in sync across
// the three codecs if it is ever tightened.
const MAX_PACKET_BYTES = 512

export class HandshakeDecodeError extends Error {
  constructor() {
    super("Invalid handshake packet")
    this.name = "HandshakeDecodeError"
  }
}

/* -------------------------------------------------------------------------- */
/*  Decode (mirror handshakeInlineCodec.ts)                                   */
/* -------------------------------------------------------------------------- */

export function decodeInline(b64url: string): HandshakeInlinePacket {
  try {
    return decodeStrict(b64url)
  } catch (err) {
    if (err instanceof HandshakeDecodeError) throw err
    throw new HandshakeDecodeError()
  }
}

function decodeStrict(b64url: string): HandshakeInlinePacket {
  const bytes = fromBase64Url(b64url)

  let decoded: unknown
  try {
    decoded = cborDecode(bytes)
  } catch {
    throw new HandshakeDecodeError()
  }

  for (const k of allKeys(decoded)) {
    if (!KNOWN_KEYS.has(k)) throw new HandshakeDecodeError()
  }

  const format = CBOR_TO_FORMAT[asUint(readRequired(decoded, KEY_FORMAT))]
  const chain = CBOR_TO_CHAIN[asUint(readRequired(decoded, KEY_CHAIN))]
  const kind = CBOR_TO_KIND[asUint(readRequired(decoded, KEY_KIND))]
  if (format === undefined || chain === undefined || kind === undefined) {
    throw new HandshakeDecodeError()
  }

  const packet: HandshakeInlinePacket = {
    version: `${format}:${chain}`,
    kind,
    xmtpHandle: bytesToEvm(readRequired(decoded, KEY_XMTP)),
    uuid: bytesToUuid(readRequired(decoded, KEY_UUID)),
  }

  const stealth = readOptional(decoded, KEY_STEALTH)
  if (stealth !== undefined) packet.stealthAddress = bytesToEvm(stealth)
  const l2 = readOptional(decoded, KEY_L2)
  if (l2 !== undefined) packet.l2Address = bytesToOpaqueAztec(l2)
  const time = readOptional(decoded, KEY_TIME)
  if (time !== undefined) {
    if (!isWireTime(time)) throw new HandshakeDecodeError()
    packet.time = time
  }

  return packet
}

/**
 * The connect `version` is `{format}:{chain}` (e.g. `"1.0:testnet"`). Accept only
 * when the FORMAT part matches the format this build understands. (Chain gating
 * lives in `connectPacket.ts`, which knows the page's configured network.)
 */
export function isSupportedConnectVersion(version: string): boolean {
  if (typeof version !== "string" || version.length === 0) return false
  return version.split(":")[0] === CONNECT_FORMAT_VERSION
}

/* -------------------------------------------------------------------------- */
/*  Internals (mirror handshakeInlineCodec.ts)                                */
/* -------------------------------------------------------------------------- */

function allKeys(decoded: unknown): number[] {
  if (decoded instanceof Map) return [...decoded.keys()].map(toKeyNumber)
  if (decoded !== null && typeof decoded === "object" && !Array.isArray(decoded)) {
    return Object.keys(decoded).map(toKeyNumber)
  }
  throw new HandshakeDecodeError()
}

function toKeyNumber(k: unknown): number {
  const n = Number(k)
  if (!Number.isInteger(n)) throw new HandshakeDecodeError()
  return n
}

function readField(decoded: unknown, key: number): unknown {
  if (decoded instanceof Map) return decoded.get(key)
  if (decoded !== null && typeof decoded === "object") {
    return (decoded as Record<string, unknown>)[String(key)]
  }
  throw new HandshakeDecodeError()
}

function readRequired(decoded: unknown, key: number): unknown {
  const value = readField(decoded, key)
  if (value === undefined || value === null) throw new HandshakeDecodeError()
  return value
}

function readOptional(decoded: unknown, key: number): unknown {
  const value = readField(decoded, key)
  return value === null ? undefined : value
}

function bytesToEvm(value: unknown): string {
  const bytes = asBytes(value, EVM_SIZE)
  if (isAllZero(bytes)) throw new HandshakeDecodeError()
  return getAddress(bytesToHex(bytes))
}

/**
 * Opaque L2 address decode: validate 32 bytes, non-zero, and below the BN254
 * field modulus (matching `AztecAddress`'s acceptance set), then return canonical
 * `0x`+lowercase hex. The web page never reads this field — it is decoded purely
 * to keep fail-closed parity with the canonical codec.
 */
function bytesToOpaqueAztec(value: unknown): string {
  const bytes = asBytes(value, AZTEC_SIZE)
  if (isAllZero(bytes)) throw new HandshakeDecodeError()
  const hex = bytesToHex(bytes)
  if (BigInt(hex) >= BN254_FIELD_MODULUS) throw new HandshakeDecodeError()
  return hex
}

function bytesToUuid(value: unknown): string {
  const hex = bytesToHex(asBytes(value, UUID_SIZE)).slice(2)
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  if (!UUID_V4.test(uuid)) throw new HandshakeDecodeError()
  return uuid
}

function asBytes(value: unknown, expectedLen: number): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new HandshakeDecodeError()
  if (value.length !== expectedLen) throw new HandshakeDecodeError()
  return value
}

function asUint(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new HandshakeDecodeError()
  }
  return value
}

function isWireTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
}

function isAllZero(bytes: Uint8Array): boolean {
  for (const b of bytes) if (b !== 0) return false
  return true
}

function invert(map: Readonly<Record<string, number>>): Readonly<Record<number, string>> {
  const out: Record<number, string> = {}
  for (const [k, v] of Object.entries(map)) out[v] = k
  return out
}

/**
 * base64url → bytes, browser-native (no Node `Buffer`). Fail-closed: an empty
 * string, out-of-charset characters, or a payload exceeding the size ceiling all
 * throw `HandshakeDecodeError` before any CBOR parsing happens.
 */
function fromBase64Url(b64url: string): Uint8Array {
  if (typeof b64url !== "string" || b64url.length === 0) throw new HandshakeDecodeError()
  if (!/^[A-Za-z0-9_-]+$/.test(b64url)) throw new HandshakeDecodeError()
  let b64 = b64url.replace(/-/g, "+").replace(/_/g, "/")
  while (b64.length % 4) b64 += "="

  let bin: string
  try {
    bin = atob(b64)
  } catch {
    throw new HandshakeDecodeError()
  }
  if (bin.length > MAX_PACKET_BYTES) throw new HandshakeDecodeError()

  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}
