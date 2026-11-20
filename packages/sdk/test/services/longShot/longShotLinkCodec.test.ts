import { describe, expect, it } from "vitest"
import { encode as cborEncode } from "cbor-x"
import { Buffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  decodeDoublerInline,
  encodeDoublerInline,
} from "../../../src/services/doubler/doublerLinkCodec.js"
import {
  decodeLongShotInline,
  decodeLongShotLocatorPayload,
  encodeLongShotInline,
  encodeLongShotLocatorPayload,
} from "../../../src/services/longShot/longShotLinkCodec.js"
import type { LongShotLink } from "../../../src/services/longShot/types.js"
import {
  bytesToBase64Url,
  decodeLinkFragment,
  encodeLinkFragment,
  LinkKind,
  linkSecret,
} from "../../../src/services/paylink/link/linkLocator.js"
import { decodePaylinkInline } from "../../../src/services/paylink/link/paylinkInlineCodec.js"

const INVALID = expect.objectContaining({ code: "longShot.invalidLink" })

const SEED = Uint8Array.from({ length: 16 }, (_, i) => i)
const encMap = (m: Map<number, unknown>) => bytesToBase64Url(cborEncode(m))

function makeLink(overrides: Partial<LongShotLink> = {}): LongShotLink {
  return {
    secret: Fr.random(),
    classId: Fr.random(),
    chainId: 11155111,
    rollupVersion: 4127419662,
    ...overrides,
  }
}

function expectSame(a: LongShotLink, b: LongShotLink) {
  expect(a.secret.toString()).toBe(b.secret.toString())
  expect(a.classId.toString()).toBe(b.classId.toString())
  expect(a.chainId).toBe(b.chainId)
  expect(a.rollupVersion).toBe(b.rollupVersion)
  expect(a.seed).toEqual(b.seed)
}

describe("longShotLinkCodec", () => {
  it("round-trips a link with and without its seed", () => {
    for (const link of [makeLink(), makeLink({ seed: SEED })]) {
      expectSame(decodeLongShotInline(encodeLongShotInline(link)), link)
    }
  })

  it("fits the fragment cap as base64url", () => {
    const fragment = encodeLongShotInline(makeLink({ seed: SEED }))
    expect(fragment).not.toMatch(/[+/=]/)
    expect(Buffer.from(fragment, "base64").length).toBeLessThanOrEqual(256)
  })

  it("round-trips a locator payload, which never holds the secret", async () => {
    const secret = await linkSecret(LinkKind.LongShot, SEED)
    const link = makeLink({ secret, seed: SEED })
    const bytes = encodeLongShotLocatorPayload(link)
    expect(Buffer.from(bytes).includes(secret.toBuffer())).toBe(false)
    expectSame(decodeLongShotLocatorPayload(bytes, secret, SEED), link)
  })

  it("refuses a locator payload that holds a secret", () => {
    const link = makeLink({ seed: SEED })
    const raw = Buffer.from(encodeLongShotInline(link), "base64")
    expect(() => decodeLongShotLocatorPayload(new Uint8Array(raw), link.secret, SEED)).toThrow(
      INVALID,
    )
  })

  it("never decodes as a doubler or paylink link, and refuses theirs", () => {
    const link = makeLink({ seed: SEED })
    expect(() => decodeDoublerInline(encodeLongShotInline(link))).toThrow(
      expect.objectContaining({ code: "doubler.invalidLink" }),
    )
    expect(() => decodeLongShotInline(encodeDoublerInline(link))).toThrow(INVALID)
    expect(() => decodePaylinkInline(encodeLongShotInline(link))).toThrow("Invalid paylink link")
  })

  it("rejects a chain id or rollup version that is not a positive integer", () => {
    for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => encodeLongShotInline(makeLink({ chainId: bad }))).toThrow()
      expect(() => encodeLongShotInline(makeLink({ rollupVersion: bad }))).toThrow()
    }
  })

  it("fails closed on malformed input", () => {
    const secret = Fr.random().toBuffer()
    const good = new Map<number, unknown>([
      [1, 1],
      [2, LinkKind.LongShot],
      [3, secret],
      [4, Fr.random().toBuffer()],
      [5, 31337],
      [8, 1],
    ])
    expect(() => decodeLongShotInline(encMap(good))).not.toThrow()
    const bad: Array<[string, Map<number, unknown>]> = [
      ["other format", new Map([...good, [1, 2]])],
      ["doubler kind", new Map([...good, [2, LinkKind.Doubler]])],
      ["short secret", new Map([...good, [3, secret.subarray(1)]])],
      ["missing secret", new Map([...good].filter(([k]) => k !== 3))],
      ["missing class", new Map([...good].filter(([k]) => k !== 4))],
      ["string chain", new Map([...good, [5, "1"]])],
      ["missing version", new Map([...good].filter(([k]) => k !== 8))],
      ["short seed", new Map([...good, [9, new Uint8Array(15)]])],
    ]
    for (const [label, m] of bad) {
      expect(() => decodeLongShotInline(encMap(m)), label).toThrow(INVALID)
    }
    expect(() => decodeLongShotInline("")).toThrow(INVALID)
    expect(() => decodeLongShotInline(bytesToBase64Url(new Uint8Array(300)))).toThrow(INVALID)
  })

  it("carries its own kind in a short link, with a secret no other kind derives", async () => {
    expect(decodeLinkFragment(encodeLinkFragment(LinkKind.LongShot, SEED))).toEqual({
      kind: LinkKind.LongShot,
      seed: SEED,
    })
    const longShot = await linkSecret(LinkKind.LongShot, SEED)
    for (const other of [LinkKind.Paylink, LinkKind.Request, LinkKind.Doubler]) {
      expect(longShot.equals(await linkSecret(other, SEED))).toBe(false)
    }
  })
})
