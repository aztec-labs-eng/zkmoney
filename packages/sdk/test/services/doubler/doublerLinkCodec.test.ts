import { describe, expect, it } from "vitest"
import { encode as cborEncode } from "cbor-x"
import { Buffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  decodeDoublerInline,
  decodeDoublerLocatorPayload,
  encodeDoublerInline,
  encodeDoublerLocatorPayload,
} from "../../../src/services/doubler/doublerLinkCodec.js"
import type { DoublerLink } from "../../../src/services/doubler/types.js"
import {
  bytesToBase64Url,
  decodeLinkFragment,
  encodeLinkFragment,
  LinkKind,
  linkSecret,
} from "../../../src/services/paylink/link/linkLocator.js"
import { decodePaylinkInline } from "../../../src/services/paylink/link/paylinkInlineCodec.js"

const INVALID = expect.objectContaining({ code: "doubler.invalidLink" })

const SEED = Uint8Array.from({ length: 16 }, (_, i) => i)
const encMap = (m: Map<number, unknown>) => bytesToBase64Url(cborEncode(m))

function makeLink(overrides: Partial<DoublerLink> = {}): DoublerLink {
  return {
    secret: Fr.random(),
    classId: Fr.random(),
    chainId: 11155111,
    rollupVersion: 4127419662,
    ...overrides,
  }
}

function expectSame(a: DoublerLink, b: DoublerLink) {
  expect(a.secret.toString()).toBe(b.secret.toString())
  expect(a.classId.toString()).toBe(b.classId.toString())
  expect(a.chainId).toBe(b.chainId)
  expect(a.rollupVersion).toBe(b.rollupVersion)
  expect(a.seed).toEqual(b.seed)
}

describe("doublerLinkCodec", () => {
  it("round-trips a link with and without its seed", () => {
    for (const link of [makeLink(), makeLink({ seed: SEED })]) {
      expectSame(decodeDoublerInline(encodeDoublerInline(link)), link)
    }
  })

  it("fits the fragment cap as base64url", () => {
    const fragment = encodeDoublerInline(makeLink({ seed: SEED }))
    expect(fragment).not.toMatch(/[+/=]/)
    expect(Buffer.from(fragment, "base64").length).toBeLessThanOrEqual(256)
  })

  it("round-trips a locator payload, which never holds the secret", async () => {
    const secret = await linkSecret(LinkKind.Doubler, SEED)
    const link = makeLink({ secret, seed: SEED })
    const bytes = encodeDoublerLocatorPayload(link)
    expect(Buffer.from(bytes).includes(secret.toBuffer())).toBe(false)
    expectSame(decodeDoublerLocatorPayload(bytes, secret, SEED), link)
  })

  it("refuses a locator payload that holds a secret", () => {
    const link = makeLink({ seed: SEED })
    const raw = Buffer.from(encodeDoublerInline(link), "base64")
    expect(() => decodeDoublerLocatorPayload(new Uint8Array(raw), link.secret, SEED)).toThrow(
      INVALID,
    )
  })

  it("never decodes as a paylink, and refuses a paylink packet", () => {
    expect(() => decodePaylinkInline(encodeDoublerInline(makeLink()))).toThrow(
      "Invalid paylink link",
    )
    const paylink = new Map<number, unknown>([
      [1, 2],
      [2, 0],
      [3, Fr.random().toBuffer()],
      [4, Fr.random().toBuffer()],
      [5, 31337],
      [7, Fr.random().toBuffer()],
      [8, 1],
    ])
    expect(() => decodePaylinkInline(encMap(paylink))).not.toThrow()
    expect(() => decodeDoublerInline(encMap(paylink))).toThrow(INVALID)
  })

  it("rejects a chain id or rollup version that is not a positive integer", () => {
    for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => encodeDoublerInline(makeLink({ chainId: bad }))).toThrow()
      expect(() => encodeDoublerInline(makeLink({ rollupVersion: bad }))).toThrow()
    }
  })

  it("fails closed on malformed input", () => {
    const secret = Fr.random().toBuffer()
    const good = new Map<number, unknown>([
      [1, 1],
      [2, LinkKind.Doubler],
      [3, secret],
      [4, Fr.random().toBuffer()],
      [5, 31337],
      [8, 1],
    ])
    expect(() => decodeDoublerInline(encMap(good))).not.toThrow()
    const bad: Array<[string, Map<number, unknown>]> = [
      ["other format", new Map([...good, [1, 2]])],
      ["other kind", new Map([...good, [2, LinkKind.Paylink]])],
      ["short secret", new Map([...good, [3, secret.subarray(1)]])],
      ["missing secret", new Map([...good].filter(([k]) => k !== 3))],
      ["missing class", new Map([...good].filter(([k]) => k !== 4))],
      ["string chain", new Map([...good, [5, "1"]])],
      ["missing version", new Map([...good].filter(([k]) => k !== 8))],
      ["short seed", new Map([...good, [9, new Uint8Array(15)]])],
    ]
    for (const [label, m] of bad) {
      expect(() => decodeDoublerInline(encMap(m)), label).toThrow(INVALID)
    }
    expect(() => decodeDoublerInline("")).toThrow(INVALID)
    expect(() => decodeDoublerInline(bytesToBase64Url(new Uint8Array(300)))).toThrow(INVALID)
  })

  it("carries a doubler short link's kind in the fragment, with a secret of its own", async () => {
    expect(decodeLinkFragment(encodeLinkFragment(LinkKind.Doubler, SEED))).toEqual({
      kind: LinkKind.Doubler,
      seed: SEED,
    })
    const doubler = await linkSecret(LinkKind.Doubler, SEED)
    expect(doubler.equals(await linkSecret(LinkKind.Paylink, SEED))).toBe(false)
  })
})
