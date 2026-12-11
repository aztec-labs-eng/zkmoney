/**
 * QR / link contact-handshake leaf helpers for the CLI (serverless v2).
 *
 * These MIRROR the canonical implementations:
 *   - link plumbing  → `packages/front-core/src/core/handshake/connectLink.ts`
 *     (`buildHandshakeLink` / `parseConnectLink`)
 *   - the inline codec → `packages/front-core/src/core/handshake/handshakeInlineCodec.ts`
 *     (`encodeInline` / `decodeInline`)
 *
 * They are duplicated here — not imported — because the front-core package root
 * pulls a React stack the Node CLI must not import, and front-core exposes no
 * `exports` map to cherry-pick the codec. A committed golden vector
 * (`packages/front-core/test/handshake/fixtures/inline-golden-vector.json`,
 * read by BOTH this package's test and front-core's) guards the two copies
 * against drift — keep them byte-for-byte identical if the wire format changes.
 */

import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { Buffer } from "buffer"
import { bytesToHex, getAddress, hexToBytes } from "viem"
import { normalize } from "viem/ens"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { MAX_TAG_LENGTH } from "@obsidion/core/constants"

/** The connect format version this build mints. Coupled with the chain segment. */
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
  tag?: string
}

/* -------------------------------------------------------------------------- */
/*  Pinned maps (mirror handshakeInlineCodec.ts)                              */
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
const KEY_TAG = 9
const KNOWN_KEYS = new Set<number>([
  KEY_FORMAT,
  KEY_CHAIN,
  KEY_KIND,
  KEY_XMTP,
  KEY_UUID,
  KEY_STEALTH,
  KEY_L2,
  KEY_TIME,
  KEY_TAG,
])

const EVM_SIZE = 20
const UUID_SIZE = 16
const AZTEC_SIZE = 32
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export class HandshakeDecodeError extends Error {
  constructor() {
    super("Invalid handshake packet")
    this.name = "HandshakeDecodeError"
  }
}

export class HandshakeEncodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "HandshakeEncodeError"
  }
}

/* -------------------------------------------------------------------------- */
/*  Encode / decode (mirror handshakeInlineCodec.ts)                          */
/* -------------------------------------------------------------------------- */

export function encodeInline(packet: HandshakeInlinePacket): string {
  const { format, chain } = splitVersion(packet.version)
  const formatUint = FORMAT_TO_CBOR[format]
  if (formatUint === undefined) throw new HandshakeEncodeError(`Unknown format: ${format}`)
  const chainUint = CHAIN_TO_CBOR[chain]
  if (chainUint === undefined) throw new HandshakeEncodeError(`Unknown chain: ${chain}`)
  const kindUint = KIND_TO_CBOR[packet.kind]
  if (kindUint === undefined) throw new HandshakeEncodeError(`Unknown kind: ${packet.kind}`)

  const map = new Map<number, unknown>()
  map.set(KEY_FORMAT, formatUint)
  map.set(KEY_CHAIN, chainUint)
  map.set(KEY_KIND, kindUint)
  map.set(KEY_XMTP, evmToBytes(packet.xmtpHandle, HandshakeEncodeError))
  map.set(KEY_UUID, uuidToBytes(packet.uuid, HandshakeEncodeError))
  if (packet.stealthAddress !== undefined) {
    map.set(KEY_STEALTH, evmToBytes(packet.stealthAddress, HandshakeEncodeError))
  }
  if (packet.l2Address !== undefined) {
    map.set(KEY_L2, aztecToBytes(packet.l2Address, HandshakeEncodeError))
  }
  if (packet.time !== undefined) {
    if (!isWireTime(packet.time)) throw new HandshakeEncodeError("Invalid time")
    map.set(KEY_TIME, packet.time)
  }
  if (packet.tag !== undefined) {
    map.set(KEY_TAG, asTag(packet.tag, HandshakeEncodeError))
  }

  return toBase64Url(cborEncode(map))
}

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
  if (l2 !== undefined) packet.l2Address = bytesToAztec(l2)
  const time = readOptional(decoded, KEY_TIME)
  if (time !== undefined) {
    if (!isWireTime(time)) throw new HandshakeDecodeError()
    packet.time = time
  }
  const tag = readOptional(decoded, KEY_TAG)
  if (tag !== undefined) packet.tag = asTag(tag, HandshakeDecodeError)

  return packet
}

/** Mirror of front-core `normalizeTag`. A tag is an ENS label, and the charset can spell ones
 * ENSIP-15 rejects ("bob_smith", "xn--foo"), so the same normalizer decides here too. */
const TAG_CHARSET = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/

function normalizeTag(input: string): string | null {
  let tag = input.trim().toLowerCase()
  if (tag.startsWith("@")) tag = tag.slice(1)
  if (tag.endsWith(".zk.money")) tag = tag.slice(0, -9)
  if (!tag || tag.length > MAX_TAG_LENGTH || !TAG_CHARSET.test(tag)) return null
  try {
    return normalize(tag) === tag ? tag : null
  } catch {
    return null
  }
}

/**
 * The tag's only validator, so it rejects rather than sanitizes: the scan reads an invalid tag as
 * unregistered, which skips the Registry cross-check.
 */
function asTag(value: unknown, Err: new (message: string) => Error): string {
  if (typeof value !== "string" || normalizeTag(value) !== value) throw new Err("Invalid tag")
  return value
}

/* -------------------------------------------------------------------------- */
/*  Link plumbing (mirror connectLink.ts)                                     */
/* -------------------------------------------------------------------------- */

const CONNECT_TOKEN = /^[A-Za-z0-9_-]+$/

/** The wallet origin handshake links are minted on — mirrors front-core `walletBaseUrl`. */
export const HANDSHAKE_LINK_BASE_URL = "https://wallet.staging.zk.money"

/**
 * Build the inline handshake link: `<baseUrl>/connect#<packet>`. The whole base64url-CBOR packet
 * rides in the `#` fragment; the host carries no identity.
 */
export function buildHandshakeLink(baseUrl: string, packet: string): string {
  return `${baseUrl.replace(/\/$/, "")}/connect#${packet}`
}

/**
 * Parse an inline handshake link into its packet token, or `null` for anything that is not a
 * well-formed `/connect#<packet>` link under `zk.money`. Any subdomain is accepted but none is
 * read — identity lives in the packet.
 */
export function parseConnectLink(payload: string): string | null {
  if (!payload) return null
  const cleaned = payload.trim().replace(/^@/, "")
  const match = cleaned.match(/^(?:https?:\/\/)?(?:[a-z0-9_-]+\.)*zk\.money\/connect#(.+)$/i)
  if (!match) return null
  return CONNECT_TOKEN.test(match[1]) ? match[1] : null
}

/**
 * The connect `version` is `{format}:{chain}` (e.g. `"1.0:testnet"`). Accept only
 * when the FORMAT part matches the format this build mints.
 */
export function isSupportedConnectVersion(version: string): boolean {
  if (typeof version !== "string" || version.length === 0) return false
  return version.split(":")[0] === CONNECT_FORMAT_VERSION
}

/* -------------------------------------------------------------------------- */
/*  Internals (mirror handshakeInlineCodec.ts)                                */
/* -------------------------------------------------------------------------- */

type ErrCtor = new (message: string) => Error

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

function evmToBytes(addr: string, Err: ErrCtor): Uint8Array {
  let checked: `0x${string}`
  try {
    checked = getAddress(addr)
  } catch {
    throw new Err("Invalid EVM address")
  }
  const bytes = hexToBytes(checked)
  if (bytes.length !== EVM_SIZE || isAllZero(bytes)) throw new Err("Invalid EVM address")
  return bytes
}

function bytesToEvm(value: unknown): string {
  const bytes = asBytes(value, EVM_SIZE)
  if (isAllZero(bytes)) throw new HandshakeDecodeError()
  return getAddress(bytesToHex(bytes))
}

function aztecToBytes(addr: string, Err: ErrCtor): Uint8Array {
  let a: AztecAddress
  try {
    a = AztecAddress.fromStringUnsafe(addr)
  } catch {
    throw new Err("Invalid L2 address")
  }
  if (a.isZero()) throw new Err("Invalid L2 address")
  return Uint8Array.from(a.toBuffer())
}

function bytesToAztec(value: unknown): string {
  const bytes = asBytes(value, AZTEC_SIZE)
  let a: AztecAddress
  try {
    a = AztecAddress.fromBuffer(Buffer.from(bytes))
  } catch {
    throw new HandshakeDecodeError()
  }
  if (a.isZero()) throw new HandshakeDecodeError()
  return a.toString()
}

function uuidToBytes(uuid: string, Err: ErrCtor): Uint8Array {
  if (typeof uuid !== "string" || !UUID_V4.test(uuid)) {
    throw new Err("Invalid uuid (expected UUID v4)")
  }
  return hexToBytes(`0x${uuid.replaceAll("-", "").toLowerCase()}`)
}

function bytesToUuid(value: unknown): string {
  const hex = bytesToHex(asBytes(value, UUID_SIZE)).slice(2)
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20,
  )}-${hex.slice(20)}`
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

function splitVersion(version: string): { format: string; chain: string } {
  if (typeof version !== "string") throw new HandshakeEncodeError("Invalid version")
  const idx = version.indexOf(":")
  if (idx <= 0 || idx === version.length - 1) throw new HandshakeEncodeError("Invalid version")
  return { format: version.slice(0, idx), chain: version.slice(idx + 1) }
}

function invert(map: Readonly<Record<string, number>>): Readonly<Record<number, string>> {
  const out: Record<number, string> = {}
  for (const [k, v] of Object.entries(map)) out[v] = k
  return out
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

function fromBase64Url(b64url: string): Uint8Array {
  if (typeof b64url !== "string" || b64url.length === 0) throw new HandshakeDecodeError()
  if (!/^[A-Za-z0-9_-]+$/.test(b64url)) throw new HandshakeDecodeError()
  let b64 = b64url.replace(/-/g, "+").replace(/_/g, "/")
  while (b64.length % 4) b64 += "="
  return Uint8Array.from(Buffer.from(b64, "base64"))
}
