import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import { MAX_ACCOUNT_MESSAGE_BYTES, TRANSFER_MEMO_MAX_BYTES } from "@obsidion/sdk"
import { encode } from "cbor-x"
import { describe, expect, it } from "vitest"
import {
  decodeRequestInline,
  decodeRequestMessage,
  encodeRequestInline,
  encodeRequestMessage,
  type RequestMessage,
} from "../../src/core/paymentRequest"

const request = decodeRequestInline(
  encodeRequestInline({
    requestId: `0x${"0a".repeat(32)}`,
    requesterTag: "alice",
    amountAtomic: 25n,
    networkId: "0xrollup",
    note: "Dinner",
    tokenAddress: `0x${"1b".repeat(32)}`,
  }),
)
const { requesterTag: _, ...copied } = request
const bobAddress = `0x${"2c".repeat(32)}`
const splitSeed = new Uint8Array(16).fill(7)

const messages: RequestMessage[] = [
  { type: "request", request },
  { type: "ownCopy", request: copied, to: { tag: "bob", address: bobAddress } },
  { type: "splitShare", splitSeed, share: 3 },
  { type: "declined", requestId: request.requestId },
  { type: "paidAnotherWay", method: 2 },
]

describe("request messages", () => {
  it.each(messages)("reads back a $type message", (message) => {
    expect(decodeRequestMessage(encodeRequestMessage(message))).toEqual(message)
  })

  it("fits the longest request to a person, and its own copy, in a post", () => {
    const longestTag = "a".repeat(MAX_TAG_LENGTH)
    const longest = {
      ...request,
      requesterTag: longestTag,
      networkId: `0x${"ab".repeat(20)}`,
      note: "n".repeat(TRANSFER_MEMO_MAX_BYTES),
      expiresAt: Date.now(),
    }

    const sizes = [
      encodeRequestMessage({ type: "request", request: longest }).length,
      encodeRequestMessage({
        type: "ownCopy",
        request: longest,
        to: { tag: longestTag, address: bobAddress },
      }).length,
    ]

    expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_ACCOUNT_MESSAGE_BYTES)
  })

  // Anyone can post under an account's tag, so these bytes can be anything.
  it.each([
    ["bytes that are not CBOR", new Uint8Array([0xff, 0x00])],
    ["no bytes", new Uint8Array()],
    ["a newer format", encode([2, 4])],
    ["an unknown type", encode([1, 99])],
    ["a request that does not decode", encode([1, 1, new Uint8Array([1, 2, 3])])],
    [
      "a copy to something that is no tag",
      encodeRequestMessage({
        type: "ownCopy",
        request,
        to: { tag: "Not A Tag", address: bobAddress },
      }),
    ],
    ["a split seed of the wrong length", encode([1, 3, new Uint8Array(15), 0])],
    ["a share that is no index", encode([1, 3, splitSeed, -1])],
    ["a decline of no request", encode([1, 4])],
    ["a decline with a short request id", encode([1, 4, new Uint8Array(31)])],
    ["a pay method of 0", encode([1, 5, 0])],
  ])("reads nothing from %s", (_, bytes) => {
    expect(decodeRequestMessage(new Uint8Array(bytes))).toBeUndefined()
  })
})
