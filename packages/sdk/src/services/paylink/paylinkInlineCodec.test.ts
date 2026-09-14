import { describe, it, expect } from "vitest"
import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { Buffer } from "buffer"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  encodePaylinkInline,
  decodePaylinkInline,
  MAX_FRAGMENT_BYTES,
  MAX_PAYLINK_NAME_BYTES,
} from "./paylinkInlineCodec.js"
import type { PaylinkParams } from "../PaylinkService.js"
import { derivePaylinkKeys } from "./paylinkKeys.js"
import { EMAIL_LEN } from "../../email/utils.js"
import { derivePotSigningPubkey } from "./potSigning.js"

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

const splitPubkeys = (n: number) =>
  Promise.all(Array.from({ length: n }, () => derivePotSigningPubkey(Fr.random())))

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
  it("round-trips each flavor", async () => {
    expectRoundTrip(makeParams({ paylinkType: "paylinkDirect" }))
    const commitment = Fr.random()
    const decoded = expectRoundTrip(makeParams({ paylinkType: "paylinkEmail", commitment }))
    expect(decoded.commitment?.toString()).toBe(commitment.toString())
    const members = await Promise.all([
      AztecAddress.random(),
      AztecAddress.random(),
      AztecAddress.random(),
    ])
    const signerPubkeys = await splitPubkeys(3)
    const memberTags = ["alice", "bob", "carol"]
    const split = expectRoundTrip(
      makeParams({ paylinkType: "paylinkSplit", members, signerPubkeys, memberTags }),
    )
    expect(split.members?.map((m) => m.toString())).toEqual(members.map((m) => m.toString()))
    expect(split.memberTags).toEqual(memberTags)
    expect(
      expectRoundTrip(makeParams({ paylinkType: "paylinkSplit", members, signerPubkeys }))
        .memberTags,
    ).toBeUndefined()
    expect(split.signerPubkeys?.map((p, i) => p.equals(signerPubkeys[i]!))).toEqual([
      true,
      true,
      true,
    ])
  })

  it("pins each flavor's type int independently of any TS declaration order", async () => {
    const members = await Promise.all([AztecAddress.random(), AztecAddress.random()])
    const signerPubkeys = await splitPubkeys(2)
    const intOf = (params: PaylinkParams) =>
      (
        cborDecode(Buffer.from(fromBase64Url(encodePaylinkInline(params)), "base64")) as Map<
          number,
          unknown
        >
      ).get(2)
    expect(intOf(makeParams({ paylinkType: "paylinkDirect" }))).toBe(0)
    expect(intOf(makeParams({ paylinkType: "paylinkEmail", commitment: Fr.random() }))).toBe(1)
    expect(intOf(makeParams({ paylinkType: "paylinkSplit", members, signerPubkeys }))).toBe(2)
  })

  it("round-trips a full 10-member split roster with a max-length name, under the size cap", async () => {
    const members = await Promise.all(Array.from({ length: 10 }, () => AztecAddress.random()))
    const signerPubkeys = await splitPubkeys(10)
    const memberTags = members.map((_, i) => `member-with-a-long-tag-${i}`)
    // 48 bytes exactly, as 12 four-byte astral emoji — the worst case a byte cap has to survive.
    const name = "\u{1F3D4}".repeat(12)
    expect(Buffer.byteLength(name, "utf8")).toBe(MAX_PAYLINK_NAME_BYTES)
    const fragment = encodePaylinkInline(
      makeParams({ paylinkType: "paylinkSplit", members, signerPubkeys, memberTags, name }),
    )
    expect(fragment).not.toMatch(/[+/=]/)
    // The real cap is on the RAW bytes the decoder guards, not the base64url length.
    const rawBytes = Buffer.from(fromBase64Url(fragment), "base64").length
    expect(rawBytes).toBeLessThanOrEqual(MAX_FRAGMENT_BYTES)
    // The URL must also fit the XMTP `link` field.
    expect(fragment.length).toBeLessThan(2600)
    const decoded = decodePaylinkInline(fragment)
    expect(decoded.members).toHaveLength(10)
    expect(decoded.signerPubkeys).toHaveLength(10)
    expect(decoded.name).toBe(name)
  })

  it("carries an optional name on roster flavors, capped in BYTES and fail-closed", async () => {
    const members = await Promise.all([AztecAddress.random(), AztecAddress.random()])
    const signerPubkeys = await splitPubkeys(2)
    const roster = { paylinkType: "paylinkSplit", members, signerPubkeys } as const

    expect(expectRoundTrip(makeParams({ ...roster, name: "Ski trip" })).name).toBe("Ski trip")
    // Absent stays absent — an unnamed pot must not decode to an empty string.
    expect(expectRoundTrip(makeParams(roster)).name).toBeUndefined()

    // 48 BYTES, not 48 characters: 13 astral emoji is 52 bytes and must be refused.
    const tooLong = "\u{1F3D4}".repeat(13)
    expect(tooLong.length).toBeLessThan(MAX_PAYLINK_NAME_BYTES)
    expect(() => encodePaylinkInline(makeParams({ ...roster, name: tooLong }))).toThrow(
      /name out of range/,
    )
    expect(() => encodePaylinkInline(makeParams({ ...roster, name: "" }))).toThrow(
      /name out of range/,
    )
    // Non-roster flavors silently drop it on encode, exactly as they drop memberTags...
    expect(decodePaylinkInline(encodePaylinkInline(makeParams({ name: "Ski trip" }))).name).toBe(
      undefined,
    )
    // ...and a hand-built packet that smuggles one in is refused.
    const smuggled = cborDecode(
      Buffer.from(fromBase64Url(encodePaylinkInline(makeParams())), "base64"),
    ) as Map<number, unknown>
    smuggled.set(15, "Ski trip")
    expect(() => decodePaylinkInline(encMap(smuggled))).toThrow("Invalid paylink link")
  })

  it("fails closed on a malformed or oversized name in the packet", async () => {
    const members = await Promise.all([AztecAddress.random(), AztecAddress.random()])
    const signerPubkeys = await splitPubkeys(2)
    const base = makeParams({ paylinkType: "paylinkSplit", members, signerPubkeys })
    const rebuild = (name: unknown) => {
      const raw = Buffer.from(fromBase64Url(encodePaylinkInline(base)), "base64")
      const m = cborDecode(raw) as Map<number, unknown>
      m.set(15, name)
      return encMap(m)
    }
    expect(() => decodePaylinkInline(rebuild(123))).toThrow("Invalid paylink link")
    expect(() => decodePaylinkInline(rebuild(""))).toThrow("Invalid paylink link")
    expect(() => decodePaylinkInline(rebuild("\u{1F3D4}".repeat(13)))).toThrow(
      "Invalid paylink link",
    )
    expect(decodePaylinkInline(rebuild("Flat bills")).name).toBe("Flat bills")
  })

  it("refuses to encode a split link without a valid roster or matching pubkeys", async () => {
    expect(() => encodePaylinkInline(makeParams({ paylinkType: "paylinkSplit" }))).toThrow()
    const lone = await AztecAddress.random()
    const signerPubkeys = await splitPubkeys(2)
    expect(() =>
      encodePaylinkInline(
        makeParams({ paylinkType: "paylinkSplit", members: [lone], signerPubkeys }),
      ),
    ).toThrow()
    const members = await Promise.all([AztecAddress.random(), AztecAddress.random()])
    expect(() => encodePaylinkInline(makeParams({ paylinkType: "paylinkSplit", members }))).toThrow(
      /one signer pubkey per member/,
    )
    expect(() =>
      encodePaylinkInline(
        makeParams({ paylinkType: "paylinkSplit", members, signerPubkeys: [signerPubkeys[0]!] }),
      ),
    ).toThrow(/one signer pubkey per member/)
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

    it("rejects the type int of a flavor the wallet no longer supports", () => {
      const m = base()
      m.set(2, 3)
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    // Type int 2 once belonged to a retired flavor; its reuse for split is safe because a
    // retired-flavor fragment carries no members field and still fails closed here.
    it("rejects a split-typed fragment with no members", () => {
      const m = base()
      m.set(2, 2)
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects a members field on a non-split link", () => {
      const m = base()
      m.set(11, Buffer.alloc(64))
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects a split members roster outside 2-10 or misaligned", () => {
      for (const bytes of [32, 32 * 11, 48]) {
        const m = base()
        m.set(2, 2)
        m.set(11, Buffer.alloc(bytes, 1))
        m.set(12, Buffer.alloc((bytes / 32) * 64, 1))
        expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
      }
    })

    it("rejects a split roster whose pubkey field is missing or does not match the member count", () => {
      const m = base()
      m.set(2, 2)
      m.set(11, Buffer.alloc(64, 1))
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
      m.set(12, Buffer.alloc(64, 1))
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects member tags that do not line up with the roster", async () => {
      const members = await Promise.all([AztecAddress.random(), AztecAddress.random()])
      const signerPubkeys = await splitPubkeys(2)
      expect(() =>
        encodePaylinkInline(
          makeParams({ paylinkType: "paylinkSplit", members, signerPubkeys, memberTags: ["a"] }),
        ),
      ).toThrow(/one tag per member/)
      const m = base()
      m.set(2, 2)
      m.set(11, Buffer.alloc(64, 1))
      m.set(12, Buffer.alloc(128, 1))
      m.set(13, ["only-one"])
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
      m.set(13, ["ok", 7])
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    })

    it("rejects a signer pubkey field on a non-split link", () => {
      const m = base()
      m.set(12, Buffer.alloc(128))
      expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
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
