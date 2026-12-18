/**
 * splitCodec — a split bill as the bytes of its link record, which everyone holding its link reads:
 *
 *   [format, createdAt, note, token, requester, mine, [share, …], payDetails, deposit, cancelled]
 *
 * "createdAt" is in unix seconds. Every amount is the token's base units as minimal big-endian bytes.
 * "token" is [address, decimals, symbol]; "requester" is [tag, L2 address or null], with the name
 * the requester goes by as a third entry when they gave one. A share is
 * [payer, who, amount, state]: "payer" is 1 for a zk.money tag, 2 for a name and 3 for an open place
 * that whoever is not on the list takes, with "who" empty. An amount of zero is "any amount", which
 * only a request's one open share asks: its payer picks the amount. "state" is 0 owed, 1 paid in zk.money or
 * by crypto wallet, 2 paid another way and confirmed by the requester. "payDetails" is
 * [seed, [method id, …]] or null, and "deposit" is [address, deployment tag] or null.
 *
 * The requester publishes a new version whenever a share's state changes, so a payer sees who has
 * paid. Decode is fail-closed: a wrong-typed, empty or oversized field rejects the whole record.
 */
import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { bytesToHex, hexToBytes, numberToHex, type Hex } from "viem"
import { plainText } from "@obsidion/core/text"
import { MAX_LINK_RECORD_BYTES, TRANSFER_MEMO_MAX_BYTES } from "@obsidion/sdk"
import { WalletError } from "../../engine/errors"
import { normalizeTag } from "../../utils/normalizeTag"
import { MAX_METHOD_ID, MAX_PAY_METHODS, type PayDetailsRef } from "../payDetails/payDetailsCodec"

export type SplitPayer = { tag: string } | { name: string } | { open: true }

/** "paid": in zk.money or by crypto wallet. "paidOutside": another way, confirmed by the requester. */
export type ShareState = "owed" | "paid" | "paidOutside"

export interface SplitShare {
  payer: SplitPayer
  /** Base units of the split's token; zero only for any amount (`isAnyAmountRequest`). */
  amountAtomic: bigint
  state: ShareState
}

export interface SplitToken {
  /** 0x-hex, 32 bytes. */
  address: string
  decimals: number
  symbol: string
}

export interface Split {
  /** Epoch ms, to the second. */
  createdAt: number
  /** What it was for; may be empty. */
  note: string
  token: SplitToken
  /**
   * Who is paid: a bare tag, the L2 address a zk.money payer pins it to, and the name the list shows
   * them by, when they gave one.
   */
  requester: { tag: string; address?: string; name?: string }
  /** The requester's own part of the bill, in base units. */
  mineAtomic: bigint
  shares: readonly SplitShare[]
  /** The pay-details record and the methods of it the split shows. */
  payDetails?: PayDetailsRef
  /** The deposit address a crypto wallet pays, and the tag of the deployment it is from. */
  deposit?: { address: string; deployment: string }
  /** The requester stopped asking; nobody pays it any more. */
  cancelled: boolean
}

const FORMAT = 1
const PAYERS = { tag: 1, name: 2, open: 3 } as const
const STATES: readonly ShareState[] = ["owed", "paid", "paidOutside"]
/** The most people a split asks, besides the requester: its record must fit one publish. */
export const MAX_SPLIT_SHARES = 16
/** The longest name a share takes, in UTF-8 bytes. */
export const MAX_SPLIT_NAME_BYTES = 32
const MAX_AMOUNT_BYTES = 16
const MAX_DECIMALS = 36
const MAX_SYMBOL = 12
const SEED_BYTES = 16
const L2_ADDRESS_BYTES = 32
const L1_ADDRESS_BYTES = 20
const DEPLOYMENT_BYTES = 4
const INVALID = "invalid split"

const utf8 = new TextEncoder()
const invalid = (detail: string = INVALID): never => {
  throw new WalletError("split.invalid", detail)
}
const isTag = (value: unknown): value is string =>
  typeof value === "string" && normalizeTag(value) === value
export const isSplitName = (value: string): boolean =>
  value.trim() !== "" && utf8.encode(value).length <= MAX_SPLIT_NAME_BYTES
const isNote = (value: unknown): value is string =>
  typeof value === "string" && utf8.encode(value).length <= TRANSFER_MEMO_MAX_BYTES
const isWay = (id: unknown): id is number =>
  typeof id === "number" && Number.isInteger(id) && id >= 1 && id <= MAX_METHOD_ID
const isDecimals = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_DECIMALS
const isSymbol = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= MAX_SYMBOL

function amountBytes(atomic: bigint, positive: boolean): Uint8Array {
  if (atomic < 0n || (positive && atomic === 0n)) invalid("amount")
  const bytes = atomic === 0n ? new Uint8Array() : hexToBytes(numberToHex(atomic))
  if (bytes.length > MAX_AMOUNT_BYTES) invalid("amount")
  return bytes
}

function hexBytes(hex: string | undefined, length: number): Uint8Array {
  if (!hex || !new RegExp("^0x[0-9a-fA-F]{" + length * 2 + "}$").test(hex)) return invalid("hex")
  return hexToBytes(hex as Hex)
}

/** A split a request link publishes: one open share, and no part of the requester's own. */
export function isSplitRequest(split: Pick<Split, "shares" | "mineAtomic">): boolean {
  const [only, ...rest] = split.shares
  return !!only && rest.length === 0 && "open" in only.payer && split.mineAtomic === 0n
}

/** A request for any amount: its one open share asks zero. Every other share asks more. */
export function isAnyAmountRequest(split: Pick<Split, "shares" | "mineAtomic">): boolean {
  return isSplitRequest(split) && split.shares[0]!.amountAtomic === 0n
}

function encodeShare({ payer, amountAtomic, state }: SplitShare, any: boolean): unknown[] {
  const code = "tag" in payer ? PAYERS.tag : "name" in payer ? PAYERS.name : PAYERS.open
  const who = "tag" in payer ? payer.tag : "name" in payer ? payer.name : ""
  if ("tag" in payer ? !isTag(who) : "name" in payer ? !isSplitName(who) : false) invalid("payer")
  return [code, who, amountBytes(amountAtomic, !any), STATES.indexOf(state)]
}

export function encodeSplit(split: Split): Uint8Array {
  if (split.shares.length === 0 || split.shares.length > MAX_SPLIT_SHARES) invalid("share count")
  if (!isNote(split.note)) invalid("note")
  const any = isAnyAmountRequest(split)
  const { token, requester, payDetails, deposit } = split
  if (!isDecimals(token.decimals) || !isSymbol(token.symbol)) invalid("token")
  if (!isTag(requester.tag)) invalid("requester")
  if (requester.name !== undefined && !isSplitName(requester.name)) invalid("requester name")
  if (
    payDetails &&
    (payDetails.methods.length > MAX_PAY_METHODS || !payDetails.methods.every(isWay))
  )
    invalid("ways")
  const bytes = new Uint8Array(
    cborEncode([
      FORMAT,
      Math.floor(split.createdAt / 1000),
      split.note,
      [hexBytes(token.address, L2_ADDRESS_BYTES), token.decimals, token.symbol],
      [
        requester.tag,
        requester.address ? hexBytes(requester.address, L2_ADDRESS_BYTES) : null,
        ...(requester.name !== undefined ? [requester.name] : []),
      ],
      amountBytes(split.mineAtomic, false),
      split.shares.map((share) => encodeShare(share, any)),
      payDetails ? [hexBytes(payDetails.seed, SEED_BYTES), [...payDetails.methods]] : null,
      deposit
        ? [
            hexBytes(deposit.address, L1_ADDRESS_BYTES),
            hexBytes(deposit.deployment, DEPLOYMENT_BYTES),
          ]
        : null,
      split.cancelled,
    ]),
  )
  if (bytes.length > MAX_LINK_RECORD_BYTES) invalid("too long")
  return bytes
}

function readAmount(value: unknown, positive: boolean): bigint {
  if (!(value instanceof Uint8Array) || value.length > MAX_AMOUNT_BYTES) return invalid()
  if (value.length > 0 && value[0] === 0) invalid()
  const atomic = value.length === 0 ? 0n : BigInt(bytesToHex(value))
  if (positive && atomic === 0n) invalid()
  return atomic
}

function readBytes(value: unknown, length: number): Hex {
  if (!(value instanceof Uint8Array) || value.length !== length) return invalid()
  return bytesToHex(value)
}

function readShare(entry: unknown, any: boolean): SplitShare {
  if (!Array.isArray(entry) || entry.length !== 4) return invalid()
  const [code, who, amount, stateCode] = entry as unknown[]
  const state = typeof stateCode === "number" ? STATES[stateCode] : undefined
  if (!state || typeof who !== "string") return invalid()
  let payer: SplitPayer
  if (code === PAYERS.tag && isTag(who)) payer = { tag: who }
  else if (code === PAYERS.name && isSplitName(who)) payer = { name: plainText(who) }
  else if (code === PAYERS.open && who === "") payer = { open: true }
  else return invalid()
  return { payer, amountAtomic: readAmount(amount, !any), state }
}

/** One open share of zero asks for any amount, so long as the requester has no part of their own. */
function readShares(shares: unknown[], mine: unknown): SplitShare[] {
  const [only] = shares
  const any =
    shares.length === 1 &&
    Array.isArray(only) &&
    only[0] === PAYERS.open &&
    only[2] instanceof Uint8Array &&
    only[2].length === 0 &&
    mine instanceof Uint8Array &&
    mine.length === 0
  return shares.map((share) => readShare(share, any))
}

export function decodeSplit(bytes: Uint8Array): Split {
  if (bytes.length === 0 || bytes.length > MAX_LINK_RECORD_BYTES) invalid()
  let decoded: unknown
  try {
    decoded = cborDecode(bytes)
  } catch (cause) {
    throw new WalletError("split.invalid", INVALID, { cause })
  }
  if (!Array.isArray(decoded) || decoded.length !== 10 || decoded[0] !== FORMAT) invalid()
  const [, seconds, note, token, requester, mine, shares, payDetails, deposit, cancelled] =
    decoded as unknown[]
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 0) invalid()
  if (!isNote(note) || typeof cancelled !== "boolean") invalid()
  if (!Array.isArray(token) || token.length !== 3) invalid()
  const [tokenAddress, decimals, symbol] = token as unknown[]
  if (!isDecimals(decimals) || !isSymbol(symbol)) invalid()
  if (!Array.isArray(requester) || requester.length < 2 || requester.length > 3) invalid()
  const [tag, pin, name] = requester as unknown[]
  if (!isTag(tag) || (name !== undefined && (typeof name !== "string" || !isSplitName(name))))
    invalid()
  if (!Array.isArray(shares) || shares.length === 0 || shares.length > MAX_SPLIT_SHARES) invalid()
  const split: Split = {
    createdAt: (seconds as number) * 1000,
    note: plainText(note as string),
    token: {
      address: readBytes(tokenAddress, L2_ADDRESS_BYTES),
      decimals: decimals as number,
      symbol: plainText(symbol as string),
    },
    requester: {
      tag: tag as string,
      ...(pin !== null && { address: readBytes(pin, L2_ADDRESS_BYTES) }),
      ...(name !== undefined && { name: plainText(name as string) }),
    },
    mineAtomic: readAmount(mine, false),
    shares: readShares(shares as unknown[], mine),
    cancelled: cancelled as boolean,
  }
  if (payDetails !== null) {
    if (!Array.isArray(payDetails) || payDetails.length !== 2) invalid()
    const [seed, ways] = payDetails as unknown[]
    if (!Array.isArray(ways) || ways.length > MAX_PAY_METHODS || !ways.every(isWay)) invalid()
    split.payDetails = { seed: readBytes(seed, SEED_BYTES), methods: ways as number[] }
  }
  if (deposit !== null) {
    if (!Array.isArray(deposit) || deposit.length !== 2) invalid()
    const [address, deployment] = deposit as unknown[]
    split.deposit = {
      address: readBytes(address, L1_ADDRESS_BYTES),
      deployment: readBytes(deployment, DEPLOYMENT_BYTES),
    }
  }
  return split
}
