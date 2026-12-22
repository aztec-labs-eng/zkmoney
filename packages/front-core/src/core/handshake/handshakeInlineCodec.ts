import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { Buffer } from "buffer"
import { bytesToHex, getAddress, hexToBytes } from "viem"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { normalizeTag } from "../../utils/normalizeTag"
import { WalletError, type ErrorCode } from "../../engine/errors"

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

export const FORMAT_TO_CBOR: Readonly<Record<string, number>> = { "1.0": 1 }
export const CHAIN_TO_CBOR: Readonly<Record<string, number>> = {
  sandbox: 0,
  testnet: 1,
  mainnet: 2,
}
export const KIND_TO_CBOR: Readonly<Record<HandshakeKind, number>> = { handshake: 0 }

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

const KNOWN_KEYS: ReadonlySet<number> = new Set([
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

const INVALID_PACKET = "Invalid handshake packet"

export function encodeInline(packet: HandshakeInlinePacket): string {
  const { format, chain } = splitVersion(packet.version)
  const formatUint = FORMAT_TO_CBOR[format]
  if (formatUint === undefined) throw new WalletError("invariant", `Unknown format: ${format}`)
  const chainUint = CHAIN_TO_CBOR[chain]
  if (chainUint === undefined) throw new WalletError("invariant", `Unknown chain: ${chain}`)
  const kindUint = KIND_TO_CBOR[packet.kind]
  if (kindUint === undefined) throw new WalletError("invariant", `Unknown kind: ${packet.kind}`)

  const map = new Map<number, unknown>()
  map.set(KEY_FORMAT, formatUint)
  map.set(KEY_CHAIN, chainUint)
  map.set(KEY_KIND, kindUint)
  map.set(KEY_XMTP, evmToBytes(packet.xmtpHandle, "invariant"))
  map.set(KEY_UUID, uuidToBytes(packet.uuid, "invariant"))
  if (packet.stealthAddress !== undefined) {
    map.set(KEY_STEALTH, evmToBytes(packet.stealthAddress, "invariant"))
  }
  if (packet.l2Address !== undefined) {
    map.set(KEY_L2, aztecToBytes(packet.l2Address, "invariant"))
  }
  if (packet.time !== undefined) {
    if (!isWireTime(packet.time)) throw new WalletError("invariant", "Invalid time")
    map.set(KEY_TIME, packet.time)
  }
  if (packet.tag !== undefined) map.set(KEY_TAG, asTag(packet.tag, "invariant", "Invalid tag"))

  return toBase64Url(cborEncode(map))
}

export function decodeInline(b64url: string): HandshakeInlinePacket {
  try {
    return decodeStrict(b64url)
  } catch (err) {
    if (err instanceof WalletError && err.code === "connect.invalid") throw err
    throw new WalletError("connect.invalid", INVALID_PACKET, { cause: err })
  }
}

function decodeStrict(b64url: string): HandshakeInlinePacket {
  const bytes = fromBase64Url(b64url)

  let decoded: unknown
  try {
    decoded = cborDecode(bytes)
  } catch {
    throw new WalletError("connect.invalid", INVALID_PACKET)
  }

  const keys = allKeys(decoded)
  for (const k of keys) {
    if (!KNOWN_KEYS.has(k)) throw new WalletError("connect.invalid", INVALID_PACKET)
  }

  const format = CBOR_TO_FORMAT[asUint(readRequired(decoded, KEY_FORMAT))]
  const chain = CBOR_TO_CHAIN[asUint(readRequired(decoded, KEY_CHAIN))]
  const kind = CBOR_TO_KIND[asUint(readRequired(decoded, KEY_KIND))]
  if (format === undefined || chain === undefined || kind === undefined) {
    throw new WalletError("connect.invalid", INVALID_PACKET)
  }

  const xmtpHandle = bytesToEvm(readRequired(decoded, KEY_XMTP))
  const uuid = bytesToUuid(readRequired(decoded, KEY_UUID))

  const packet: HandshakeInlinePacket = {
    version: `${format}:${chain}`,
    kind,
    xmtpHandle,
    uuid,
  }

  const stealth = readOptional(decoded, KEY_STEALTH)
  if (stealth !== undefined) packet.stealthAddress = bytesToEvm(stealth)

  const l2 = readOptional(decoded, KEY_L2)
  if (l2 !== undefined) packet.l2Address = bytesToAztec(l2)

  const time = readOptional(decoded, KEY_TIME)
  if (time !== undefined) {
    if (!isWireTime(time)) throw new WalletError("connect.invalid", INVALID_PACKET)
    packet.time = time
  }

  const tag = readOptional(decoded, KEY_TAG)
  if (tag !== undefined) packet.tag = asTag(tag, "connect.invalid", INVALID_PACKET)

  return packet
}

function allKeys(decoded: unknown): number[] {
  if (decoded instanceof Map) {
    return [...decoded.keys()].map(toKeyNumber)
  }
  if (decoded !== null && typeof decoded === "object" && !Array.isArray(decoded)) {
    return Object.keys(decoded).map(toKeyNumber)
  }
  throw new WalletError("connect.invalid", INVALID_PACKET)
}

function toKeyNumber(k: unknown): number {
  const n = Number(k)
  if (!Number.isInteger(n)) throw new WalletError("connect.invalid", INVALID_PACKET)
  return n
}

function readField(decoded: unknown, key: number): unknown {
  if (decoded instanceof Map) return decoded.get(key)
  if (decoded !== null && typeof decoded === "object") {
    return (decoded as Record<string, unknown>)[String(key)]
  }
  throw new WalletError("connect.invalid", INVALID_PACKET)
}

function readRequired(decoded: unknown, key: number): unknown {
  const value = readField(decoded, key)
  if (value === undefined || value === null)
    throw new WalletError("connect.invalid", INVALID_PACKET)
  return value
}

function readOptional(decoded: unknown, key: number): unknown {
  const value = readField(decoded, key)
  return value === null ? undefined : value
}

function evmToBytes(addr: string, code: ErrorCode): Uint8Array {
  let checked: `0x${string}`
  try {
    checked = getAddress(addr)
  } catch {
    throw new WalletError(code, "Invalid EVM address")
  }
  const bytes = hexToBytes(checked)
  if (bytes.length !== EVM_SIZE || isAllZero(bytes))
    throw new WalletError(code, "Invalid EVM address")
  return bytes
}

function bytesToEvm(value: unknown): string {
  const bytes = asBytes(value, EVM_SIZE)
  if (isAllZero(bytes)) throw new WalletError("connect.invalid", INVALID_PACKET)
  return getAddress(bytesToHex(bytes))
}

function aztecToBytes(addr: string, code: ErrorCode): Uint8Array {
  let a: AztecAddress
  try {
    a = AztecAddress.fromStringUnsafe(addr)
  } catch {
    throw new WalletError(code, "Invalid L2 address")
  }
  if (a.isZero()) throw new WalletError(code, "Invalid L2 address")
  return Uint8Array.from(a.toBuffer())
}

function bytesToAztec(value: unknown): string {
  const bytes = asBytes(value, AZTEC_SIZE)
  let a: AztecAddress
  try {
    a = AztecAddress.fromBuffer(Buffer.from(bytes))
  } catch {
    throw new WalletError("connect.invalid", INVALID_PACKET)
  }
  if (a.isZero()) throw new WalletError("connect.invalid", INVALID_PACKET)
  return a.toString()
}

function asTag(value: unknown, code: ErrorCode, detail: string): string {
  if (typeof value !== "string" || normalizeTag(value) !== value) {
    throw new WalletError(code, detail)
  }
  return value
}

function uuidToBytes(uuid: string, code: ErrorCode): Uint8Array {
  if (typeof uuid !== "string" || !UUID_V4.test(uuid)) {
    throw new WalletError(code, "Invalid uuid (expected UUID v4)")
  }
  return hexToBytes(`0x${uuid.replaceAll("-", "").toLowerCase()}`)
}

function bytesToUuid(value: unknown): string {
  const hex = bytesToHex(asBytes(value, UUID_SIZE)).slice(2)
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20,
  )}-${hex.slice(20)}`
  if (!UUID_V4.test(uuid)) throw new WalletError("connect.invalid", INVALID_PACKET)
  return uuid
}

function asBytes(value: unknown, expectedLen: number): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new WalletError("connect.invalid", INVALID_PACKET)
  if (value.length !== expectedLen) throw new WalletError("connect.invalid", INVALID_PACKET)
  return value
}

function asUint(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new WalletError("connect.invalid", INVALID_PACKET)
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
  if (typeof version !== "string") throw new WalletError("invariant", "Invalid version")
  const idx = version.indexOf(":")
  if (idx <= 0 || idx === version.length - 1) throw new WalletError("invariant", "Invalid version")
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
  if (typeof b64url !== "string" || b64url.length === 0)
    throw new WalletError("connect.invalid", INVALID_PACKET)
  if (!/^[A-Za-z0-9_-]+$/.test(b64url)) throw new WalletError("connect.invalid", INVALID_PACKET)
  let b64 = b64url.replace(/-/g, "+").replace(/_/g, "/")
  while (b64.length % 4) b64 += "="
  return Uint8Array.from(Buffer.from(b64, "base64"))
}
