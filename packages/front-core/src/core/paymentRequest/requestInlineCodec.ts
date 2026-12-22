import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { Buffer } from "buffer"
import { plainText } from "@obsidion/core/text"
import { WalletError } from "../../engine/errors"
import { MAX_PAY_METHODS, type PayDetailsRef } from "../payDetails/payDetailsCodec"

export interface RequestInlinePacket {
  requestId: string
  requesterTag: string
  amountAtomic: bigint
  tokenSymbol?: string
  note?: string
  expiresAt?: number
  networkId: string
  tokenDecimals?: number
  tokenAddress?: string
  requesterAddress?: string
  sipaAddress?: string
  sipaPreimage?: SipaLinkPreimage
  compact?: boolean
  requesterPin?: string
  sipaDeployment?: string
  payDetails?: PayDetailsRef
}

export interface SipaLinkPreimage {
  intentHash: string
  recovery: string
}

const FORMAT = 3
const FORMAT_CODE = 4
const SUPPORTED_FORMATS: ReadonlySet<number> = new Set([1, 2, 3, FORMAT_CODE])

const KEY_FORMAT = 1
const KEY_REQUEST_ID = 2
const KEY_REQUESTER_TAG = 3
const KEY_AMOUNT = 4
const KEY_TOKEN_SYMBOL = 5
const KEY_NOTE = 6
const KEY_EXPIRES_AT = 7
const KEY_NETWORK_ID = 8
const KEY_DECIMALS = 9
const KEY_TOKEN_ADDRESS = 10
const KEY_REQUESTER_ADDRESS = 11
const KEY_SIPA_ADDRESS = 12
const KEY_SIPA_PREIMAGE = 13
const KEY_SIPA_DEPLOYMENT = 14
const KEY_PAY_DETAILS = 15

const KNOWN_KEYS_LEGACY: ReadonlySet<number> = new Set([
  KEY_FORMAT,
  KEY_REQUEST_ID,
  KEY_REQUESTER_TAG,
  KEY_AMOUNT,
  KEY_TOKEN_SYMBOL,
  KEY_NOTE,
  KEY_EXPIRES_AT,
  KEY_NETWORK_ID,
  KEY_DECIMALS,
])
const KNOWN_KEYS_V3: ReadonlySet<number> = new Set([
  ...KNOWN_KEYS_LEGACY,
  KEY_TOKEN_ADDRESS,
  KEY_REQUESTER_ADDRESS,
  KEY_SIPA_ADDRESS,
  KEY_SIPA_PREIMAGE,
  KEY_PAY_DETAILS,
])

const KNOWN_KEYS_CODE: ReadonlySet<number> = new Set([
  KEY_FORMAT,
  KEY_REQUEST_ID,
  KEY_REQUESTER_TAG,
  KEY_REQUESTER_ADDRESS,
  KEY_AMOUNT,
  KEY_NOTE,
  KEY_EXPIRES_AT,
  KEY_DECIMALS,
  KEY_SIPA_ADDRESS,
  KEY_SIPA_DEPLOYMENT,
  KEY_PAY_DETAILS,
])

const MAX_FRAGMENT_BYTES = 512
const AMOUNT_BYTES = 16
const FIELD_BYTES = 32
const ETH_ADDRESS_BYTES = 20
const HASH_BYTES = 32
const DEPLOYMENT_TAG_BYTES = 4
const REQUESTER_PIN_BYTES = 8
const PAY_DETAILS_SEED_BYTES = 16
const BN254_FR_MODULUS = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n

const INVALID_LINK = "Invalid payment-request link"

export function randomCodeRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(AMOUNT_BYTES))
  bytes[0] |= 1
  return `0x${"00".repeat(FIELD_BYTES - AMOUNT_BYTES)}${Buffer.from(bytes).toString("hex")}`
}

export function encodeRequestInline(packet: RequestInlinePacket): string {
  if (packet.compact) return encodeCode(packet)
  if (!packet.requestId) throw new WalletError("invariant", "Missing requestId")
  if (!packet.requesterTag) throw new WalletError("invariant", "Missing requesterTag")
  if (!packet.networkId) throw new WalletError("invariant", "Missing networkId")
  if (!packet.tokenAddress) throw new WalletError("invariant", "Missing tokenAddress")

  const map = new Map<number, unknown>()
  map.set(KEY_FORMAT, FORMAT)
  map.set(KEY_REQUEST_ID, hexToFieldBytes(packet.requestId))
  map.set(KEY_REQUESTER_TAG, packet.requesterTag)
  map.set(KEY_AMOUNT, amountToBytes(packet.amountAtomic))
  map.set(KEY_NETWORK_ID, packet.networkId)
  map.set(KEY_TOKEN_ADDRESS, hexToFieldBytes(packet.tokenAddress))
  if (packet.requesterAddress !== undefined) {
    map.set(KEY_REQUESTER_ADDRESS, hexToFieldBytes(packet.requesterAddress))
  }
  if (packet.sipaAddress !== undefined) {
    map.set(KEY_SIPA_ADDRESS, hexToAddressBytes(packet.sipaAddress))
  }
  if (packet.sipaPreimage !== undefined) {
    if (packet.sipaAddress === undefined)
      throw new WalletError("invariant", "sipaPreimage without sipaAddress")
    map.set(KEY_SIPA_PREIMAGE, preimageToBytes(packet.sipaPreimage))
  }
  if (packet.payDetails !== undefined) {
    map.set(KEY_PAY_DETAILS, payDetailsToBytes(packet.payDetails))
  }
  if (packet.tokenSymbol !== undefined) map.set(KEY_TOKEN_SYMBOL, packet.tokenSymbol)
  if (packet.note !== undefined) map.set(KEY_NOTE, packet.note)
  if (packet.expiresAt !== undefined) {
    if (!isWireTime(packet.expiresAt)) throw new WalletError("invariant", "Invalid expiresAt")
    map.set(KEY_EXPIRES_AT, packet.expiresAt)
  }
  if (packet.tokenDecimals !== undefined) {
    if (!isDecimals(packet.tokenDecimals))
      throw new WalletError("invariant", "Invalid tokenDecimals")
    map.set(KEY_DECIMALS, packet.tokenDecimals)
  }

  return toBase64Url(cborEncode(map))
}

function encodeCode(packet: RequestInlinePacket): string {
  if (!packet.requestId) throw new WalletError("invariant", "Missing requestId")
  if (!packet.requesterTag) throw new WalletError("invariant", "Missing requesterTag")
  const id = BigInt(packet.requestId)
  if (id === 0n || id >= 1n << 128n)
    throw new WalletError("invariant", "requestId does not fit a code")

  const map = new Map<number, unknown>()
  map.set(KEY_FORMAT, FORMAT_CODE)
  map.set(KEY_REQUEST_ID, amountToBytes(id))
  map.set(KEY_REQUESTER_TAG, packet.requesterTag)
  if (packet.requesterAddress !== undefined) {
    map.set(
      KEY_REQUESTER_ADDRESS,
      hexToFieldBytes(packet.requesterAddress).subarray(0, REQUESTER_PIN_BYTES),
    )
  }
  if (packet.amountAtomic > 0n) {
    if (packet.tokenDecimals === undefined || !isDecimals(packet.tokenDecimals))
      throw new WalletError("invariant", "A code's amount needs its decimals")
    const amount = amountToBytes(packet.amountAtomic)
    map.set(KEY_AMOUNT, amount.subarray(amount.findIndex((b) => b !== 0)))
    map.set(KEY_DECIMALS, packet.tokenDecimals)
  }
  if (packet.sipaAddress !== undefined) {
    if (packet.sipaDeployment === undefined)
      throw new WalletError("invariant", "A code's address needs its deployment")
    map.set(KEY_SIPA_ADDRESS, hexToAddressBytes(packet.sipaAddress))
    map.set(KEY_SIPA_DEPLOYMENT, hexToBytes(packet.sipaDeployment, DEPLOYMENT_TAG_BYTES))
  }
  if (packet.payDetails !== undefined) {
    map.set(KEY_PAY_DETAILS, payDetailsToBytes(packet.payDetails))
  }
  if (packet.note !== undefined) map.set(KEY_NOTE, packet.note)
  if (packet.expiresAt !== undefined) {
    if (!isWireTime(packet.expiresAt)) throw new WalletError("invariant", "Invalid expiresAt")
    map.set(KEY_EXPIRES_AT, packet.expiresAt)
  }
  return toBase64Url(cborEncode(map))
}

export function decodeRequestInline(b64url: string): RequestInlinePacket {
  try {
    return decodeStrict(b64url)
  } catch (err) {
    if (err instanceof WalletError && err.code === "request.linkInvalid") throw err
    throw new WalletError("request.linkInvalid", INVALID_LINK, { cause: err })
  }
}

function decodeStrict(b64url: string): RequestInlinePacket {
  const bytes = fromBase64Url(b64url)
  if (bytes.length === 0 || bytes.length > MAX_FRAGMENT_BYTES)
    throw new WalletError("request.linkInvalid", INVALID_LINK)

  let decoded: unknown
  try {
    decoded = cborDecode(bytes)
  } catch {
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  }

  const format = asUint(readRequired(decoded, KEY_FORMAT))
  if (!SUPPORTED_FORMATS.has(format)) throw new WalletError("request.linkInvalid", INVALID_LINK)
  if (format === FORMAT_CODE) return decodeCode(decoded)

  const knownKeys = format >= 3 ? KNOWN_KEYS_V3 : KNOWN_KEYS_LEGACY
  for (const k of allKeys(decoded)) {
    if (!knownKeys.has(k)) throw new WalletError("request.linkInvalid", INVALID_LINK)
  }

  const packet: RequestInlinePacket = {
    requestId:
      format >= 3
        ? fieldBytesToHex(readRequired(decoded, KEY_REQUEST_ID))
        : asString(readRequired(decoded, KEY_REQUEST_ID)),
    requesterTag: asString(readRequired(decoded, KEY_REQUESTER_TAG)),
    amountAtomic: bytesToAmount(asAmountBytes(readRequired(decoded, KEY_AMOUNT))),
    networkId: asString(readRequired(decoded, KEY_NETWORK_ID)),
  }

  if (format >= 3) {
    packet.tokenAddress = fieldBytesToHex(readRequired(decoded, KEY_TOKEN_ADDRESS))
    const requesterAddress = readField(decoded, KEY_REQUESTER_ADDRESS)
    if (requesterAddress !== undefined) packet.requesterAddress = fieldBytesToHex(requesterAddress)
    const sipaAddress = readField(decoded, KEY_SIPA_ADDRESS)
    if (sipaAddress !== undefined) packet.sipaAddress = addressBytesToHex(sipaAddress)
    const preimage = readField(decoded, KEY_SIPA_PREIMAGE)
    if (preimage !== undefined) {
      if (sipaAddress === undefined) throw new WalletError("request.linkInvalid", INVALID_LINK)
      packet.sipaPreimage = bytesToPreimage(preimage)
    }
    const payDetails = readField(decoded, KEY_PAY_DETAILS)
    if (payDetails !== undefined) packet.payDetails = bytesToPayDetails(payDetails)
  }

  const tokenSymbol = readOptional(decoded, KEY_TOKEN_SYMBOL)
  if (tokenSymbol !== undefined) packet.tokenSymbol = asString(tokenSymbol)

  const note = readOptional(decoded, KEY_NOTE)
  if (note !== undefined) packet.note = plainText(asString(note))

  const expiresAt = readOptional(decoded, KEY_EXPIRES_AT)
  if (expiresAt !== undefined) {
    if (!isWireTime(expiresAt)) throw new WalletError("request.linkInvalid", INVALID_LINK)
    packet.expiresAt = expiresAt
  }

  const rawDecimals = readField(decoded, KEY_DECIMALS)
  if (rawDecimals !== undefined) packet.tokenDecimals = asDecimals(rawDecimals)

  return packet
}

function decodeCode(decoded: unknown): RequestInlinePacket {
  for (const k of allKeys(decoded)) {
    if (!KNOWN_KEYS_CODE.has(k)) throw new WalletError("request.linkInvalid", INVALID_LINK)
  }
  const id = readRequired(decoded, KEY_REQUEST_ID)
  if (!(id instanceof Uint8Array) || id.length !== AMOUNT_BYTES)
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  const packet: RequestInlinePacket = {
    requestId: bytesToHex(
      Buffer.concat([Buffer.alloc(FIELD_BYTES - AMOUNT_BYTES), id]),
      FIELD_BYTES,
    ),
    requesterTag: asString(readRequired(decoded, KEY_REQUESTER_TAG)),
    amountAtomic: 0n,
    networkId: "",
    compact: true,
  }
  const amount = readField(decoded, KEY_AMOUNT)
  if (amount !== undefined) {
    if (
      !(amount instanceof Uint8Array) ||
      amount.length === 0 ||
      amount.length > AMOUNT_BYTES ||
      amount[0] === 0
    )
      throw new WalletError("request.linkInvalid", INVALID_LINK)
    packet.amountAtomic = bytesToAmount(amount)
    packet.tokenDecimals = asDecimals(readRequired(decoded, KEY_DECIMALS))
  } else if (readField(decoded, KEY_DECIMALS) !== undefined) {
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  }
  const pin = readField(decoded, KEY_REQUESTER_ADDRESS)
  if (pin !== undefined) {
    if (!(pin instanceof Uint8Array) || pin.length !== REQUESTER_PIN_BYTES)
      throw new WalletError("request.linkInvalid", INVALID_LINK)
    packet.requesterPin = `0x${Buffer.from(pin).toString("hex")}`
  }
  const sipaAddress = readField(decoded, KEY_SIPA_ADDRESS)
  const deployment = readField(decoded, KEY_SIPA_DEPLOYMENT)
  if ((sipaAddress === undefined) !== (deployment === undefined))
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  if (sipaAddress !== undefined) {
    packet.sipaAddress = addressBytesToHex(sipaAddress)
    packet.sipaDeployment = bytesToHex(deployment, DEPLOYMENT_TAG_BYTES)
  }
  const payDetails = readField(decoded, KEY_PAY_DETAILS)
  if (payDetails !== undefined) packet.payDetails = bytesToPayDetails(payDetails)
  const note = readOptional(decoded, KEY_NOTE)
  if (note !== undefined) packet.note = plainText(asString(note))
  const expiresAt = readOptional(decoded, KEY_EXPIRES_AT)
  if (expiresAt !== undefined) {
    if (!isWireTime(expiresAt)) throw new WalletError("request.linkInvalid", INVALID_LINK)
    packet.expiresAt = expiresAt
  }
  return packet
}

function allKeys(decoded: unknown): number[] {
  if (decoded instanceof Map) return [...decoded.keys()].map(toKeyNumber)
  if (decoded !== null && typeof decoded === "object" && !Array.isArray(decoded)) {
    return Object.keys(decoded).map(toKeyNumber)
  }
  throw new WalletError("request.linkInvalid", INVALID_LINK)
}

function toKeyNumber(k: unknown): number {
  const n = Number(k)
  if (!Number.isInteger(n)) throw new WalletError("request.linkInvalid", INVALID_LINK)
  return n
}

function readField(decoded: unknown, key: number): unknown {
  if (decoded instanceof Map) return decoded.get(key)
  if (decoded !== null && typeof decoded === "object") {
    return (decoded as Record<string, unknown>)[String(key)]
  }
  throw new WalletError("request.linkInvalid", INVALID_LINK)
}

function readRequired(decoded: unknown, key: number): unknown {
  const value = readField(decoded, key)
  if (value === undefined || value === null)
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  return value
}

function readOptional(decoded: unknown, key: number): unknown {
  const value = readField(decoded, key)
  return value === null ? undefined : value
}

function amountToBytes(amount: bigint): Buffer {
  if (amount < 0n || amount >= 1n << 128n)
    throw new WalletError("invariant", "amount out of u128 range")
  const b = Buffer.alloc(AMOUNT_BYTES)
  let x = amount
  for (let i = AMOUNT_BYTES - 1; i >= 0; i--) {
    b[i] = Number(x & 0xffn)
    x >>= 8n
  }
  return b
}

function bytesToAmount(b: Uint8Array): bigint {
  let x = 0n
  for (const byte of b) x = (x << 8n) | BigInt(byte)
  return x
}

function asAmountBytes(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== AMOUNT_BYTES)
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  return value
}

function hexToBytes(hex: string, len: number, max?: bigint): Buffer {
  if (!new RegExp(`^0x[0-9a-fA-F]{${len * 2}}$`).test(hex)) {
    throw new WalletError("invariant", "Invalid hex")
  }
  const v = BigInt(hex)
  if (v === 0n || (max !== undefined && v >= max))
    throw new WalletError("invariant", "Out of range")
  return Buffer.from(hex.slice(2), "hex")
}

function bytesToHex(value: unknown, len: number, max?: bigint): string {
  if (!(value instanceof Uint8Array) || value.length !== len)
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  const v = bytesToAmount(value)
  if (v === 0n || (max !== undefined && v >= max))
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  return `0x${Buffer.from(value).toString("hex")}`
}

const hexToFieldBytes = (hex: string) => hexToBytes(hex, FIELD_BYTES, BN254_FR_MODULUS)
const fieldBytesToHex = (value: unknown) => bytesToHex(value, FIELD_BYTES, BN254_FR_MODULUS)
const hexToAddressBytes = (hex: string) => hexToBytes(hex, ETH_ADDRESS_BYTES)
const addressBytesToHex = (value: unknown) => bytesToHex(value, ETH_ADDRESS_BYTES)

function preimageToBytes(preimage: SipaLinkPreimage): Buffer {
  const recovery = /^0x[0-9a-fA-F]{40}$/.test(preimage.recovery)
    ? hexToAddressBytes(preimage.recovery)
    : hexToBytes(preimage.recovery, HASH_BYTES)
  return Buffer.concat([hexToBytes(preimage.intentHash, HASH_BYTES), recovery])
}

function bytesToPreimage(value: unknown): SipaLinkPreimage {
  const len = value instanceof Uint8Array ? value.length : 0
  if (len !== HASH_BYTES + ETH_ADDRESS_BYTES && len !== 2 * HASH_BYTES)
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  const bytes = value as Uint8Array
  return {
    intentHash: bytesToHex(bytes.subarray(0, HASH_BYTES), HASH_BYTES),
    recovery: bytesToHex(bytes.subarray(HASH_BYTES), len - HASH_BYTES),
  }
}

function payDetailsToBytes(ref: PayDetailsRef): Buffer {
  const ids = ref.methods
  if (
    ids.length === 0 ||
    ids.length > MAX_PAY_METHODS ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !Number.isInteger(id) || id < 1 || id > 255)
  )
    throw new WalletError("invariant", "Invalid pay details methods")
  return Buffer.concat([hexToBytes(ref.seed, PAY_DETAILS_SEED_BYTES), Buffer.from(ids)])
}

function bytesToPayDetails(value: unknown): PayDetailsRef {
  if (
    !(value instanceof Uint8Array) ||
    value.length <= PAY_DETAILS_SEED_BYTES ||
    value.length > PAY_DETAILS_SEED_BYTES + MAX_PAY_METHODS
  )
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  const methods = [...value.subarray(PAY_DETAILS_SEED_BYTES)]
  if (methods.includes(0) || new Set(methods).size !== methods.length)
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  return {
    seed: bytesToHex(value.subarray(0, PAY_DETAILS_SEED_BYTES), PAY_DETAILS_SEED_BYTES),
    methods,
  }
}

function asString(value: unknown): string {
  if (typeof value !== "string" || value.length === 0)
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  return value
}

function asUint(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  }
  return value
}

function isDecimals(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 36
}

function asDecimals(value: unknown): number {
  if (typeof value !== "number" || !isDecimals(value))
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  return value
}

function isWireTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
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
    throw new WalletError("request.linkInvalid", INVALID_LINK)
  if (!/^[A-Za-z0-9_-]+$/.test(b64url)) throw new WalletError("request.linkInvalid", INVALID_LINK)
  let b64 = b64url.replace(/-/g, "+").replace(/_/g, "/")
  while (b64.length % 4) b64 += "="
  return Uint8Array.from(Buffer.from(b64, "base64"))
}
