// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import { enterTiers, requireResolved } from "../../../src/features/onboarding/recoveryProbes"

const GENERATIONS = {} as never

describe("enterTiers", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("is the outside records with no campaign among them", async () => {
    expect(
      enterTiers({ accountServiceTestMode: false } as never, GENERATIONS).map((t) => t.name),
    ).toEqual(["registry", "reservation"])
    expect(
      enterTiers({ accountServiceTestMode: true } as never, GENERATIONS).map((t) => t.name),
    ).toEqual(["registry"])
    expect(
      enterTiers({ accountServiceTestMode: false } as never, GENERATIONS, {
        nameHash: `0x${"ab".repeat(32)}`,
        token: "grant-token",
      }).map((t) => t.name),
    ).toEqual(["registry", "name-grant", "reservation"])
  })
})

describe("requireResolved", () => {
  it("maps unknown and ambiguous to the screens' refusals", () => {
    expect(() => requireResolved({ kind: "unknown" })).toThrow(
      expect.objectContaining({ name: "NoWalletForPasskeyError" }),
    )
    expect(() => requireResolved({ kind: "ambiguous", tier: "registry" })).toThrow(
      expect.objectContaining({ name: "AmbiguousPasskeyError" }),
    )
  })
})
