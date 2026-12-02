// @vitest-environment node
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideDeployment } from "@obsidion/core/oxide"
import { pageFpcRefuel } from "../../../src/engine/fees/fpcRefuel"
import { SCAN_BLOCKS } from "../../../src/engine/fees/fpcRefuelDeposits"
import { fixed } from "../../../src/engine/runtime/service"

const FPC = { address: AztecAddress.fromBigIntUnsafe(0xfcn), artifact: {} as never }
const PORTAL = `0x${"aa".repeat(20)}`
const ROLLUP_VERSION = 4_248_422_647
const HEAD = 2_000_000n
const THRESHOLD = 1_500n

describe("the page's FPC refuel check", () => {
  it("starts an FPC's first scan at the earliest deployment the manifest lists on the node's rollup", async () => {
    const deployments = [
      deployment(String(ROLLUP_VERSION), "1200000"),
      deployment("1", "10"),
      deployment(String(ROLLUP_VERSION), "1000000"),
    ]
    const check = await pageFpcRefuel(
      fixed("wallet", emptyFpcWallet() as never),
      { publicClient: () => emptyL1 as never, threshold: 1n },
      { manifestDeployments: { read: async () => deployments } as never },
    ).ready()

    expect(await check.refuel(FPC)).toEqual({ portal: PORTAL, block: 1_000_000n + SCAN_BLOCKS })
  })

  it("leaves an FPC at the threshold alone, without reading L1", async () => {
    const check = await pageFpcRefuel(
      fixed("wallet", emptyFpcWallet(THRESHOLD) as never),
      { publicClient: () => downL1 as never, threshold: THRESHOLD },
      { manifestDeployments: { read: async () => [] } as never },
    ).ready()

    expect(await check.refuel(FPC)).toBeUndefined()
  })
})

const deployment = (rollupVersion: string, deployedAtBlock: string) =>
  ({
    rollupVersion,
    bridges: [{ tuple: { rollupVersion, portal: "0xabc", deployedAtBlock } }],
  } as unknown as OxideDeployment)

/** An L1 whose fee juice portal holds no deposit to the FPC. */
const emptyL1 = {
  getBlockNumber: async () => HEAD,
  getBlock: async () => ({ number: HEAD - 64n }),
  getContractEvents: async () => [],
}

/** An L1 that answers nothing. */
const downL1 = {
  getBlockNumber: () => Promise.reject(new Error("L1 down")),
  getBlock: () => Promise.reject(new Error("L1 down")),
  getContractEvents: () => Promise.reject(new Error("L1 down")),
}

/** A wallet on the rollup whose node holds `balance` fee juice for the FPC. */
function emptyFpcWallet(balance = 0n) {
  const node = {
    getProtocolContractAddresses: async () => ({ feeJuice: AztecAddress.fromBigIntUnsafe(5n) }),
    getPublicStorageAt: async () => new Fr(balance),
    getNodeInfo: async () => ({
      l1ContractAddresses: { feeJuicePortalAddress: { toString: () => PORTAL } },
    }),
  }
  return {
    node,
    getNodeIdentity: async () => ({ l1ChainId: 1, rollupVersion: ROLLUP_VERSION }),
  }
}
