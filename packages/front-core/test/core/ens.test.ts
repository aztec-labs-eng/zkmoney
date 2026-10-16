import { describe, expect, it, vi } from "vitest"
import { lookupEnsName, type EnsClient } from "../../src/core/services/ens"

// Lookups are cached per address, so each case takes its own.
const addr = (digit: number) => `0x${String(digit).repeat(40)}` as const
const client = (getEnsName: () => Promise<string | null>) => () =>
  ({ getEnsName } as unknown as EnsClient)

describe("lookupEnsName", () => {
  it.each([
    ["keeps a normalized name", 1, "vitalik.eth", "vitalik.eth"],
    ["drops a name normalization changes", 2, "Vitalik.eth", null],
    ["drops a confusable name", 3, "vіtalik.eth", null],
    ["reads no record as no name", 4, null, null],
  ])("%s", async (_, digit, primary, expected) => {
    expect(
      await lookupEnsName(
        client(async () => primary),
        addr(digit),
      ),
    ).toBe(expected)
  })

  it("reads a failed lookup, or a chain with no ENS registry, as no name", async () => {
    expect(
      await lookupEnsName(
        client(() => Promise.reject(new Error("rpc"))),
        addr(5),
      ),
    ).toBeNull()
    expect(await lookupEnsName(() => null, addr(6))).toBeNull()
  })

  it("looks an address up once", async () => {
    const getEnsName = vi.fn(async () => "nick.eth")
    await Promise.all([1, 2].map(() => lookupEnsName(client(getEnsName), addr(7))))
    expect(getEnsName).toHaveBeenCalledTimes(1)
  })
})
