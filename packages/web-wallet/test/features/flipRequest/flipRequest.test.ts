import { describe, expect, it } from "vitest"
import { encodeRequestInline, decodeRequestInline } from "@obsidion/front-core"
import { flipLandsAt, flipLinkOf, flipWon } from "../../../src/features/flipRequest/flipRequest"

const FLIP_CLASS = `0x${"0f".repeat(32)}`
const REQUESTER = `0x${"2c".repeat(32)}`
const TOKEN = `0x${"1b".repeat(32)}`

const packet = (flipClassId?: string) =>
  decodeRequestInline(
    encodeRequestInline({
      requestId: `0x${"0a".repeat(32)}`,
      requesterTag: "alice",
      requesterAddress: REQUESTER,
      amountAtomic: 20n,
      networkId: "0xrollup",
      tokenAddress: TOKEN,
      flipClassId,
    }),
  )

describe("flipLinkOf", () => {
  it("names the flip a request link offers", () => {
    const link = flipLinkOf(packet(FLIP_CLASS))
    expect(link.classId.toString()).toBe(FLIP_CLASS)
    expect(link.requester.toString()).toBe(REQUESTER)
    expect(link.token.toString()).toBe(TOKEN)
    expect(link.amount).toBe(20n)
  })

  it("refuses a request its requester never opened for a flip", () => {
    expect(() => flipLinkOf(packet())).toThrow(
      expect.objectContaining({ code: "flipRequest.notOptedIn" }),
    )
  })
})

describe("flipWon", () => {
  it("pays the requester on heads and spares the payer on tails", () => {
    expect([flipWon("requester", true), flipWon("requester", false)]).toEqual([true, false])
    expect([flipWon("payer", true), flipWon("payer", false)]).toEqual([false, true])
  })
})

describe("flipLandsAt", () => {
  it("reads a round's time off drand evmnet's genesis, three seconds a round", () => {
    expect(flipLandsAt(1n)).toBe(1_727_521_075_000)
    expect(flipLandsAt(11n) - flipLandsAt(1n)).toBe(30_000)
  })
})
