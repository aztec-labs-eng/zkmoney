import { describe, expect, it, vi } from "vitest"
import { discoverSavingsPortal } from "../../../src/core/services/savings/savingsDiscovery"

const FACTORY = "0x00000000000000000000000000000000000000ff"
const SKY_PORTAL = "0x00000000000000000000000000000000000000bb"

describe("discoverSavingsPortal", () => {
  it("reads the Sky portal off the DAI entry's escrow factory", async () => {
    const readContract = vi.fn(async () => SKY_PORTAL)
    await expect(
      discoverSavingsPortal({ readContract } as never, { skyEscrowFactory: FACTORY }),
    ).resolves.toBe(SKY_PORTAL)
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: FACTORY, functionName: "SUSDS_PORTAL" }),
    )
  })

  it("finds nothing where the DAI entry names no factory", async () => {
    const readContract = vi.fn()
    await expect(discoverSavingsPortal({ readContract } as never, {})).resolves.toBeUndefined()
    expect(readContract).not.toHaveBeenCalled()
  })
})
