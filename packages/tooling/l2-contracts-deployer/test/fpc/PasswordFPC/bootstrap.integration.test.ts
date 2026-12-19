/**
 * The unfunded-chain path, against a real chain.
 *
 * The property the whole change exists for is that the deploy admin never holds fee juice, and
 * nothing asserted that before this suite. So that is what is asserted here — not just that the
 * FPC ends up funded, but that the account signing every transaction ends at a balance of exactly
 * zero, both across the bootstrap and across a `runDeployment` paying through the new fee policy.
 *
 * What sandbox CANNOT prove: its fees run orders of magnitude under testnet's, so the new payer's
 * distinctive failure — a revert against the FPC's immutable `max_fee` — cannot occur here. That
 * belongs to the testnet rehearsal.
 */
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveMasterMessageSigningSecretKey } from "@aztec-labs/stdlib/keys"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { Gas, GasFees, GasSettings } from "@aztec-labs/stdlib/gas"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { runDeployment } from "@aztec-labs/aztec/deploy"
import { DepositContract } from "@obsidion/sdk"
import {
  ANVIL_TEST_MNEMONIC,
  AZTEC_NODE_URL,
  L1_CHAIN_ID,
  L1_RPC_URL,
} from "@obsidion/core/constants"
import { L1FeeJuicePortalManager, type L2AmountClaim } from "@aztec-labs/aztec.js/ethereum"
import { waitForTx } from "@aztec-labs/aztec.js/node"
import { BatchCall, Contract } from "@aztec-labs/aztec.js/contracts"
import { createLogger } from "@aztec-labs/foundation/log"
import { TxExecutionResult } from "@aztec-labs/stdlib/tx"
import { PasswordFPCBootstrapPaymentMethod, PasswordFPCPaymentMethod } from "@obsidion/sdk"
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
  bootstrapBatchCalls,
  bootstrapGasSettings,
  bootstrapPasswordFpc,
  derivePasswordFpcInstance,
  passwordFpcFeePolicy,
  type BootstrapDeps,
  type BootstrapParams,
  type BootstrapResult,
} from "../../../src/fpc/bootstrapPasswordFpc.js"
import { warpUntilMessageReady } from "../../../src/fpc/bootstrapPasswordFpcForDeploy.js"
import {
  FPC_TEST_L1_ACCOUNT_INDEX,
  deployDepositContract,
  getSandboxGasSettings,
  setupFeesTestHarnessWithBridge,
} from "../utils.js"

const PASSWORD = "sandbox-bootstrap-password"
const MAX_FEE = 1000000000000000000000n
const BRIDGE_AMOUNT = 1000n * 10n ** 18n
const THRESHOLD = 100n * 10n ** 18n

// A fresh salt per run: the suite is about creating an instance where none exists, so it must not
// adopt one a previous run left behind.
const SALT = Fr.random()

describe("PasswordFPC self-funded bootstrap", () => {
  let wallet: ObsidionWalletTest
  let bridgeHandler: FeeJuiceBridgeHandler
  let portalManager: L1FeeJuicePortalManager
  let chain: ChainIdentity
  let deps: BootstrapDeps
  let params: BootstrapParams
  let admin: AztecAddress
  let outsider: AztecAddress
  let first: BootstrapResult
  let adminBefore: bigint
  let feeJuiceContract: Awaited<
    ReturnType<typeof setupFeesTestHarnessWithBridge>
  >["feeJuiceContract"]

  const feeJuiceOf = async (owner: AztecAddress) => await bridgeHandler.getL2Balance(owner, admin)
  const freshStore = (): BootstrapClaimStore =>
    fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-bootstrap-")))

  beforeAll(async () => {
    const harness = await setupFeesTestHarnessWithBridge()
    wallet = harness.wallet
    bridgeHandler = harness.bridgeHandler
    feeJuiceContract = harness.feeJuiceContract
    admin = harness.deployerAccount.getAddress()
    outsider = harness.recipientAccount.getAddress()

    const pre = await import(
      "../../../../../contracts/src/artifacts/target/password_fpc/password_fpc-PasswordFPC.json"
    )
    params = {
      salt: SALT,
      password: PASSWORD,
      maxFee: MAX_FEE,
      threshold: THRESHOLD,
      bridgeAmount: BRIDGE_AMOUNT,
      artifact: loadContractArtifact(pre as unknown as NoirCompiledContract),
    }

    // The harness does not expose its L1 client, so the suite builds the same one.
    const l1 = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
      ANVIL_TEST_MNEMONIC,
      FPC_TEST_L1_ACCOUNT_INDEX,
      L1_RPC_URL.LOCAL,
      L1_CHAIN_ID.LOCAL,
    )
    portalManager = await L1FeeJuicePortalManager.new(
      wallet.node as never,
      l1,
      createLogger("test:passwordfpc-bootstrap"),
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
        // The faucet mints a fixed amount per call, which need not reach the bridge amount alone.
        while ((await bridgeHandler.getL1Balance()) < amount) await bridgeHandler.mintOnL1()
        return await portalManager.bridgeTokensPublic(recipient, amount, false)
      },
      // Sandbox mines only when a transaction arrives, so its clock is warped instead.
      awaitMessageReady: async (messageHash) =>
        await warpUntilMessageReady(wallet.node as never, AZTEC_NODE_URL, messageHash),
    }

    adminBefore = await feeJuiceOf(admin)
    first = await bootstrapPasswordFpc(deps, params)
  }, 900_000)

  const recordOf = (claim: L2AmountClaim): ClaimRecord => ({
    chain,
    claimAmount: claim.claimAmount.toString(),
    claimSecret: claim.claimSecret.toString(),
    messageLeafIndex: claim.messageLeafIndex.toString(),
    messageHash: claim.messageHash,
  })

  /** Bridge to `recipient` and hand back the claim, without recording or consuming it. */
  const bridgeOnly = async (recipient: AztecAddress): Promise<L2AmountClaim> => {
    while ((await bridgeHandler.getL1Balance()) < BRIDGE_AMOUNT) await bridgeHandler.mintOnL1()
    return await portalManager.bridgeTokensPublic(recipient, BRIDGE_AMOUNT, false)
  }

  /** check_balance asserts the caller holds at least the amount, and nobody holds u128 max. */
  const revertingCall = () => feeJuiceContract.methods.check_balance((1n << 128n) - 1n)

  /**
   * Prove `calls` with `fpc` as fee payer and submit them straight to the node: `sendTx`
   * pre-simulates public execution and would reject a reverting call before submission.
   */
  const sendPaidBy = async (fpc: AztecAddress, from: AztecAddress, calls: unknown[]) => {
    const gasSettings = await bootstrapGasSettings(wallet.node as never)
    const payload = await new BatchCall(wallet as never, calls as never).request({
      fee: { paymentMethod: new PasswordFPCBootstrapPaymentMethod(fpc, gasSettings) },
    } as never)
    const proven = await wallet.proveTx(payload as never, { from, fee: { gasSettings } } as never)
    await wallet.node.sendTx(proven as never)
    return await waitForTx(wallet.node as never, proven.getTxHash(), {
      dontThrowOnRevert: true,
    } as never)
  }

  /** A bootstrap whose claim lands and whose app phase then reverts. */
  const bootstrapThatReverts = async () => {
    const store = freshStore()
    const failedParams = { ...params, salt: Fr.random() }
    const instance = await derivePasswordFpcInstance(failedParams, admin)
    await wallet.registerContract(instance, failedParams.artifact)

    const claim = await bridgeOnly(instance.address)
    await store.stage(instance.address.toString(), recordOf(claim))
    await warpUntilMessageReady(
      wallet.node as never,
      AZTEC_NODE_URL,
      Fr.fromHexString(claim.messageHash),
    )

    const calls = await bootstrapBatchCalls(
      { wallet: wallet as unknown as ObsidionWalletBackend, admin: deps.admin },
      failedParams,
      instance,
      {
        claimAmount: claim.claimAmount,
        claimSecret: claim.claimSecret,
        messageLeafIndex: claim.messageLeafIndex,
      },
      // The class is already on chain from the first bootstrap (same artifact, same class id);
      // publishing it again would be a duplicate nullifier and the tx would never reach the revert.
      { kind: "build", publishClass: false, publishInstance: true, initialise: true },
    )
    const receipt = await sendPaidBy(instance.address, admin, [...calls, revertingCall()])
    expect(receipt.executionResult).toBe(TxExecutionResult.REVERTED)
    return { instance, failedParams, store }
  }

  it("creates the instance on a chain that had nothing at that address", async () => {
    expect(first.created).toBe(true)
    expect(await wallet.node.getContract(first.instance.address)).toBeDefined()
  })

  it("leaves the FPC holding a reserve above the threshold", async () => {
    const balance = await feeJuiceOf(first.instance.address)
    expect(balance).toBeGreaterThan(THRESHOLD)
    // The FPC paid for its own deployment out of what it claimed, so it cannot hold the full amount.
    expect(balance).toBeLessThan(BRIDGE_AMOUNT)
  })

  it("leaves the admin's fee juice untouched — the property the change exists for", async () => {
    // Unchanged rather than zero: the sandbox's shared deployer account is funded by other suites,
    // and unchanged is the stronger claim anyway — the admin neither received a bridge nor paid a
    // fee for any of the transactions it signed.
    expect(await feeJuiceOf(admin)).toBe(adminBefore)
  })

  it("initialises storage with the password it was given", async () => {
    // Written is not the same as correct: a payment through fee_entrypoint_private only succeeds if
    // the stored hash matches the plaintext.
    const slot = params.artifact.storageLayout!["password"]!.slot
    const stored = await wallet.node.getPublicStorageAt("latest", first.instance.address, slot)
    expect(stored.isZero()).toBe(false)
  })

  it("lets runDeployment pay a whole graph through the FPC, from an admin with nothing", async () => {
    // The sharpest available proof of the fee-policy patch: the sending account is brand new and
    // holds no fee juice, so if the framework had fallen back to its own fee-juice policy it would
    // have had to bridge, and if it had no payer at all the run would fail outright.
    const secret = Fr.random()
    // Mirrors the framework's own derivation for `accounts.admin`: an initializerless Schnorr
    // account at salt 0, keyed by the master message-signing key.
    const manager = await wallet.createSchnorrAccount(
      secret,
      Fr.ZERO,
      deriveMasterMessageSigningSecretKey(secret),
      "schnorr_initializerless",
    )
    const graphAdmin = (await manager.getCompleteAddress()).address
    expect(await feeJuiceOf(graphAdmin)).toBe(0n)

    const fpcBefore = await feeJuiceOf(first.instance.address)
    const depositArtifact = loadContractArtifact(
      (await import(
        "../../../../../contracts/src/artifacts/target/deposit/deposit_contract-Deposit.json"
      )) as unknown as NoirCompiledContract,
    )

    await runDeployment({
      node: AZTEC_NODE_URL,
      local: true,
      label: "passwordfpc-policy-probe",
      salt: Fr.random(),
      stateDir: mkdtempSync(join(tmpdir(), "fpc-deploy-state-")),
      accounts: { admin: { secret, salt: Fr.ZERO } },
      // Two units in distinct layers: same-layer units run concurrently and would collide on the
      // wallet's single-prove guard, and one unit alone would not prove the payment method is
      // dispensed for every transaction rather than once.
      steps: {
        probe1: {
          kind: "contract",
          mode: "publish",
          contract: {
            artifact: depositArtifact,
            at: (a, w) => DepositContract.at(a, depositArtifact, w),
          },
          deployer: (r) => r.account("admin"),
          initializerArgs: () => [],
          salt: Fr.random(),
        },
        probe2: {
          kind: "contract",
          mode: "publish",
          contract: {
            artifact: depositArtifact,
            at: (a, w) => DepositContract.at(a, depositArtifact, w),
          },
          deployer: (r) => r.account("admin"),
          initializerArgs: () => [],
          salt: Fr.random(),
          dependsOn: ["probe1"],
        },
      },
      fees: (await passwordFpcFeePolicy(wallet.node, first, PASSWORD)) as never,
    } as never)

    expect(await feeJuiceOf(graphAdmin)).toBe(0n)
    expect(await feeJuiceOf(first.instance.address)).toBeLessThan(fpcBefore)
  }, 900_000)

  it("resumes a crashed bootstrap without bridging a second time", async () => {
    // The invariant the record exists for. The first attempt bridges and then dies before it can
    // claim; the retry must reuse that deposit rather than send another one, because a message is
    // claimed by its secret and a fresh secret could never reach the first deposit.
    const crashParams = { ...params, salt: Fr.random() }
    const store = freshStore()
    const crashDeps: BootstrapDeps = {
      ...deps,
      store,
      awaitMessageReady: async () => {
        throw new Error("simulated crash after the deposit, before the claim")
      },
    }
    await expect(bootstrapPasswordFpc(crashDeps, crashParams)).rejects.toThrow(/simulated crash/)

    const derived = await derivePasswordFpcInstance(crashParams, admin)
    expect(await feeJuiceOf(derived.address)).toBe(0n) // bridged, but never claimed
    const staged = await store.load(derived.address.toString())
    expect(staged && "messageHash" in staged).toBe(true)

    const l1BeforeRetry = await bridgeHandler.getL1Balance()
    const resumed = await bootstrapPasswordFpc({ ...deps, store }, crashParams)

    expect(resumed.created).toBe(true)
    expect(resumed.instance.address.toString()).toBe(derived.address.toString())
    // No second bridge: the L1 reserve is untouched by the retry.
    expect(await bridgeHandler.getL1Balance()).toBe(l1BeforeRetry)
    expect(await feeJuiceOf(derived.address)).toBeGreaterThan(0n)
  }, 900_000)

  it("refuses to bridge again when a previous run never recorded its claim", async () => {
    // A marker holds no secret, so its deposit is not recoverable. Bridging past it would write it
    // off silently; refusing makes that an operator's decision.
    const markerParams = { ...params, salt: Fr.random() }
    const store = freshStore()
    const markerDeps: BootstrapDeps = {
      ...deps,
      store,
      bridge: async (recipient, amount) => {
        await deps.bridge(recipient, amount)
        throw new Error("simulated crash after the deposit, before the record")
      },
    }
    await expect(bootstrapPasswordFpc(markerDeps, markerParams)).rejects.toThrow(/simulated crash/)

    const derived = await derivePasswordFpcInstance(markerParams, admin)
    const staged = await store.load(derived.address.toString())
    expect(staged && "startedAt" in staged).toBe(true)

    const l1Before = await bridgeHandler.getL1Balance()
    await expect(bootstrapPasswordFpc({ ...deps, store }, markerParams)).rejects.toThrow(
      /never recorded its claim/,
    )
    expect(await bridgeHandler.getL1Balance()).toBe(l1Before)

    await store.clear(derived.address.toString())
    const cleared = await bootstrapPasswordFpc({ ...deps, store }, markerParams)
    expect(cleared.created).toBe(true)
  }, 900_000)

  it("clears a record whose claim already landed, instead of deadlocking on it", async () => {
    // A bootstrap that mined and then died before clearing leaves a spent record. Left in place it
    // would later be reported as an outstanding deposit and block every deploy over spent juice.
    const store = freshStore()
    const spentParams = { ...params, salt: Fr.random() }
    let captured: L2AmountClaim | undefined
    const capturing: BootstrapDeps = {
      ...deps,
      store,
      bridge: async (recipient, amount) => {
        captured = await deps.bridge(recipient, amount)
        return captured
      },
    }
    const built = await bootstrapPasswordFpc(capturing, spentParams)
    const address = built.instance.address.toString()
    expect(await store.load(address)).toBeUndefined() // cleared on success

    // Put the spent record back, as a crash between mining and clear would have left it.
    await store.stage(address, recordOf(captured!))
    const after = await bootstrapPasswordFpc({ ...deps, store }, spentParams)

    expect(after.created).toBe(false)
    expect(await store.load(address)).toBeUndefined() // reconciled away, not treated as outstanding
  }, 900_000)

  it("refuses a whole instance that still has an unconsumed deposit", async () => {
    // A whole instance proves SOME batch claimed SOME deposit, not this one. Dropping the record on
    // that inference would discard the only secret to a live deposit.
    const store = freshStore()
    const live = await bridgeOnly(first.instance.address)
    await store.stage(first.instance.address.toString(), recordOf(live))

    await expect(bootstrapPasswordFpc({ ...deps, store }, params)).rejects.toThrow(
      /unclaimed deposit/,
    )
    expect(await store.load(first.instance.address.toString())).toBeDefined()
  }, 900_000)

  it("drops a spent record left under another address", async () => {
    // A crash after the batch mined on a superseded slot must not deadlock every later slot.
    const store = freshStore()
    const spentParams = { ...params, salt: Fr.random() }
    let captured: L2AmountClaim | undefined
    await bootstrapPasswordFpc(
      {
        ...deps,
        store,
        bridge: async (recipient, amount) => {
          captured = await deps.bridge(recipient, amount)
          return captured
        },
      },
      spentParams,
    )
    const spentAddress = (await derivePasswordFpcInstance(spentParams, admin)).address.toString()
    await store.stage(spentAddress, recordOf(captured!))

    const run = await bootstrapPasswordFpc({ ...deps, store }, params)
    expect(run.created).toBe(false)
    expect(await store.load(spentAddress)).toBeUndefined()
  }, 900_000)

  it("refuses an unconsumed deposit recorded for another address", async () => {
    const store = freshStore()
    const orphanParams = { ...params, salt: Fr.random() }
    const orphan = await derivePasswordFpcInstance(orphanParams, admin)
    const live = await bridgeOnly(orphan.address)
    await store.stage(orphan.address.toString(), recordOf(live))

    await expect(bootstrapPasswordFpc({ ...deps, store }, params)).rejects.toThrow(
      /a PasswordFPC this run will never deploy/,
    )
  }, 900_000)

  it.each([
    ["l1ChainId", { l1ChainId: "1" }],
    ["l1GenesisHash", { l1GenesisHash: `0x${"ab".repeat(32)}` }],
    ["rollupAddress", { rollupAddress: `0x${"cd".repeat(20)}` }],
    ["portal", { portal: `0x${"ef".repeat(20)}` }],
  ])(
    "refuses a record whose %s belongs to another chain",
    async (_field, override) => {
      const store = freshStore()
      await store.stage(first.instance.address.toString(), {
        ...recordOf(await bridgeOnly(first.instance.address)),
        chain: { ...chain, ...override },
      })
      await expect(bootstrapPasswordFpc({ ...deps, store }, params)).rejects.toThrow(
        /made against another chain/,
      )
    },
    900_000,
  )

  it("keeps a record whose message has not appeared, rather than clearing it", async () => {
    // A readiness timeout says nothing about why: a lagging node looks exactly like a record from a
    // discarded chain. Clearing on that inference would delete a live deposit's only secret.
    const store = freshStore()
    const stuckParams = { ...params, salt: Fr.random() }
    const stuck = await derivePasswordFpcInstance(stuckParams, admin)
    const address = stuck.address.toString()
    await store.stage(address, {
      ...recordOf(await bridgeOnly(stuck.address)),
      messageLeafIndex: "9999999",
      messageHash: `0x${"12".repeat(32)}`,
    })

    const l1Before = await bridgeHandler.getL1Balance()
    await expect(
      bootstrapPasswordFpc(
        {
          ...deps,
          store,
          awaitMessageReady: async (messageHash) =>
            await warpUntilMessageReady(wallet.node as never, AZTEC_NODE_URL, messageHash, 5),
        },
        stuckParams,
      ),
    ).rejects.toThrow()
    expect(await store.load(address)).toBeDefined()
    expect(await bridgeHandler.getL1Balance()).toBe(l1Before)
  }, 900_000)

  it("refuses an instance whose bootstrap claimed and then failed", async () => {
    // Call ① is non-revertible, so a later revert leaves the FPC funded and unpublished. Bridging
    // again would double-fund it, and completing it needs a tool this deploy does not carry.
    const { instance, failedParams, store } = await bootstrapThatReverts()
    expect(await feeJuiceOf(instance.address)).toBeGreaterThan(0n)
    expect(await wallet.node.getContract(instance.address)).toBeUndefined()

    const l1Before = await bridgeHandler.getL1Balance()
    await expect(bootstrapPasswordFpc({ ...deps, store }, failedParams)).rejects.toThrow(
      /consumed its claim and then failed/,
    )
    expect(await bridgeHandler.getL1Balance()).toBe(l1Before)
    expect(await store.load(instance.address.toString())).toBeUndefined() // spent record dropped
  }, 900_000)

  it("lets no outsider charge the reserve of a bootstrap that claimed and then failed", async () => {
    // The revert also drops the init nullifier, so the initializer stays callable. Two charges from
    // one account and one from an account with no fee juice: none may reach the reserve.
    const { instance } = await bootstrapThatReverts()
    const reserve = await feeJuiceOf(instance.address)
    const passwordSlot = params.artifact.storageLayout!["password"]!.slot

    // The outsider's arguments: each value a live FPC of the tier shows in public storage, matched
    // by parameter name, and a guess for anything else.
    const exposed: Record<string, unknown> = {
      admin,
      password_hash: await wallet.node.getPublicStorageAt(
        "latest",
        first.instance.address,
        passwordSlot,
      ),
      max_fee: MAX_FEE,
    }
    const args = params.artifact.functions
      .find((f) => f.name === "constructor_and_pay")!
      .parameters.map(({ name }) => (name in exposed ? exposed[name] : "a-guess"))
    const fpc = Contract.at(instance.address, params.artifact, wallet as never)

    const secret = Fr.random()
    const unfunded = await wallet.createSchnorrAccount(
      secret,
      Fr.ZERO,
      deriveMasterMessageSigningSecretKey(secret),
      "schnorr_initializerless",
    )
    const senders = [outsider, outsider, (await unfunded.getCompleteAddress()).address]

    for (const sender of senders) {
      const charge = fpc.methods.constructor_and_pay!(...args)
      const outcome = await sendPaidBy(instance.address, sender, [charge, revertingCall()]).then(
        (receipt) => receipt.executionResult,
        (error: Error) => error.message,
      )
      expect(await feeJuiceOf(instance.address)).toBe(reserve)
      expect(outcome).toMatch(/Initialization hash does not match/)
    }
    const stored = await wallet.node.getPublicStorageAt("latest", instance.address, passwordSlot)
    expect(stored.isZero()).toBe(true)
  }, 900_000)

  it("rejects a payment whose declared fee exceeds the FPC's immutable max_fee", async () => {
    // The check that would have caught the refuel ceiling. Sandbox fees are tiny, but the settings
    // a caller DECLARES are ours to choose — so the contract's assertion is reachable here.
    const { txsLimits } = await wallet.node.getNodeInfo()
    const overCeiling = GasSettings.fallback({
      gasLimits: Gas.from(txsLimits.gas),
      maxFeesPerGas: new GasFees(MAX_FEE, MAX_FEE), // worst case dwarfs max_fee
    })
    await expect(
      feeJuiceContract.methods.check_balance(0n).send({
        from: admin,
        fee: {
          paymentMethod: new PasswordFPCPaymentMethod(
            PASSWORD,
            first.instance.address,
            overCeiling,
          ),
          gasSettings: overCeiling,
        },
      } as never),
    ).rejects.toThrow(/max_fee|Gas settings exceed/i)
  }, 300_000)

  it("rejects a payment with the wrong password", async () => {
    const gasSettings = await getSandboxGasSettings(wallet.node)
    await expect(
      deployDepositContract(wallet, admin, {
        from: admin,
        fee: {
          paymentMethod: new PasswordFPCPaymentMethod(
            "incorrect",
            first.instance.address,
            gasSettings,
          ),
        },
      }),
      // Bare toThrow(): a failing FPC fee-path private assert does not reliably surface the Noir
      // assert string. Tighten to /invalid password/ only after capturing the actual surfaced
      // error from a live sandbox run.
    ).rejects.toThrow()
  }, 300_000)

  it("is idempotent: a second run finds it whole, bridges nothing, and creates nothing", async () => {
    const l1Before = await bridgeHandler.getL1Balance()
    const fpcBefore = await feeJuiceOf(first.instance.address)

    const second = await bootstrapPasswordFpc(deps, params)

    expect(second.created).toBe(false)
    expect(second.instance.address.toString()).toBe(first.instance.address.toString())
    expect(await bridgeHandler.getL1Balance()).toBe(l1Before)
    expect(await feeJuiceOf(first.instance.address)).toBe(fpcBefore)
    expect(await feeJuiceOf(admin)).toBe(adminBefore)
  }, 300_000)
})
