/** Handing a ClaimFPC its config: every function of the FPC reads it from the PXE that runs it. */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { FunctionCall } from "@aztec-labs/aztec.js/abi"
import { beforeAll, describe, expect, it } from "vitest"
import type { ObsidionWallet } from "../../../src/obsidion/ObsidionWallet.js"
import {
  registerSponsorFpc,
  type DeployedClaimFpc,
} from "../../../src/services/claimFpc/claimSponsor.js"
import {
  getClaimFPCArtifact,
  makeTestClaimFpcConfig,
  openRailSpec,
} from "../../utils/claimFpc/testClaimFpcConfig.js"

/** Wallets over one PXE: the FPCs whose config it was handed, and the error its next store throws. */
function fakePxe() {
  const stored: string[] = []
  const next = { error: undefined as Error | undefined }
  const pxe = {
    getContractInstance: async () => ({ originalContractClassId: 1 }),
    getContractArtifact: async () => fpc(1n).fpcArtifact,
  }
  const wallet = () =>
    ({
      pxe,
      registerSender: async () => {},
      executeUtility: async (call: FunctionCall) => {
        const { error } = next
        next.error = undefined
        if (error) throw error
        expect(call.name).toBe("store_config")
        stored.push(call.to.toString())
        return { result: [], offchainEffects: [] }
      },
    } as unknown as ObsidionWallet)
  return { stored, next, wallet }
}

let shared: Omit<DeployedClaimFpc, "fpcAddress">
const fpc = (at: bigint): DeployedClaimFpc => ({
  ...shared,
  fpcAddress: AztecAddress.fromBigIntUnsafe(at),
})

beforeAll(async () => {
  const { config } = await makeTestClaimFpcConfig([openRailSpec()])
  shared = { fpcArtifact: await getClaimFPCArtifact(), config }
})

describe("registerSponsorFpc", () => {
  it("hands each FPC its config once per PXE, over calls that overlap and wallets that share it", async () => {
    const { stored, wallet } = fakePxe()
    const first = wallet()

    await Promise.all([registerSponsorFpc(first, fpc(1n)), registerSponsorFpc(first, fpc(1n))])
    await registerSponsorFpc(wallet(), fpc(1n))
    await registerSponsorFpc(first, fpc(2n))
    expect(stored).toEqual([fpc(1n), fpc(2n)].map(({ fpcAddress }) => fpcAddress.toString()))

    const other = fakePxe()
    await registerSponsorFpc(other.wallet(), fpc(1n))
    expect(other.stored).toEqual([fpc(1n).fpcAddress.toString()])
  })

  it("hands it again after the PXE refused it", async () => {
    const { next, stored, wallet } = fakePxe()
    const only = wallet()
    next.error = new Error("PXE is busy")

    await expect(registerSponsorFpc(only, fpc(1n))).rejects.toThrow("PXE is busy")
    await registerSponsorFpc(only, fpc(1n))
    expect(stored).toHaveLength(1)
  })
})
