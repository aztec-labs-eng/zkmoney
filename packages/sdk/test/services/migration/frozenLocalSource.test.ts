/**
 * Opening a frozen source of this generation: a withdrawal needs no migration route, and an upgrade
 * needs the one the destination's migration feature publishes. The account, the refund runtime and
 * the sources are real; the L1 reads, the node and the PXE are fakes.
 */
import { describe, expect, it, vi } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { ObsidionAccountContractManager } from "../../../src/obsidion/alpha/account/ObsidionAccountContractManager.js"
import { FrozenMetadataMigrationSource } from "../../../src/services/migration/FrozenMetadataMigrationSource.js"
import { createLocalMetadataMigrationSource } from "../../../src/services/migration/FrozenRefundMigrationRuntime.js"
import { FrozenWithdrawalSource } from "../../../src/services/migration/FrozenWithdrawalSource.js"
import { SoftwareWebauthnKey } from "../../utils/wallet/softwareWebauthn.js"

const addr = (byte: string) => `0x${byte.repeat(20)}` as `0x${string}`
const SOURCE = addr("51")
const DESTINATION = addr("de")
const DAI = addr("da")
const NO_FEATURE = "the destination publishes no migration feature for it"
const NOTHING_SELECTED = "Invalid frozen refund selection"
const migrationFeature = {
  id: "fea-migration-dai",
  project: "migration",
  bridges: { destination: "brg-dai" },
  contracts: { migrationExecutor: addr("e1"), migrationExecutorSubsidy: addr("5b") },
  variables: { sourcePortal: SOURCE, payoutToken: DAI },
}

async function options(
  withdrawal: boolean,
  features: unknown[],
  executors: object = { plainWithdrawalExecutor: addr("9a") },
) {
  const provider = new SoftwareWebauthnKey(new Uint8Array(32).fill(1)).provider()
  const contractName = DEFAULT_CONTRACTS.obsidionAccountAlpha
  const manager = await ObsidionAccountContractManager.create(
    new Fr(42n),
    await provider.getPasskeySet(),
    {
      artifact: await getHardcodedArtifact(contractName),
      contractName,
      pxe: {} as never,
      contractService: {} as never,
    },
  )
  const instance = await manager.getContractInstance()
  const info = {
    l1ChainId: 31337,
    rollupVersion: 1,
    nodeVersion: "6.0.0",
    l1ContractAddresses: { rollupAddress: EthAddress.fromString(addr("77")) },
  }
  const account = new ObsidionAccount(await manager.getCompleteAddress(), manager, provider, info)
  const getTokenContract = vi.fn(async () => ({ address: AztecAddress.fromBigIntUnsafe(9n) }))
  return {
    getTokenContract,
    options: {
      client: {
        readContract: async ({ functionName }: { functionName: string }) => {
          const reads: Record<string, unknown> = { $frozen: true, UNDERLYING: DAI }
          if (!(functionName in reads)) throw new Error(`unexpected read of ${functionName}`)
          return reads[functionName]
        },
      },
      wallet: {
        node: { getNodeInfo: async () => info },
        pxe: { getContractInstance: async () => instance },
      },
      account,
      owner: addr("0a"),
      teeSigner: {},
      source: {
        tuple: { portal: SOURCE, ...executors },
        tokenService: { getTokenContract },
      },
      destination: {
        portal: DESTINATION,
        operationExecutor: addr("0e"),
        generation: { depositSIPAFactory: addr("f0") },
        rollupVersion: 1n,
      },
      registered: { user: account.getAddress() },
      batches: { get: async () => undefined, set: async () => {} },
      depositDescriptors: async () => [],
      destinationDeployment: { bridges: [{ id: "brg-dai", portal: DESTINATION }], features },
      withdrawal,
    } as never as Parameters<typeof createLocalMetadataMigrationSource>[0],
  }
}

describe("createLocalMetadataMigrationSource", () => {
  it("opens a withdrawal with no migration feature, on a runtime with no route", async () => {
    const opened = await createLocalMetadataMigrationSource((await options(true, [])).options)

    expect(opened).toBeInstanceOf(FrozenWithdrawalSource)
    expect((opened as FrozenWithdrawalSource).runtime.migration).toBeUndefined()
  })

  it("refunds to an address through its plain executor, else through its MultiStepExecutor", async () => {
    const plain = { plainWithdrawalExecutor: addr("9a") }
    const multiStep = {
      features: [
        {
          id: "fea-multistep",
          project: "multistep",
          bridges: {},
          contracts: { multiStepExecutor: addr("e7") },
          variables: {},
        },
      ],
    }
    const open = async (executors: object) => {
      const { options: opened } = await options(true, [], executors)
      const source = (await createLocalMetadataMigrationSource(opened)) as FrozenWithdrawalSource
      return source.runtime
    }
    const [viaPlain, viaMultiStep, listsBoth] = await Promise.all(
      [plain, multiStep, { ...plain, ...multiStep }].map(open),
    )

    // A runtime's identity names the executor its refunds pay.
    expect(listsBoth!.identity).toBe(viaPlain!.identity)
    expect(viaMultiStep!.identity).not.toBe(viaPlain!.identity)
    // The executor call is built, or refused, before the selection is read.
    for (const runtime of [viaPlain!, viaMultiStep!])
      await expect(runtime.build({ kind: "note", ids: [] }, addr("12"), 0n)).rejects.toThrow(
        NOTHING_SELECTED,
      )
  })

  it("refuses an upgrade with no migration feature before it builds the runtime", async () => {
    const { options: refused, getTokenContract } = await options(false, [])

    await expect(createLocalMetadataMigrationSource(refused)).rejects.toThrow(NO_FEATURE)
    expect(getTokenContract).not.toHaveBeenCalled()
  })

  it("opens both a withdrawal and an upgrade on the published migration route", async () => {
    const withdrawal = await createLocalMetadataMigrationSource(
      (
        await options(true, [migrationFeature])
      ).options,
    )
    const upgrade = await createLocalMetadataMigrationSource(
      (
        await options(false, [migrationFeature])
      ).options,
    )

    expect(withdrawal).toBeInstanceOf(FrozenWithdrawalSource)
    expect((withdrawal as FrozenWithdrawalSource).runtime.migration?.sourcePortal).toBe(SOURCE)
    expect(upgrade).toBeInstanceOf(FrozenMetadataMigrationSource)
  })
})
