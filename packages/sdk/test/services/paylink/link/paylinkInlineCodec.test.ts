import { describe, it, expect } from "vitest"
import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { Buffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import {
  assertLinkChain,
  assertLinkClass,
  encodePaylinkInline,
  decodePaylinkInline,
  MAX_ROSTER_FRAGMENT_BYTES,
  MAX_PAYLINK_NAME_BYTES,
  decodePaylinkLocatorPayload,
  encodePaylinkLocatorPayload,
} from "../../../../src/services/paylink/link/paylinkInlineCodec.js"
import type { PaylinkParams } from "../../../../src/services/paylink/PaylinkService.js"
import { derivePotSigningPubkey } from "../../../../src/services/paylink/pot/potSigning.js"

const toBase64Url = (b64: string) => b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const fromBase64Url = (u: string) => {
  let s = u.replace(/-/g, "+").replace(/_/g, "/")
  while (s.length % 4) s += "="
  return s
}
const encMap = (m: Map<number, unknown>) =>
  toBase64Url(Buffer.from(cborEncode(m)).toString("base64"))

function makeParams(overrides: Partial<PaylinkParams> = {}): PaylinkParams {
  return {
    secret: Fr.random(),
    paylinkType: "paylinkDirect",
    classId: Fr.random(),
    chainId: 11155111,
    fallbackKeyHash: Fr.random(),
    rollupVersion: 4127419662,
    escrowTagSecret: Grumpkin.generator,
    ...overrides,
  }
}

const splitPubkeys = (n: number) =>
  Promise.all(Array.from({ length: n }, () => derivePotSigningPubkey(Fr.random())))

async function splitRoster(n: number) {
  return {
    paylinkType: "paylinkSplit",
    members: await Promise.all(Array.from({ length: n }, () => AztecAddress.random())),
    signerPubkeys: await splitPubkeys(n),
    potMode: "multisig" as const,
    potThreshold: Math.min(2, n),
    potExpiresAt: 1_800_000_000n,
  }
}

function expectRoundTrip(params: PaylinkParams) {
  const decoded = decodePaylinkInline(encodePaylinkInline(params))
  expect(decoded.secret.toString()).toBe(params.secret.toString())
  expect(decoded.paylinkType).toBe(params.paylinkType)
  expect(decoded.classId.toString()).toBe(params.classId.toString())
  expect(decoded.chainId).toBe(params.chainId)
  expect(decoded.fallbackKeyHash.toString()).toBe(params.fallbackKeyHash.toString())
  expect(decoded.rollupVersion).toBe(params.rollupVersion)
  expect(decoded.escrowTagSecret?.toString()).toBe(params.escrowTagSecret?.toString())
  return decoded
}

describe("paylinkInlineCodec", () => {
  it("round-trips each flavor", async () => {
    expectRoundTrip(makeParams({ paylinkType: "paylinkDirect" }))
    expectRoundTrip(makeParams({ paylinkType: "paylinkEmail" }))
    const roster = await splitRoster(3)
    const memberTags = ["alice", "bob", "carol"]
    const split = expectRoundTrip(makeParams({ ...roster, memberTags }))
    expect(split.members?.map((m) => m.toString())).toEqual(roster.members.map((m) => m.toString()))
    expect(split.memberTags).toEqual(memberTags)
    expect(expectRoundTrip(makeParams(roster)).memberTags).toBeUndefined()
    expect(split.signerPubkeys?.map((p, i) => p.equals(roster.signerPubkeys[i]!))).toEqual([
      true,
      true,
      true,
    ])
    // The config is the address, so it rides every pot link.
    expect(split).toMatchObject({
      potMode: "multisig",
      potThreshold: 2,
      potExpiresAt: 1_800_000_000n,
    })
    const creatorOnly = expectRoundTrip(
      makeParams({ ...roster, potMode: "creator-only", potThreshold: 1 }),
    )
    expect(creatorOnly).toMatchObject({ potMode: "creator-only", potThreshold: 1 })
  })

  it("refuses a pot link whose config is missing or out of shape", async () => {
    const roster = await splitRoster(2)
    expect(() => encodePaylinkInline(makeParams({ ...roster, potThreshold: 3 }))).toThrow()
    expect(() => encodePaylinkInline(makeParams({ ...roster, potExpiresAt: -1n }))).toThrow()
    const m = cborDecode(
      Buffer.from(fromBase64Url(encodePaylinkInline(makeParams(roster))), "base64"),
    ) as Map<number, unknown>
    for (const key of [15, 16, 17]) {
      const missing = new Map(m)
      missing.delete(key)
      expect(() => decodePaylinkInline(encMap(missing)), `key ${key}`).toThrow(
        "Invalid paylink link",
      )
    }
  })

  it("carries a pot with no refund date, its token, arrival portal and display fields", async () => {
    const roster = await splitRoster(3)
    const potToken = await AztecAddress.random()
    const potArrivalPortal = EthAddress.random()
    const pot = expectRoundTrip(
      makeParams({
        ...roster,
        potExpiresAt: 0n,
        potToken,
        potArrivalPortal,
        potGoal: 50_000_000n,
        potDate: 1_800_000_000,
        potGroupId: "group-1",
      }),
    )
    expect(pot.potExpiresAt).toBe(0n)
    expect(pot.potToken?.equals(potToken)).toBe(true)
    expect(pot.potArrivalPortal?.equals(potArrivalPortal)).toBe(true)
    expect(pot).toMatchObject({
      potGoal: 50_000_000n,
      potDate: 1_800_000_000,
      potGroupId: "group-1",
    })
    const bare = expectRoundTrip(makeParams(roster))
    for (const key of [
      "potToken",
      "potArrivalPortal",
      "potGoal",
      "potDate",
      "potGroupId",
    ] as const) {
      expect(bare[key], key).toBeUndefined()
    }
    // A zero portal is a DAI pot, which names no token of its own.
    expect(
      expectRoundTrip(makeParams({ ...roster, potArrivalPortal: EthAddress.ZERO }))
        .potArrivalPortal,
    ).toBeUndefined()
    expect(() => encodePaylinkInline(makeParams({ ...roster, potArrivalPortal }))).toThrow(
      /together/,
    )
  })

  it("fails closed on a malformed pot display, token or portal key (18-22)", async () => {
    const m = cborDecode(
      Buffer.from(fromBase64Url(encodePaylinkInline(makeParams(await splitRoster(2)))), "base64"),
    ) as Map<number, unknown>
    for (const [key, value] of [
      [18, "0"],
      [18, 5],
      [19, -1],
      [20, ""],
      [21, new Uint8Array(32)],
      [22, new Uint8Array(20)],
    ] as const) {
      const bad = new Map(m)
      bad.set(key, value)
      expect(() => decodePaylinkInline(encMap(bad)), `key ${key}`).toThrow("Invalid paylink link")
    }
    const direct = cborDecode(
      Buffer.from(
        fromBase64Url(encodePaylinkInline(makeParams({ paylinkType: "paylinkDirect" }))),
        "base64",
      ),
    ) as Map<number, unknown>
    direct.set(22, new Uint8Array(20))
    expect(() => decodePaylinkInline(encMap(direct))).toThrow("Invalid paylink link")
  })

  it("pins each flavor's type int independently of any TS declaration order", async () => {
    const intOf = (params: PaylinkParams) =>
      (
        cborDecode(Buffer.from(fromBase64Url(encodePaylinkInline(params)), "base64")) as Map<
          number,
          unknown
        >
      ).get(2)
    expect(intOf(makeParams({ paylinkType: "paylinkDirect" }))).toBe(0)
    expect(intOf(makeParams({ paylinkType: "paylinkEmail" }))).toBe(1)
    expect(intOf(makeParams(await splitRoster(2)))).toBe(2)
  })

  it("round-trips a full 10-member split roster with a max-length name, under the size cap", async () => {
    const roster = await splitRoster(10)
    const memberTags = roster.members.map((_, i) => `member-with-a-long-tag-${i}`)
    // 48 bytes exactly, as 12 four-byte astral emoji — the worst case a byte cap has to survive.
    const name = "\u{1F3D4}".repeat(12)
    expect(Buffer.byteLength(name, "utf8")).toBe(MAX_PAYLINK_NAME_BYTES)
    const fragment = encodePaylinkInline(makeParams({ ...roster, memberTags, name }))
    expect(fragment).not.toMatch(/[+/=]/)
    // The real cap is on the RAW bytes the decoder guards, not the base64url length.
    const rawBytes = Buffer.from(fromBase64Url(fragment), "base64").length
    expect(rawBytes).toBeLessThanOrEqual(MAX_ROSTER_FRAGMENT_BYTES)
    // The URL must also fit the XMTP `link` field.
    expect(fragment.length).toBeLessThan(2600)
    const decoded = decodePaylinkInline(fragment)
    expect(decoded.members).toHaveLength(10)
    expect(decoded.signerPubkeys).toHaveLength(10)
    expect(decoded.name).toBe(name)
  })

  it("keeps the tight size cap for the flavors that carry no roster", async () => {
    // A direct packet padded past 256 bytes is refused; only a roster flavor may grow past the cap.
    const raw = cborDecode(
      Buffer.from(fromBase64Url(encodePaylinkInline(makeParams())), "base64"),
    ) as Map<number, unknown>
    const m = new Map([...raw, [9, new Uint8Array(96)]])
    expect(() => decodePaylinkInline(encMap(m))).toThrow("Invalid paylink link")
    expect(
      Buffer.from(fromBase64Url(encodePaylinkInline(makeParams(await splitRoster(2)))), "base64")
        .length,
    ).toBeGreaterThan(256)
  })

  it("carries an optional name on roster flavors, capped in BYTES and fail-closed", async () => {
    const roster = await splitRoster(2)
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
    smuggled.set(14, "Ski trip")
    expect(() => decodePaylinkInline(encMap(smuggled))).toThrow("Invalid paylink link")
  })

  it("fails closed on a malformed or oversized name in the packet", async () => {
    const base = makeParams(await splitRoster(2))
    const rebuild = (name: unknown) => {
      const raw = Buffer.from(fromBase64Url(encodePaylinkInline(base)), "base64")
      const m = cborDecode(raw) as Map<number, unknown>
      m.set(14, name)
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

  it("fails closed on a roster that is misaligned, out of range, or on the wrong flavor", async () => {
    const roster = await splitRoster(2)
    const packet = (mutate: (m: Map<number, unknown>) => void, base = makeParams(roster)) => {
      const m = cborDecode(Buffer.from(fromBase64Url(encodePaylinkInline(base)), "base64")) as Map<
        number,
        unknown
      >
      mutate(m)
      return encMap(m)
    }
    const cases: Array<[string, string]> = [
      ["members not a multiple of 32", packet((m) => m.set(11, new Uint8Array(33)))],
      ["one member", packet((m) => m.set(11, new Uint8Array(32)))],
      ["pubkeys missing", packet((m) => m.delete(12))],
      ["pubkeys short", packet((m) => m.set(12, new Uint8Array(64)))],
      ["tags misaligned", packet((m) => m.set(13, ["alice"]))],
      ["tag empty", packet((m) => m.set(13, ["alice", ""]))],
      ["members on a direct link", packet((m) => m.set(11, new Uint8Array(64)), makeParams())],
      ["pubkeys on a direct link", packet((m) => m.set(12, new Uint8Array(128)), makeParams())],
    ]
    for (const [label, fragment] of cases) {
      expect(() => decodePaylinkInline(fragment), label).toThrow("Invalid paylink link")
    }
  })

  it("carries nothing but the secret, the fallback hash, the class, the rollup and the tag point", () => {
    const fragment = encodePaylinkInline(makeParams())
    expect(fragment).not.toMatch(/[+/=]/) // base64url, no padding
    // three fields + one point + chain id + rollup version + map overhead
    expect(Buffer.from(fromBase64Url(fragment), "base64").length).toBeLessThan(208)
    expect(fragment.length).toBeLessThan(280)
  })

  it("omits the escrow tag point when absent", () => {
    expect(
      expectRoundTrip(makeParams({ escrowTagSecret: undefined })).escrowTagSecret,
    ).toBeUndefined()
  })

  it("carries a short link's seed when it has one", () => {
    const seed = Uint8Array.from({ length: 16 }, (_, i) => i)
    expect(expectRoundTrip(makeParams({ seed })).seed).toEqual(seed)
    expect(expectRoundTrip(makeParams()).seed).toBeUndefined()
  })

  it("carries the note's terms, and fits every field under the fragment cap", () => {
    const terms = Fr.random()
    expect(expectRoundTrip(makeParams({ terms })).terms).toEqual(terms)
    expect(expectRoundTrip(makeParams()).terms).toBeUndefined()
    const full = encodePaylinkInline(
      makeParams({ terms, seed: Uint8Array.from({ length: 16 }, (_, i) => i) }),
    )
    expect(Buffer.from(fromBase64Url(full), "base64").length).toBeLessThanOrEqual(256)
  })

  it("round-trips a locator payload, which never holds the secret", () => {
    const seed = Uint8Array.from({ length: 16 }, (_, i) => i)
    const params = makeParams({ seed, terms: Fr.random() })
    const bytes = encodePaylinkLocatorPayload(params)
    expect(Buffer.from(bytes).includes(params.secret.toBuffer())).toBe(false)
    const decoded = decodePaylinkLocatorPayload(bytes, params.secret, seed)
    expect(encodePaylinkInline(decoded)).toBe(encodePaylinkInline(params))
  })

  it("refuses a locator payload without terms", () => {
    const seed = Uint8Array.from({ length: 16 }, (_, i) => i)
    const params = makeParams({ seed })
    expect(() =>
      decodePaylinkLocatorPayload(encodePaylinkLocatorPayload(params), params.secret, seed),
    ).toThrow(/Invalid paylink link/)
  })

  it("refuses a locator payload that holds a secret", () => {
    const params = makeParams()
    const raw = Buffer.from(fromBase64Url(encodePaylinkInline(params)), "base64")
    expect(() =>
      decodePaylinkLocatorPayload(new Uint8Array(raw), params.secret, new Uint8Array(16)),
    ).toThrow(/Invalid paylink link/)
  })

  it("rejects a chain id or rollup version that is not a positive integer", () => {
    for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => encodePaylinkInline(makeParams({ chainId: bad }))).toThrow()
      expect(() => encodePaylinkInline(makeParams({ rollupVersion: bad }))).toThrow()
    }
  })

  it("rejects an unknown paylink type", () => {
    expect(() => encodePaylinkInline(makeParams({ paylinkType: "nope" }))).toThrow()
  })

  it("fails closed on malformed input", () => {
    const secret = Fr.random().toBuffer()
    const classId = Fr.random().toBuffer()
    const good = new Map<number, unknown>([
      [1, 2],
      [2, 0],
      [3, secret],
      [4, classId],
      [5, 31337],
      [7, Fr.random().toBuffer()],
      [8, 1],
    ])
    expect(() => decodePaylinkInline(encMap(good))).not.toThrow()
    const bad: Array<[string, Map<number, unknown>]> = [
      ["old format", new Map([...good, [1, 1]])],
      ["unknown type", new Map([...good, [2, 7]])],
      ["short secret", new Map([...good, [3, secret.subarray(1)]])],
      ["missing class", new Map([...good].filter(([k]) => k !== 4))],
      ["string chain", new Map([...good, [5, "1"]])],
      ["missing version", new Map([...good].filter(([k]) => k !== 8))],
      ["string version", new Map([...good, [8, "1"]])],
      ["short point", new Map([...good, [6, new Uint8Array(63)]])],
      ["missing fallback hash", new Map([...good].filter(([k]) => k !== 7))],
      ["short fallback hash", new Map([...good, [7, secret.subarray(1)]])],
    ]
    for (const [label, m] of bad) {
      expect(() => decodePaylinkInline(encMap(m)), label).toThrow("Invalid paylink link")
    }
    expect(() => decodePaylinkInline("")).toThrow("Invalid paylink link")
    expect(() => decodePaylinkInline("not base64!")).toThrow("Invalid paylink link")
    expect(() => decodePaylinkInline(toBase64Url(Buffer.alloc(300).toString("base64")))).toThrow(
      "Invalid paylink link",
    )
    expect(() =>
      decodePaylinkInline(toBase64Url(Buffer.from(cborEncode([1, 2])).toString("base64"))),
    ).toThrow("Invalid paylink link")
  })

  it("refuses a link derived against another class, chain or rollup deployment", () => {
    const params = makeParams()
    expect(() => assertLinkClass(params, { currentContractClassId: params.classId })).not.toThrow()
    expect(() => assertLinkClass(params, { currentContractClassId: Fr.random() })).toThrow(
      /another version/,
    )
    expect(() => assertLinkChain(params, params)).not.toThrow()
    expect(() => assertLinkChain(params, { ...params, chainId: 1 })).toThrow(/different network/)
    expect(() => assertLinkChain(params, { ...params, rollupVersion: 9 })).toThrow(
      /another deployment/,
    )
  })
})
