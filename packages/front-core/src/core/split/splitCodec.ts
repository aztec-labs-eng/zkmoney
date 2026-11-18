/**
 * splitCodec — a split bill as the bytes of its link record: a CBOR array
 * `[format, createdAt, note, mine, [share, …], [way, …], [token, decimals, symbol]]`. `createdAt` is
 * in unix seconds, and every amount is the token's base units as minimal big-endian bytes. A share is
 * `[payer, who, amount, paidOutside]`, where `payer` is 1 for a zk.money tag and 2 for a name. The
 * ways are the pay-details method ids the share links show. The token is the one every share is
 * asked in, its address as bytes, so a new device rebuilds the shares' requests from the record alone.
 *
 * Decode is fail-closed: a wrong-typed, empty or oversized field rejects the whole record.
 */
import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { bytesToHex, hexToBytes, numberToHex, type Hex } from "viem"
import { plainText } from "@obsidion/core/text"
import { MAX_LINK_RECORD_BYTES, TRANSFER_MEMO_MAX_BYTES } from "@obsidion/sdk"
import { normalizeTag } from "../../utils/normalizeTag"
import { MAX_PAY_METHODS } from "../payDetails/payDetailsCodec"

export type SplitPayer = { tag: string } | { name: string }

export interface SplitShare {
  /** A zk.money tag, bare, or the name of someone without one. */
  payer: SplitPayer
  /** Base units of the network's token; more than zero. */
  amountAtomic: bigint
  /** The requester marked it paid outside zk.money. */
  paidOutside: boolean
}

export interface SplitToken {
  /** 0x-hex, 20 or 32 bytes. */
  address: string
  decimals: number
  symbol: string
}

export interface Split {
  /** Epoch ms, to the second. */
  createdAt: number
  /** What it was for; may be empty. */
  note: string
  /** The requester's own part of the bill, in base units. */
  mineAtomic: bigint
  shares: readonly SplitShare[]
  /** The pay-details method ids its share links show. */
  ways: readonly number[]
  token: SplitToken
}

export class SplitDecodeError extends Error {
  constructor() {
    super("Invalid split")
    this.name = "SplitDecodeError"
  }
}

export class SplitEncodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SplitEncodeError"
  }
}

const FORMAT = 1
const PAYER_TAG = 1
const PAYER_NAME = 2
export const MAX_SPLIT_SHARES = 16
export const MAX_SPLIT_NAME = 32
const MAX_AMOUNT_BYTES = 32
const MAX_WAY_ID = 255
const MAX_DECIMALS = 36
const MAX_SYMBOL = 12
const ADDRESS = /^0x([0-9a-f]{40}|[0-9a-f]{64})$/

const utf8 = new TextEncoder()
const isTag = (value: string) => normalizeTag(value) === value
const isName = (value: string) => value.trim() !== "" && value.length <= MAX_SPLIT_NAME
const isNote = (value: string) => utf8.encode(value).length <= TRANSFER_MEMO_MAX_BYTES
const isWay = (id: unknown): id is number =>
  typeof id === "number" && Number.isInteger(id) && id >= 1 && id <= MAX_WAY_ID
const isDecimals = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_DECIMALS
const isSymbol = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= MAX_SYMBOL

function amountBytes(atomic: bigint, positive: boolean): Uint8Array {
  if (atomic < 0n || (positive && atomic === 0n)) throw new SplitEncodeError("Invalid amount")
  const bytes = atomic === 0n ? new Uint8Array() : hexToBytes(numberToHex(atomic))
  if (bytes.length > MAX_AMOUNT_BYTES) throw new SplitEncodeError("Invalid amount")
  return bytes
}

export function encodeSplit(split: Split): Uint8Array {
  if (split.shares.length === 0 || split.shares.length > MAX_SPLIT_SHARES) {
    throw new SplitEncodeError("A split has 1 to 16 shares")
  }
  if (!isNote(split.note)) throw new SplitEncodeError("Invalid note")
  if (split.ways.length > MAX_PAY_METHODS || !split.ways.every(isWay)) {
    throw new SplitEncodeError("Invalid ways")
  }
  const { token } = split
  const address = token.address.toLowerCase()
  if (!ADDRESS.test(address) || !isDecimals(token.decimals) || !isSymbol(token.symbol)) {
    throw new SplitEncodeError("Invalid token")
  }
  const shares = split.shares.map(({ payer, amountAtomic, paidOutside }) => {
    const who = "tag" in payer ? payer.tag : payer.name
    if ("tag" in payer ? !isTag(who) : !isName(who)) throw new SplitEncodeError("Invalid payer")
    return [
      "tag" in payer ? PAYER_TAG : PAYER_NAME,
      who,
      amountBytes(amountAtomic, true),
      paidOutside,
    ]
  })
  const bytes = new Uint8Array(
    cborEncode([
      FORMAT,
      Math.floor(split.createdAt / 1000),
      split.note,
      amountBytes(split.mineAtomic, false),
      shares,
      [...split.ways],
      [hexToBytes(address as Hex), token.decimals, token.symbol],
    ]),
  )
  if (bytes.length > MAX_LINK_RECORD_BYTES) throw new SplitEncodeError("Too long")
  return bytes
}

function readAmount(value: unknown, positive: boolean): bigint {
  if (!(value instanceof Uint8Array) || value.length > MAX_AMOUNT_BYTES) {
    throw new SplitDecodeError()
  }
  const atomic = value.length === 0 ? 0n : BigInt(bytesToHex(value))
  if (positive && atomic === 0n) throw new SplitDecodeError()
  return atomic
}

function readToken(value: unknown): SplitToken {
  if (!Array.isArray(value) || value.length !== 3) throw new SplitDecodeError()
  const [address, decimals, symbol] = value as unknown[]
  if (!(address instanceof Uint8Array) || (address.length !== 20 && address.length !== 32)) {
    throw new SplitDecodeError()
  }
  if (!isDecimals(decimals) || !isSymbol(symbol)) throw new SplitDecodeError()
  return { address: bytesToHex(address), decimals, symbol: plainText(symbol) }
}

function readShare(entry: unknown): SplitShare {
  if (!Array.isArray(entry) || entry.length !== 4) throw new SplitDecodeError()
  const [code, who, amount, paidOutside] = entry as unknown[]
  if (typeof who !== "string" || typeof paidOutside !== "boolean") throw new SplitDecodeError()
  let payer: SplitPayer
  if (code === PAYER_TAG && isTag(who)) payer = { tag: who }
  else if (code === PAYER_NAME && isName(who)) payer = { name: plainText(who) }
  else throw new SplitDecodeError()
  return { payer, amountAtomic: readAmount(amount, true), paidOutside }
}

export function decodeSplit(bytes: Uint8Array): Split {
  if (bytes.length === 0 || bytes.length > MAX_LINK_RECORD_BYTES) throw new SplitDecodeError()
  let decoded: unknown
  try {
    decoded = cborDecode(bytes)
  } catch {
    throw new SplitDecodeError()
  }
  if (!Array.isArray(decoded) || decoded.length !== 7 || decoded[0] !== FORMAT) {
    throw new SplitDecodeError()
  }
  const [, seconds, note, mine, shares, ways, token] = decoded as unknown[]
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 0) {
    throw new SplitDecodeError()
  }
  if (typeof note !== "string" || !isNote(note)) throw new SplitDecodeError()
  if (!Array.isArray(shares) || shares.length === 0 || shares.length > MAX_SPLIT_SHARES) {
    throw new SplitDecodeError()
  }
  if (!Array.isArray(ways) || ways.length > MAX_PAY_METHODS || !ways.every(isWay)) {
    throw new SplitDecodeError()
  }
  return {
    createdAt: seconds * 1000,
    note: plainText(note),
    mineAtomic: readAmount(mine, false),
    shares: shares.map(readShare),
    ways,
    token: readToken(token),
  }
}
