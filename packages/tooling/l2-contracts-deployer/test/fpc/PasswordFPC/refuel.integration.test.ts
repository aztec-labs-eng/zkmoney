/**
 * The PasswordFPC refuel against a real chain: a live instance tops itself up from a bridged
 * deposit, paying for the claim out of the claimed amount, while the admin that signs nothing
 * keeps exactly the fee juice it had.
 *
 * What sandbox CANNOT prove: its fees are tiny, so the declared budget's distance from the
 * contract's `REFUEL_MAX_FEE` ceiling only matters on testnet.
 */
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { L1FeeJuicePortalManager, type L2AmountClaim } from "@aztec/aztec.js/ethereum"
import { createLogger } from "@aztec/foundation/log"
import {
  ANVIL_TEST_MNEMONIC,
  AZTEC_NODE_URL,
  L1_CHAIN_ID,
  L1_RPC_URL,
} from "@obsidion/core/constants"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { ObsidionWalletTest } from "@obsidion/sdk/test"
import { FeeJuiceBridgeHandler } from "../../../src/fpc/FeeJuiceBridgeHandler.js"
import {
  fileBootstrapClaimStore,
  type BootstrapClaimStore,
  type ChainIdentity,
  type ClaimRecord,
} from "../../../src/fpc/bootstrapClaimStore.js"
import {
  bootstrapPasswordFpc,
  derivePasswordFpcInstance,
  type BootstrapDeps,
  type BootstrapParams,
  type BootstrapResult,
} from "../../../src/fpc/bootstrapPasswordFpc.js"
import { warpUntilMessageReady } from "../../../src/fpc/bootstrapPasswordFpcForDeploy.js"
import { refuelPasswordFpc } from "../../../src/fpc/refuelPasswordFpc.js"
import { FPC_TEST_L1_ACCOUNT_INDEX, setupFeesTestHarnessWithBridge } from "../utils.js"

const PASSWORD = "sandbox-refuel-password"
const MAX_FEE = 1000000000000000000000n
const BRIDGE_AMOUNT = 1000n * 10n ** 18n
const THRESHOLD = 100n * 10n ** 18n

describe("PasswordFPC refuel", () => {
  let wallet: ObsidionWalletTest
  let bridgeHandler: FeeJuiceBridgeHandler
  let portalManager: L1FeeJuicePortalManager
  let chain: ChainIdentity
  let deps: BootstrapDeps
  let params: BootstrapParams
  let admin: AztecAddress
  let live: BootstrapResult

  const feeJuiceOf = async (owner: AztecAddress) => await bridgeHandler.getL2Balance(owner, admin)
  const freshStore = (): BootstrapClaimStore =>
    fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-refuel-")))

  beforeAll(async () => {
    const harness = await setupFeesTestHarnessWithBridge()
    wallet = harness.wallet
    bridgeHandler = harness.bridgeHandler
    admin = harness.deployerAccount.getAddress()

    const pre = await import(
      "../../../../../contracts/src/artifacts/target/password_fpc/password_fpc-PasswordFPC.json"
    )
    params = {
      salt: Fr.random(),
      password: PASSWORD,
      maxFee: MAX_FEE,
      threshold: THRESHOLD,
      bridgeAmount: BRIDGE_AMOUNT,
      artifact: loadContractArtifact(pre as unknown as NoirCompiledContract),
    }

    const l1 = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
      ANVIL_TEST_MNEMONIC,
      FPC_TEST_L1_ACCOUNT_INDEX,
      L1_RPC_URL.LOCAL,
      L1_CHAIN_ID.LOCAL,
    )
    portalManager = await L1FeeJuicePortalManager.new(
      wallet.node as never,
      l1,
      createLogger("test:passwordfpc-refuel"),
    )
    const info = await wallet.node.getNodeInfo()
    const genesis = await l1.getBlock({ blockNumber: 0n } as never)
    chain = {
      l1ChainId: L1_CHAIN_ID.LOCAL.toString(),
      l1GenesisHash: genesis.hash,
      rollupAddress: info.l1ContractAddresses.rollupAddress.toString(),
      portal: info.l1ContractAddresses.feeJuicePortalAddress.toString(),
    }

    deps = {
      node: wallet.node,
      wallet: wallet as unknown as ObsidionWalletBackend,
      admin: harness.deployerAccount as never,
      store: freshStore(),
      chain,
      bridge: async (recipient, amount) => {
        while ((await bridgeHandler.getL1Balance()) < amount) await bridgeHandler.mintOnL1()
        return await portalManager.bridgeTokensPublic(recipient, amount, false)
      },
      awaitMessageReady: async (messageHash) =>
        await warpUntilMessageReady(wallet.node as never, AZTEC_NODE_URL, messageHash),
    }

    live = await bootstrapPasswordFpc(deps, params)
  }, 900_000)

  const recordOf = (claim: L2AmountClaim): ClaimRecord => ({
    chain,
    claimAmount: claim.claimAmount.toString(),
    claimSecret: claim.claimSecret.toString(),
    messageLeafIndex: claim.messageLeafIndex.toString(),
    messageHash: claim.messageHash,
  })

  it("leaves a reserve above the threshold alone, bridging nothing", async () => {
    const before = await feeJuiceOf(live.instance.address)
    expect(before).toBeGreaterThan(THRESHOLD)
    const l1Before = await bridgeHandler.getL1Balance()

    const result = await refuelPasswordFpc(deps, params)

    expect(result.action.kind).toBe("skip")
    expect(await feeJuiceOf(live.instance.address)).toBe(before)
    expect(await bridgeHandler.getL1Balance()).toBe(l1Before)
  }, 300_000)

  it("tops a reserve under the threshold up, paid for by the FPC itself", async () => {
    const before = await feeJuiceOf(live.instance.address)
    const adminBefore = await feeJuiceOf(admin)

    // A threshold above the reserve stands in for a drained FPC: the balance only decides whether
    // the refuel runs, never how it pays.
    const result = await refuelPasswordFpc(deps, { ...params, threshold: before + 1n })

    expect(result.action).toEqual({ kind: "refuel", balance: before, resume: false })
    const after = await feeJuiceOf(live.instance.address)
    expect(after).toBeGreaterThan(before)
    // The claim's own fee came out of the claimed amount, so the full bridge never lands.
    expect(after - before).toBeLessThan(BRIDGE_AMOUNT)
    expect(after - before).toBeGreaterThan(BRIDGE_AMOUNT / 2n)
    expect(await feeJuiceOf(admin)).toBe(adminBefore)
    expect(await deps.store.load(live.instance.address.toString())).toBeUndefined()
  }, 900_000)

  it("resumes a bridged-but-unclaimed deposit without bridging again", async () => {
    const store = freshStore()
    const crashing: BootstrapDeps = {
      ...deps,
      store,
      awaitMessageReady: async () => {
        throw new Error("simulated crash after the deposit, before the claim")
      },
    }
    const before = await feeJuiceOf(live.instance.address)
    await expect(
      refuelPasswordFpc(crashing, { ...params, threshold: before + 1n }),
    ).rejects.toThrow(/simulated crash/)
    expect(await feeJuiceOf(live.instance.address)).toBe(before)

    const l1Before = await bridgeHandler.getL1Balance()
    // Any threshold: a pending claim is consumed whatever the balance.
    const result = await refuelPasswordFpc({ ...deps, store }, { ...params, threshold: 0n })

    expect(result.action).toEqual({ kind: "refuel", balance: before, resume: true })
    expect(await bridgeHandler.getL1Balance()).toBe(l1Before)
    expect(await feeJuiceOf(live.instance.address)).toBeGreaterThan(before)
    expect(await store.load(live.instance.address.toString())).toBeUndefined()
  }, 900_000)

  it("consumes the deposit a bootstrap left behind", async () => {
    // The outstanding-deposit case the bootstrap refuses on: a whole instance with a live record.
    const store = freshStore()
    while ((await bridgeHandler.getL1Balance()) < BRIDGE_AMOUNT) await bridgeHandler.mintOnL1()
    const claim = await portalManager.bridgeTokensPublic(
      live.instance.address,
      BRIDGE_AMOUNT,
      false,
    )
    await store.stage(live.instance.address.toString(), recordOf(claim))
    const before = await feeJuiceOf(live.instance.address)

    await expect(bootstrapPasswordFpc({ ...deps, store }, params)).rejects.toThrow(
      /unclaimed deposit/,
    )
    await refuelPasswordFpc({ ...deps, store }, { ...params, threshold: 0n })

    expect(await feeJuiceOf(live.instance.address)).toBeGreaterThan(before)
    expect(await store.load(live.instance.address.toString())).toBeUndefined()
    expect((await bootstrapPasswordFpc({ ...deps, store }, params)).created).toBe(false)
  }, 900_000)

  it("refuses an address nothing is deployed at", async () => {
    const absent = { ...params, salt: Fr.random() }
    const derived = await derivePasswordFpcInstance(absent, admin)
    const l1Before = await bridgeHandler.getL1Balance()

    await expect(refuelPasswordFpc(deps, absent)).rejects.toThrow(/no PasswordFPC at/)

    expect(await feeJuiceOf(derived.address)).toBe(0n)
    expect(await bridgeHandler.getL1Balance()).toBe(l1Before)
  }, 300_000)
})
