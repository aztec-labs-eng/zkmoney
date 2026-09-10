import { describe, it, expect } from "vitest"
import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { Buffer } from "buffer"
import { Fr } from "@aztec/aztec.js/fields"
import { encodePaylinkInline, decodePaylinkInline } from "./paylinkInlineCodec.js"
import type { PaylinkParams } from "../PaylinkService.js"
import { derivePaylinkKeys } from "./paylinkKeys.js"
import { EMAIL_LEN } from "../../email/utils.js"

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
const TAGGING_PUBLIC_KEY = (
  await derivePaylinkKeys({ secretKey: Fr.random(), taggingSecret: Fr.random() })
).taggingPublicKey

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
  expect(decoded.txHash && Fr.fromString(decoded.txHash).toString()).toBe(
    params.txHash && Fr.fromString(params.txHash).toString(),
  )
  expect(decoded.paylinkType).toBe(params.paylinkType)
  expect(decoded.amount).toBe(params.amount)
  expect(decoded.taggingPublicKey?.equals(params.taggingPublicKey)).toBe(true)
  return decoded
}

describe("paylinkInlineCodec", () => {
  it("round-trips each flavor", () => {
    expectRoundTrip(makeParams({ paylinkType: "paylinkDirect" }))
    const commitment = Fr.random()
    const decoded = expectRoundTrip(makeParams({ paylinkType: "paylinkEmail", commitment }))
    expect(decoded.commitment?.toString()).toBe(commitment.toString())
  })

  it("round-trips without a funding tx hash", () => {
    expect(expectRoundTrip(makeParams({ txHash: undefined })).txHash).toBeUndefined()
  })

  it("round-trips the escrow tag secret, and omits it when absent", () => {
    const escrowTagSecret = TAGGING_PUBLIC_KEY // any Grumpkin point serialises the same way
    const withSecret = expectRoundTrip(makeParams({ escrowTagSecret }))
    expect(withSecret.escrowTagSecret?.equals(escrowTagSecret)).toBe(true)
    // Self-tagged links carry no point; a decoded `undefined` is what keeps claim from registering one.
    expect(expectRoundTrip(makeParams()).escrowTagSecret).toBeUndefined()
  })

  it("keeps a fully-populated link inside the fragment cap", () => {
    // The cap is on decoded bytes; base64 runs a third longer, so measuring it rejects valid packets.
    const fragment = encodePaylinkInline(
      makeParams({
        commitment: Fr.random(),
        email: "a".repeat(EMAIL_LEN),
        escrowTagSecret: TAGGING_PUBLIC_KEY,
        configVersion: "9".repeat(64),
      }),
    )
    expect(Buffer.from(fromBase64Url(fragment), "base64").length).toBeLessThanOrEqual(512)
    expect(() => decodePaylinkInline(fragment)).not.toThrow()
  })

  it("round-trips the config version, and omits it when absent", () => {
    expect(expectRoundTrip(makeParams({ configVersion: "0.5.0" })).configVersion).toBe("0.5.0")
    // Ledger mode names no version; the key is simply not written.
    expect(expectRoundTrip(makeParams()).configVersion).toBeUndefined()
  })

  it("round-trips a config version at the length cap", () => {
    const atCap = "9".repeat(64)
    expect(expectRoundTrip(makeParams({ configVersion: atCap })).configVersion).toBe(atCap)
  })

  it("refuses to encode a config version that breaks the shape rule", () => {
    for (const bad of ["", "9".repeat(65), "0.5 0", "0.5\n0", "café"]) {
      expect(() => encodePaylinkInline(makeParams({ configVersion: bad }))).toThrow()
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
    const taggingPublicKey = (
      await derivePaylinkKeys({ secretKey: Fr.random(), taggingSecret: Fr.random() })
    ).taggingPublicKey
    const fragment = encodePaylinkInline(makeParams({ taggingPublicKey }))
    expect(fragment).not.toMatch(/[+/=]/)
    // One Grumpkin point (64 bytes), not the full 256-byte PublicKeys struct.
    expect(fragment.length).toBeLessThan(300)
    expectRoundTrip(makeParams({ taggingPublicKey }))
  })

  it("decodes paylinkType via the pinned int map", () => {
    // Map values, not TS enum order: 0->direct, 1->email
    expect(
      decodePaylinkInline(encodePaylinkInline(makeParams({ paylinkType: "paylinkEmail" })))
        .paylinkType,
    ).toBe("paylinkEmail")
  })

  // The type ints are wire format: a link minted by an older build carries a bare int, so
  // 0 and 1 can never be reassigned. These fragments were produced by the encoder before
  // the dead flavors were dropped from the table; they fail if anyone renumbers it.
  it("round-trips the escrow interface id, and leaves it undefined when absent", () => {
    const withId = expectRoundTrip(makeParams({ escrowInterfaceId: "paylink-direct-v3" }))
    expect(withId.escrowInterfaceId).toBe("paylink-direct-v3")
    const without = expectRoundTrip(makeParams())
    expect(without.escrowInterfaceId).toBeUndefined()
  })

  it("stays additive: a payload carrying keys a decoder does not know still decodes", () => {
    // What an older build sees when it opens a link minted with the interface key (and any later
    // key): the format byte is unchanged and unknown keys are skipped.
    const known = cborDecode(
      Buffer.from(fromBase64Url(encodePaylinkInline(makeParams())), "base64"),
    ) as Map<number, unknown>
    known.set(12, "paylink-direct-v3")
    known.set(13, "future")
    const decoded = decodePaylinkInline(encMap(known))
    expect(decoded.escrowInterfaceId).toBe("paylink-direct-v3")
    expect(known.get(1)).toBe(1)
  })

  it("rejects a malformed escrow interface id on either side", () => {
    expect(() => encodePaylinkInline(makeParams({ escrowInterfaceId: "Paylink Direct" }))).toThrow(
      /escrowInterfaceId/,
    )
    const m = cborDecode(
      Buffer.from(fromBase64Url(encodePaylinkInline(makeParams())), "base64"),
    ) as Map<number, unknown>
    m.set(12, 7)
    expect(() => decodePaylinkInline(encMap(m))).toThrow(/Invalid paylink link/)
  })

  // Byte literals, so a renumbered key breaks them even when encode and decode still agree.
  // Neither carries a version: the key is optional on the wire, not just in the encoder.
  describe("decodes a pinned wire encoding", () => {
    const GOLDEN_TAGGING_PUBLIC_KEY =
      "17640f46bd4fbd23ed212de57a588595a0f1e9294a7dad65392de996e8da2df7" +
      "2f61a943cfef1bebe5b1dae8f1dcef6632b9426e90ce962bf0caa02a360d1c0f"

    it("decodes a direct link (type int 0)", () => {
      const decoded = decodePaylinkInline(
        "2QEDpwEBAgADWCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACqqgRYIAAAAAAAAAAAAAAAAAAAAAAAAAAA" +
          "AAAAAAAAAAAAALu7BVggAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAzMwGUAAAAAAAAAAADeC2s6dkAAAI" +
          "WEAXZA9GvU-9I-0hLeV6WIWVoPHpKUp9rWU5LemW6Not9y9hqUPP7xvr5bHa6PHc72YyuUJukM6WK_DKoCo2DRwP",
      )
      expect(decoded.paylinkType).toBe("paylinkDirect")
      expect(decoded.secret.toString()).toBe(new Fr(0xaaaan).toString())
      expect(decoded.initHash.toString()).toBe(new Fr(0xbbbbn).toString())
      expect(Fr.fromString(decoded.txHash!).toString()).toBe(new Fr(0xccccn).toString())
      expect(decoded.amount).toBe(1_000_000_000_000_000_000n)
      expect(decoded.commitment).toBeUndefined()
      expect(decoded.taggingPublicKey.toBuffer().toString("hex")).toBe(GOLDEN_TAGGING_PUBLIC_KEY)
      expect(decoded.configVersion).toBeUndefined()
    })

    it("decodes an email link (type int 1)", () => {
      const decoded = decodePaylinkInline(
        "2QEDqAEBAgEDWCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACqqgRYIAAAAAAAAAAAAAAAAAAAAAAAAAAA" +
          "AAAAAAAAAAAAALu7BVggAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAzMwGUAAAAAAAAAAADeC2s6dkAAAH" +
          "WCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADd3QhYQBdkD0a9T70j7SEt5XpYhZWg8ekpSn2tZTkt6Zbo" +
          "2i33L2GpQ8_vG-vlsdro8dzvZjK5Qm6QzpYr8MqgKjYNHA8",
      )
      expect(decoded.paylinkType).toBe("paylinkEmail")
      expect(decoded.secret.toString()).toBe(new Fr(0xaaaan).toString())
      expect(decoded.initHash.toString()).toBe(new Fr(0xbbbbn).toString())
      expect(Fr.fromString(decoded.txHash!).toString()).toBe(new Fr(0xccccn).toString())
      expect(decoded.amount).toBe(1_000_000_000_000_000_000n)
      expect(decoded.commitment?.toString()).toBe(new Fr(0xddddn).toString())
      expect(decoded.taggingPublicKey.toBuffer().toString("hex")).toBe(GOLDEN_TAGGING_PUBLIC_KEY)
      expect(decoded.configVersion).toBeUndefined()
    })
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

    // Every case below corrupts `base()` and expects the rejection to come from that corruption;
    // a malformed `base()` would make them all pass while testing nothing.
    it("builds a packet that decodes when nothing is corrupted", () => {
      expect(() => decodePaylinkInline(encMap(base()))).not.toThrow()
    })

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

    it("rejects the type ints of flavors the wallet no longer supports", () => {
      for (const typeInt of [2, 3]) {
        const m = base()
        m.set(2, typeInt)
        expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
      }
    })

    it("refuses to encode a paylink type outside the table", () => {
      expect(() => encodePaylinkInline(makeParams({ paylinkType: "paylinkTwitter" }))).toThrow(
        "Unknown paylink type: paylinkTwitter",
      )
    })

    it("rejects a wrong field byte length", () => {
      const m = base()
      m.set(3, Buffer.alloc(31)) // secret too short
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects a missing required key", () => {
      const m = base()
      m.delete(3) // secret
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

    it("rejects a config version that is not a string", () => {
      for (const bad of [7, null, Buffer.alloc(4), ["0.5.0"]]) {
        const m = base()
        m.set(11, bad)
        expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
      }
    })

    it("rejects an explicitly encoded undefined config version rather than reading it as absent", () => {
      const m = base()
      m.set(11, undefined)
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects an empty, oversized, or non-visible-ASCII config version", () => {
      for (const bad of ["", "9".repeat(65), "0.5 0", "0.5 "]) {
        const m = base()
        m.set(11, bad)
        expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
      }
    })

    it("rejects a truncated fragment", () => {
      const good = encodePaylinkInline(makeParams())
      const rawHalf = Buffer.from(fromBase64Url(good), "base64").subarray(0, 10)
      const truncated = toBase64Url(Buffer.from(rawHalf).toString("base64"))
      expect(() => decodePaylinkInline(truncated)).toThrow("Invalid paylink link")
    })
  })
})
