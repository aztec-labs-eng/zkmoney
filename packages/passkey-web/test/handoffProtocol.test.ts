/**
 * The hand-off material's shape, pinned by the golden fixtures the campaign's tests load too:
 * every valid one passes, every invalid one fails for the reason its name says.
 */
import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import {
  BN254_SCALAR_FIELD_ORDER,
  validateHandoffMaterial,
  type HandoffRejection,
} from "../src/index.js"

const FIXTURES = new URL("./fixtures/handoff/", import.meta.url)
type Fixture = { expect: "valid" | HandoffRejection; rpId: string; material: unknown }
const fixtures = readdirSync(FIXTURES)
  .filter((f) => f.endsWith(".json"))
  .map((f) => [f, JSON.parse(readFileSync(new URL(f, FIXTURES), "utf8")) as Fixture] as const)

const valid = () => fixtures.find(([n]) => n === "valid-first-only.json")![1].material as object

describe("hand-off fixtures", () => {
  it("cover every rejection reason at least once", () => {
    const reasons = new Set(fixtures.map(([, fx]) => fx.expect))
    for (const reason of [
      "version",
      "derivedAt",
      "rpId",
      "credentialId",
      "pubkeyHex",
      "candidates",
      "candidate-hex",
      "candidate-order",
      "transports",
    ] satisfies HandoffRejection[]) {
      expect(reasons.has(reason), reason).toBe(true)
    }
    expect(fixtures.filter(([, fx]) => fx.expect === "valid").length).toBeGreaterThanOrEqual(3)
  })

  it.each(fixtures)("%s validates as its name says", (_name, fixture) => {
    const verdict = validateHandoffMaterial(fixture.material, { rpId: fixture.rpId })
    if (fixture.expect === "valid") {
      expect(verdict).toMatchObject({ ok: true })
      if (verdict.ok) {
        const material = fixture.material as { candidates: unknown; transports?: unknown }
        expect(verdict.material.candidates).toEqual(material.candidates)
        expect(verdict.material.transports).toEqual(material.transports)
      }
    } else {
      expect(verdict).toEqual({ ok: false, reason: fixture.expect })
    }
  })
})

describe("validateHandoffMaterial", () => {
  it("refuses what is not an object", () => {
    for (const input of [null, undefined, "x", 1, []]) {
      expect(validateHandoffMaterial(input, { rpId: "localhost" })).toEqual({
        ok: false,
        reason: "not-an-object",
      })
    }
  })

  it("checks the relying party only when one is expected", () => {
    expect(validateHandoffMaterial(valid()).ok).toBe(true)
    expect(validateHandoffMaterial(valid(), { rpId: "elsewhere.example" })).toEqual({
      ok: false,
      reason: "rpId",
    })
    expect(validateHandoffMaterial({ ...valid(), rpId: "" })).toEqual({ ok: false, reason: "rpId" })
  })

  it("keeps only the two slots and drops unknown fields", () => {
    const material = {
      ...valid(),
      extra: 1,
      candidates: { first: `0x${"11".repeat(32)}`, third: "x" },
    }
    const verdict = validateHandoffMaterial(material, { rpId: "localhost" })
    expect(verdict.ok).toBe(true)
    if (verdict.ok) {
      expect(Object.keys(verdict.material).sort()).toEqual(
        ["candidates", "credentialId", "derivedAt", "pubkeyHex", "rpId", "v"].sort(),
      )
      expect(verdict.material.candidates).toEqual({ first: `0x${"11".repeat(32)}` })
    }
  })

  it.each([
    ["a key", ["usb"]],
    ["a synced passkey", ["hybrid", "internal"]],
    ["a token the wallet does not name", ["future-token"]],
    ["known and unknown tokens together", ["usb", "future-token"]],
    ["a token with a digit", ["usb2"]],
    ["eight tokens, the most admitted", Array.from({ length: 8 }, (_, i) => `t${i}`)],
  ])("keeps the transports of %s verbatim, in order", (_name, transports) => {
    const verdict = validateHandoffMaterial({ ...valid(), transports }, { rpId: "localhost" })
    expect(verdict.ok).toBe(true)
    if (verdict.ok) expect(verdict.material.transports).toEqual(transports)
  })

  it.each([
    ["empty", []],
    ["nine entries", Array.from({ length: 9 }, () => "usb")],
    ["a number among the tokens", ["usb", 1]],
    ["a token with a space", ["smart card"]],
    ["an uppercase token", ["USB"]],
    ["a token starting with a digit", ["1usb"]],
    ["a token longer than sixteen characters", ["a".repeat(17)]],
    ["a string instead of an array", "usb"],
    ["null", null],
    ["a list with a hole", Object.assign(new Array<string>(2), { 1: "usb" })],
  ])("refuses transports that are %s", (_name, transports) => {
    expect(validateHandoffMaterial({ ...valid(), transports }, { rpId: "localhost" })).toEqual({
      ok: false,
      reason: "transports",
    })
  })

  it("names the field order the candidates are checked against", () => {
    expect(BN254_SCALAR_FIELD_ORDER.toString(16)).toBe(
      "30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001",
    )
  })
})
