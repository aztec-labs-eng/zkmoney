/**
 * The Savings asset the profile lists is whatever the pinned entry's Sky escrow factory serves: no
 * factory, no Savings; a factory on another DAI portal is a wrong pin, not a Savings deployment.
 */
import { describe, expect, it } from "vitest"
import { readSavingsPortal, type SkyFactoryReader } from "../src/savingsPortal.js"

const DAI_PORTAL = "0x" + "d1".repeat(20)
const SUSDS_PORTAL = "0x" + "5d".repeat(20)
const FACTORY = "0x" + "fa".repeat(20)

const factory = (portals: Record<"DAI_PORTAL" | "SUSDS_PORTAL", string>): SkyFactoryReader => ({
  readContract: async ({ address, functionName }) => {
    expect(address).toBe(FACTORY)
    return portals[functionName] as `0x${string}`
  },
})

describe("readSavingsPortal", () => {
  it("is undefined where the entry names no Sky escrow factory", async () => {
    const client: SkyFactoryReader = {
      readContract: async () => {
        throw new Error("no read expected")
      },
    }
    await expect(readSavingsPortal(client, { portal: DAI_PORTAL })).resolves.toBeUndefined()
  })

  it("is the sUSDS portal the factory deposits into, whatever the pinned portal's case", async () => {
    const client = factory({ DAI_PORTAL, SUSDS_PORTAL })
    await expect(
      readSavingsPortal(client, {
        portal: DAI_PORTAL.toUpperCase().replace("0X", "0x"),
        skyEscrowFactory: FACTORY,
      }),
    ).resolves.toBe(SUSDS_PORTAL)
  })

  it("refuses a factory that moves DAI through another portal than the pinned one", async () => {
    const other = "0x" + "0d".repeat(20)
    const client = factory({ DAI_PORTAL: other, SUSDS_PORTAL })
    await expect(
      readSavingsPortal(client, { portal: DAI_PORTAL, skyEscrowFactory: FACTORY }),
    ).rejects.toThrow(`moves DAI through ${other}, not the pinned deployment ${DAI_PORTAL}`)
  })
})
