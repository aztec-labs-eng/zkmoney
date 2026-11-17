// @vitest-environment node
/**
 * The rail keys the scan with the account's own deposit nullifier hiding key, and reads the
 * broadcaster's artifact for the class its instance runs.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import { describe, expect, it } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { fixed } from "../../src/engine"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  EcdsaK256AlphaAuthProvider,
  ObsidionAccount,
  ObsidionAccountContractManager,
  getBroadcasterArtifact,
  getHardcodedArtifact,
  sipaNullifierHidingKey,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { broadcasterArtifactOf, openSipaKeys } from "../../src/oxide/sipaRail"
import { answered, RAIL_CONFIG } from "./sipaRailFakes"

const TUPLE = {
  rollupVersion: "1",
  accountFactory: "0x00000000000000000000000000000000000000af",
} as OxideEnvTuple

describe("openSipaKeys", () => {
  it("hands the scan the account's nullifier hiding key", async () => {
    // Only registration uses the contract service and the PXE. The test never registers.
    const contractService = new ContractService(
      undefined,
      undefined,
      undefined,
      RAIL_CONFIG.network,
      { source: "local-ledger" },
    )
    const msk = Fr.random()
    const auth = new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer())
    const contractName = DEFAULT_CONTRACTS.obsidionAccountAlpha
    const manager = await ObsidionAccountContractManager.create(msk, await auth.getPasskeySet(), {
      artifact: await getHardcodedArtifact(contractName),
      contractName,
      pxe: undefined as never,
      contractService,
    })
    const account = new ObsidionAccount(await manager.getCompleteAddress(), manager, auth, {
      l1ChainId: 31337,
      rollupVersion: 1,
    })

    const keys = await openSipaKeys(
      { chain: { oxideTuple: answered(TUPLE) } } as never,
      fixed("wallet", undefined as unknown as ObsidionWallet),
      fixed("account", account),
      async () => msk,
    ).ready()

    expect(keys.nullifierHidingKey.equals(await sipaNullifierHidingKey(account))).toBe(true)
  })
})

describe("broadcasterArtifactOf", () => {
  const BROADCASTER = `0x${"0b".repeat(32)}`
  const nodeReporting = (currentContractClassId: { toString(): string }) =>
    ({
      node: { getContract: async () => ({ currentContractClassId }) },
    } as unknown as ObsidionWallet)
  const catalogDown = new Error("catalog unreachable")

  it("hands back the bundled artifact without a class catalog, reading no instance", async () => {
    const wallet = {
      node: { getContract: () => Promise.reject(new Error("node unreachable")) },
    } as unknown as ObsidionWallet

    await expect(broadcasterArtifactOf(undefined)(wallet, BROADCASTER)).resolves.toBe(
      await getBroadcasterArtifact(),
    )
  })

  it("reads the instance the caller passes in place of the node's", async () => {
    const bundled = await getBroadcasterArtifact()
    const bundledClass = (await getContractClassFromArtifact(bundled)).id
    const read = broadcasterArtifactOf(() => Promise.reject(catalogDown))
    const wallet = nodeReporting(Fr.random())

    await expect(read(wallet, BROADCASTER, { currentContractClassId: bundledClass })).resolves.toBe(
      bundled,
    )
    await expect(read(wallet, BROADCASTER)).rejects.toBe(catalogDown)
  })

  it("refuses a catalog artifact whose class is not the live instance's", async () => {
    const read = broadcasterArtifactOf(() => getBroadcasterArtifact())

    await expect(read(nodeReporting(Fr.random()), BROADCASTER)).rejects.toThrow(/differs/)
  })
})
