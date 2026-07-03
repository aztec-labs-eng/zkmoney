import { describe, it, expect } from "vitest"
import { encode as cborEncode } from "cbor-x"
import { Buffer } from "buffer"
import { Fr } from "@aztec/aztec.js/fields"
import { encodePaylinkInline, decodePaylinkInline } from "./paylinkInlineCodec.js"
import type { PaylinkParams } from "../PaylinkService.js"
import { derivePaylinkKeys } from "./paylinkKeys.js"

// pnpm test src/services/paylink/paylinkInlineCodec.test.ts

const toBase64Url = (b64: string) => b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const fromBase64Url = (u: string) => {
  let s = u.replace(/-/g, "+").replace(/_/g, "/")
  while (s.length % 4) s += "="
  return s
}
const encMap = (m: Map<number, unknown>) =>
  toBase64Url(Buffer.from(cborEncode(m)).toString("base64"))

// Every paylink carries a tagging public key (separate tagging secret per link), so the
// codec always encodes/decodes it. Derive one real Grumpkin point to reuse across cases.
const TAGGING_PUBLIC_KEY = (await derivePaylinkKeys()).publicKeys.masterTaggingPublicKey

function makeParams(overrides: Partial<PaylinkParams> = {}): PaylinkParams {
  return {
    secret: Fr.random(),
    initHash: Fr.random(),
    txHash: Fr.random().toString(),
    paylinkType: "paylinkDirect",
    amount: 1_000_000_000_000_000_000n,
    commitment: undefined,
    taggingPublicKey: TAGGING_PUBLIC_KEY,
    ...overrides,
  }
}

function expectRoundTrip(params: PaylinkParams) {
  const decoded = decodePaylinkInline(encodePaylinkInline(params))
  expect(decoded.secret.toString()).toBe(params.secret.toString())
  expect(decoded.initHash.toString()).toBe(params.initHash.toString())
  expect(Fr.fromString(decoded.txHash).toString()).toBe(Fr.fromString(params.txHash).toString())
  expect(decoded.paylinkType).toBe(params.paylinkType)
  expect(decoded.amount).toBe(params.amount)
  expect(decoded.taggingPublicKey?.equals(params.taggingPublicKey)).toBe(true)
  return decoded
}

describe("paylinkInlineCodec", () => {
  it("round-trips each flavor", () => {
    expectRoundTrip(makeParams({ paylinkType: "paylinkDirect" }))
    const commitment = Fr.random()
    for (const paylinkType of ["paylinkEmail", "paylinkTwitter", "paylinkZKPName"]) {
      const decoded = expectRoundTrip(makeParams({ paylinkType, commitment }))
      expect(decoded.commitment?.toString()).toBe(commitment.toString())
    }
  })

  it("round-trips amount boundaries (0, typical, max u128)", () => {
    for (const amount of [0n, 1n, 1_000_000n, (1n << 128n) - 1n]) {
      expect(decodePaylinkInline(encodePaylinkInline(makeParams({ amount }))).amount).toBe(amount)
    }
  })

  it("rejects an amount outside u128 range when encoding", () => {
    expect(() => encodePaylinkInline(makeParams({ amount: 1n << 128n }))).toThrow()
  })

  it("round-trips the plaintext claim email and omits it when absent", () => {
    const params = makeParams({
      paylinkType: "paylinkEmail",
      commitment: Fr.random(),
      email: "alice@example.com",
    })
    expect(decodePaylinkInline(encodePaylinkInline(params)).email).toBe("alice@example.com")
    expect(decodePaylinkInline(encodePaylinkInline(makeParams())).email).toBeUndefined()
  })

  it("rejects an oversized email when encoding (bytes, not chars)", () => {
    expect(() =>
      encodePaylinkInline(makeParams({ email: `${"a".repeat(60)}@example.com` })),
    ).toThrow()
    // 33 two-byte chars = 66 UTF-8 bytes > EMAIL_LEN despite only 33 chars
    expect(() => encodePaylinkInline(makeParams({ email: "é".repeat(33) }))).toThrow()
  })

  it("omits commitment when absent or zero (direct)", () => {
    expect(
      decodePaylinkInline(encodePaylinkInline(makeParams({ commitment: undefined }))).commitment,
    ).toBeUndefined()
    expect(
      decodePaylinkInline(encodePaylinkInline(makeParams({ commitment: Fr.ZERO }))).commitment,
    ).toBeUndefined()
  })

  it("keeps the payload only in the fragment and QR-friendly in size", () => {
    const fragment = encodePaylinkInline(
      makeParams({ paylinkType: "paylinkEmail", commitment: Fr.random() }),
    )
    expect(fragment).not.toMatch(/[+/=]/) // base64url, no padding
    expect(fragment.length).toBeLessThan(340) // worst case: identity flavor + commitment + tagging key
  })

  it("carries the tagging public key the link needs to reconstruct the address", async () => {
    const taggingPublicKey = (await derivePaylinkKeys()).publicKeys.masterTaggingPublicKey
    const fragment = encodePaylinkInline(makeParams({ taggingPublicKey }))
    expect(fragment).not.toMatch(/[+/=]/)
    // One Grumpkin point (64 bytes), not the full 256-byte PublicKeys struct.
    expect(fragment.length).toBeLessThan(300)
    expectRoundTrip(makeParams({ taggingPublicKey }))
  })

  it("decodes paylinkType via the pinned int map", () => {
    // Map values, not TS enum order: 0->direct, 1->email, 2->twitter, 3->zkpName
    expect(
      decodePaylinkInline(encodePaylinkInline(makeParams({ paylinkType: "paylinkTwitter" })))
        .paylinkType,
    ).toBe("paylinkTwitter")
  })

  describe("fails closed", () => {
    const base = () => {
      const m = new Map<number, unknown>()
      m.set(1, 1) // format
      m.set(2, 0) // type = direct
      m.set(3, Fr.random().toBuffer())
      m.set(4, Fr.random().toBuffer())
      m.set(5, Fr.random().toBuffer())
      m.set(6, Buffer.alloc(16))
      m.set(8, Buffer.alloc(64)) // tagging public key
      return m
    }

    it("rejects an oversized fragment before decoding", () => {
      const big = toBase64Url(Buffer.alloc(600).toString("base64"))
      expect(() => decodePaylinkInline(big)).toThrow("Invalid paylink link")
    })

    it("rejects malformed base64url / non-CBOR bytes", () => {
      expect(() => decodePaylinkInline("!!!not base64!!!")).toThrow("Invalid paylink link")
      expect(() =>
        decodePaylinkInline(toBase64Url(Buffer.from([0x01, 0x02, 0x03]).toString("base64"))),
      ).toThrow("Invalid paylink link")
    })

    it("rejects an unknown format version", () => {
      const m = base()
      m.set(1, 99)
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects an unknown paylink type int", () => {
      const m = base()
      m.set(2, 7)
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects a wrong field byte length", () => {
      const m = base()
      m.set(3, Buffer.alloc(31)) // secret too short
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects a missing required key", () => {
      const m = base()
      m.delete(5) // txHash
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects a non-string or oversized email", () => {
      const m = base()
      m.set(9, Buffer.alloc(10)) // email must be a CBOR string
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
      m.set(9, "a".repeat(65)) // > EMAIL_LEN bytes
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects a missing tagging public key", () => {
      const m = base()
      m.delete(8)
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects a truncated fragment", () => {
      const good = encodePaylinkInline(makeParams())
      const rawHalf = Buffer.from(fromBase64Url(good), "base64").subarray(0, 10)
      const truncated = toBase64Url(Buffer.from(rawHalf).toString("base64"))
      expect(() => decodePaylinkInline(truncated)).toThrow("Invalid paylink link")
    })
  })
})
