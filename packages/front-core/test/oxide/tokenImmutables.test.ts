import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { describe, expect, it } from "vitest"
import { portalTokenImmutables } from "../../src/oxide/tokenImmutables"

const PORTAL = `0x${"aa".repeat(20)}`
const TEE_REGISTRY = `0x${"bb".repeat(20)}`
const CAP = 5_000n

const published = {
  portal: PORTAL,
  teeRegistry: TEE_REGISTRY,
  name: "Dai",
  symbol: "DAI",
  decimals: 18,
  maxNoteAmount: CAP.toString(),
}

/** A portal that holds `teeRegistry` and `cap` on L1. */
const portal = (teeRegistry = TEE_REGISTRY, cap = CAP) =>
  ({
    address: EthAddress.fromString(PORTAL),
    getTeeRegistry: async () => EthAddress.fromString(teeRegistry),
    getTxAmountCap: async () => cap,
  } as unknown as OxidePortalContract)

describe("portalTokenImmutables", () => {
  it("takes the published immutables a portal agrees with", async () => {
    const read = await portalTokenImmutables(portal(), published)
    expect({
      ...read,
      portal: read.portal.toString(),
      teeRegistry: read.teeRegistry.toString(),
    }).toEqual({ ...published, maxNoteAmount: CAP })
  })

  it.each([
    { differs: "TEE registry", onL1: portal(`0x${"cc".repeat(20)}`) },
    { differs: "amount cap", onL1: portal(TEE_REGISTRY, CAP + 1n) },
  ])("refuses published immutables whose $differs is not the portal's", async ({ onL1 }) => {
    await expect(portalTokenImmutables(onL1, published)).rejects.toThrow()
  })
})
