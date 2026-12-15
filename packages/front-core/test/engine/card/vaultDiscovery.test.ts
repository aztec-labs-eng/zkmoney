import { describe, expect, it } from "vitest"
import { discoverVaults, nextVaultIndex } from "../../../src/engine/card/vaultDiscovery"

/** A chain where the Vaults of these indexes exist. */
function chain(deployed: readonly number[]) {
  const asked: string[] = []
  return {
    asked,
    deps: {
      at: async (index: number) => ({ address: `v${index}`, vault: index }),
      exists: async (address: string) => {
        asked.push(address)
        return deployed.includes(Number(address.slice(1)))
      },
    },
  }
}

describe("Vault discovery", () => {
  it("finds the Vaults of the first indexes and stops after a gap", async () => {
    const { deps, asked } = chain([0, 1, 2])
    const found = await discoverVaults(deps, { gap: 2 })
    expect(found.map((f) => f.index)).toEqual([0, 1, 2])
    expect(asked).toEqual(["v0", "v1", "v2", "v3", "v4"])
  })

  it("steps over a failed create, an index with no Vault", async () => {
    const { deps } = chain([0, 2])
    const found = await discoverVaults(deps, { gap: 2 })
    expect(found.map((f) => f.index)).toEqual([0, 2])
  })

  it("ends at the limit, so one walk has a fixed request budget", async () => {
    const { deps, asked } = chain(Array.from({ length: 100 }, (_, i) => i))
    const found = await discoverVaults(deps, { limit: 5 })
    expect(found).toHaveLength(5)
    expect(asked).toHaveLength(5)
  })

  it("stops when aborted", async () => {
    const { deps } = chain([0])
    const controller = new AbortController()
    controller.abort()
    await expect(discoverVaults(deps, { signal: controller.signal })).rejects.toThrow()
  })

  it("names the next index one past the last found", () => {
    expect(nextVaultIndex([])).toBe(0)
    expect(nextVaultIndex([{ index: 0 }, { index: 2 }])).toBe(3)
  })
})
