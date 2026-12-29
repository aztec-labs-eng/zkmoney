/**
 * What the wallet's Noticeboard posts about payment requests hold: a CBOR array of a format, a type
 * and the type's fields. A request goes to its payer, with a copy for the requester's next device. A
 * tagged share of a split names the split's link, whose record holds the rest. A decline takes effect at
 * once, so it goes from account to account, which proves its sender. "I paid another way" can come from
 * someone with no account, under a tag of the request's id, and the requester confirms it.
 *
 * Anyone can post under an account's tag, so decode is fail-closed: anything else is undefined.
 */
import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { base64UrlToBytes, bytesToBase64Url, LINK_SEED_BYTES } from "@obsidion/sdk"
import { bytesToHex, hexToBytes, type Hex } from "viem"
import { normalizeTag } from "../../utils/normalizeTag"
import {
  decodeRequestInline,
  encodeRequestInline,
  type RequestInlinePacket,
} from "./requestInlineCodec"

export type RequestMessage =
  | { type: "request"; request: RequestInlinePacket }
  /** "to" is whom the request went to. A tag can move to another address later. */
  | {
      type: "ownCopy"
      request: Omit<RequestInlinePacket, "requesterTag">
      to: { tag: string; address: string }
    }
  | { type: "splitShare"; splitSeed: Uint8Array; share: number }
  | { type: "declined"; requestId: string }
  | { type: "paidAnotherWay"; method: number }

const FORMAT = 1
const TYPES = { request: 1, ownCopy: 2, splitShare: 3, declined: 4, paidAnotherWay: 5 } as const

const packetBytes = (request: RequestInlinePacket) => base64UrlToBytes(encodeRequestInline(request))

export function encodeRequestMessage(message: RequestMessage): Uint8Array {
  return new Uint8Array(cborEncode([FORMAT, TYPES[message.type], ...fieldsOf(message)]))
}

function fieldsOf(message: RequestMessage): unknown[] {
  switch (message.type) {
    case "request":
      return [packetBytes(message.request)]
    case "ownCopy":
      // The packet names the payer in the requester's place, or the longest copy would not fit.
      return [
        packetBytes({ ...message.request, requesterTag: message.to.tag }),
        hexToBytes(message.to.address as Hex),
      ]
    case "splitShare":
      return [message.splitSeed, message.share]
    case "declined":
      return [hexToBytes(message.requestId as Hex)]
    case "paidAnotherWay":
      return [message.method]
  }
}

export function decodeRequestMessage(bytes: Uint8Array): RequestMessage | undefined {
  try {
    const decoded: unknown = cborDecode(bytes)
    if (!Array.isArray(decoded) || decoded[0] !== FORMAT) return undefined
    const [, type, ...fields] = decoded as unknown[]
    return messageOf(type, fields)
  } catch {
    return undefined
  }
}

function messageOf(type: unknown, fields: unknown[]): RequestMessage | undefined {
  const [a, b] = fields
  switch (type) {
    case TYPES.request:
      return fields.length === 1 && a instanceof Uint8Array
        ? { type: "request", request: decodeRequestInline(bytesToBase64Url(a)) }
        : undefined
    case TYPES.ownCopy:
      return fields.length === 2 && a instanceof Uint8Array && isField(b)
        ? ownCopyOf(decodeRequestInline(bytesToBase64Url(a)), bytesToHex(b))
        : undefined
    case TYPES.splitShare:
      return fields.length === 2 &&
        a instanceof Uint8Array &&
        a.length === LINK_SEED_BYTES &&
        isByte(b)
        ? { type: "splitShare", splitSeed: new Uint8Array(a), share: b }
        : undefined
    case TYPES.declined:
      return fields.length === 1 && isField(a)
        ? { type: "declined", requestId: bytesToHex(a) }
        : undefined
    case TYPES.paidAnotherWay:
      return fields.length === 1 && isByte(a) && a > 0
        ? { type: "paidAnotherWay", method: a }
        : undefined
    default:
      return undefined
  }
}

function ownCopyOf(
  { requesterTag: tag, ...request }: RequestInlinePacket,
  address: string,
): RequestMessage | undefined {
  return normalizeTag(tag) === tag ? { type: "ownCopy", request, to: { tag, address } } : undefined
}

const isField = (value: unknown): value is Uint8Array =>
  value instanceof Uint8Array && value.length === 32

const isByte = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xff
