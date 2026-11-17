import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { describe, expect, it } from "vitest"
import {
  encodeRequestInline,
  pinsRequester,
  readRequestLink,
  standingPacket,
  validateRequestPacket,
  type RequestInlinePacket,
} from "../../src/index.js"

const ROLLUP = "0xrollup"
const L2_TOKEN = `0x${"1b".repeat(32)}`
const NOW = 1_800_000_000_000
const FIELD_ID = `0x${"0a".repeat(32)}`
const ADA = `0x${"2c".repeat(32)}`

function packet(overrides: Partial<RequestInlinePacket> = {}): RequestInlinePacket {
  return {
    requestId: FIELD_ID,
    requesterTag: "alice",
    amountAtomic: 1_000_000n,
    networkId: ROLLUP,
    tokenAddress: L2_TOKEN,
    tokenDecimals: 6,
    ...overrides,
  }
}

const env = { rollupAddress: ROLLUP, l2Token: L2_TOKEN, requireTokenAddress: false }

describe("validateRequestPacket", () => {
  it("passes a valid v3 packet", () => {
    expect(validateRequestPacket(packet(), env, NOW)).toBeNull()
  })

  it("flags expiry, wrong network, and wrong token", () => {
    expect(validateRequestPacket(packet({ expiresAt: NOW - 1 }), env, NOW)).toBe("expired")
    expect(validateRequestPacket(packet({ networkId: "0xother" }), env, NOW)).toBe("wrongNetwork")
    expect(validateRequestPacket(packet({ tokenAddress: `0x${"2c".repeat(32)}` }), env, NOW)).toBe(
      "wrongToken",
    )
  })

  it("token compare is case-insensitive", () => {
    const upper = { ...env, l2Token: L2_TOKEN.toUpperCase().replace("0X", "0x") }
    expect(validateRequestPacket(packet(), upper, NOW)).toBeNull()
  })

  it("legacy packet (no tokenAddress): tolerated with-account, rejected accountless", () => {
    const legacy = packet({ tokenAddress: undefined })
    expect(validateRequestPacket(legacy, env, NOW)).toBeNull()
    expect(validateRequestPacket(legacy, { ...env, requireTokenAddress: true }, NOW)).toBe(
      "legacyUnverifiable",
    )
  })

  it("a Receive code is for the payer's own network and token, and still expires", () => {
    const code = packet({ compact: true, networkId: "", tokenAddress: undefined })
    expect(validateRequestPacket(code, { ...env, requireTokenAddress: true }, NOW)).toBeNull()
    expect(validateRequestPacket({ ...code, expiresAt: NOW - 1 }, env, NOW)).toBe("expired")
  })
})

describe("readRequestLink", () => {
  const fragment = encodeRequestInline(packet({ requesterTag: "ada", requesterAddress: ADA }))

  it("reads a link's request, as its fragment carries it", () => {
    expect(readRequestLink({ fragment })).toEqual({
      packet: expect.objectContaining({
        requestId: FIELD_ID,
        requesterTag: "ada",
        requesterAddress: ADA,
      }),
      standing: false,
    })
  })

  it("reads a pay page whose fragment asks for its own payee, in any case", () => {
    expect(readRequestLink({ tag: "Ada", fragment })?.packet.requesterTag).toBe("ada")
  })

  it("reads a bare pay page as a standing request for any amount to its payee", () => {
    const read = readRequestLink({ tag: "@Ada" })
    expect(read).toEqual({
      packet: expect.objectContaining({ requesterTag: "ada", amountAtomic: 0n, networkId: "" }),
      standing: true,
    })
  })

  it.each([
    ["nothing", {}],
    ["a fragment that does not decode", { fragment: "not-a-request" }],
    ["a pay page whose fragment asks for another payee", { tag: "bob", fragment }],
    ["a pay page whose tag no wallet can hold", { tag: "bad tag!" }],
    [
      "a fragment whose tag no wallet can hold",
      { fragment: encodeRequestInline(packet({ requesterTag: "-ada" })) },
    ],
  ])("reads no request from %s", (_, link) => {
    expect(readRequestLink(link)).toBeNull()
  })
})

describe("standingPacket", () => {
  it("gives each pay page visit its own request id, a field a link can carry", () => {
    const first = standingPacket("ada")
    expect(standingPacket("ada").requestId).not.toBe(first.requestId)
    expect(BigInt(first.requestId)).toBeLessThan(Fr.MODULUS)
    expect(() =>
      encodeRequestInline({ ...first, networkId: ROLLUP, tokenAddress: L2_TOKEN }),
    ).not.toThrow()
  })
})

describe("pinsRequester", () => {
  it("matches a full address or a code's first bytes, in any case", () => {
    expect(pinsRequester(ADA, ADA)).toBe(true)
    expect(pinsRequester(ADA.slice(0, 18).toUpperCase().replace("0X", "0x"), ADA)).toBe(true)
    expect(pinsRequester(`0x${"3d".repeat(8)}`, ADA)).toBe(false)
  })
})
