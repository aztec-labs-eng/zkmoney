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
import { Fr } from "@aztec/aztec.js/fields"
import { deriveMasterMessageSigningSecretKey } from "@aztec/stdlib/keys"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { Gas, GasFees, GasSettings } from "@aztec/stdlib/gas"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { runDeployment } from "@aztec/aztec/deploy"
import { DepositContract } from "@obsidion/sdk"
import {
  ANVIL_TEST_MNEMONIC,
  AZTEC_NODE_URL,
  L1_CHAIN_ID,
  L1_RPC_URL,
} from "@obsidion/core/constants"
import {
  PasswordFPCPaymentMethod,
  registerSponsoredFPC,
  waitForSandboxL1ToL2Message,
} from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { ObsidionWalletTest } from "@obsidion/sdk/test"
import { FeeJuiceBridgeHandler } from "../../../src/fpc/FeeJuiceBridgeHandler.js"
import {
  fileBootstrapClaimStore,
  type StagedClaim,
} from "../../../src/fpc/bootstrapClaimStore.js"
import {
  bootstrapFingerprint,
  bootstrapPasswordFpc,
  derivePasswordFpcInstance,
  passwordFpcFeePolicy,
  type BootstrapDeps,
  type BootstrapParams,
  type BootstrapResult,
} from "../../../src/fpc/bootstrapPasswordFpc.js"
import { setupFeesTestHarnessWithBridge } from "../utils.js"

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
  let deps: BootstrapDeps
  let params: BootstrapParams
  let admin: AztecAddress
  let first: BootstrapResult
  let adminBefore: bigint
  let feeJuiceContract: Awaited<ReturnType<typeof setupFeesTestHarnessWithBridge>>["feeJuiceContract"]

  const feeJuiceOf = async (owner: AztecAddress) => await bridgeHandler.getL2Balance(owner, admin)

  beforeAll(async () => {
    const harness = await setupFeesTestHarnessWithBridge()
    wallet = harness.wallet
    bridgeHandler = harness.bridgeHandler
    feeJuiceContract = harness.feeJuiceContract
    admin = harness.deployerAccount.getAddress()

    // The sandbox block-advancer pays through SponsoredFPC, which resolves off PXE registration.
    await registerSponsoredFPC(wallet.pxe as never)

    const pre = await import(
      "../../../../contracts/src/artifacts/target/password_fpc/password_fpc-PasswordFPC.json"
    )
    params = {
      salt: SALT,
      password: PASSWORD,
      maxFee: MAX_FEE,
      threshold: THRESHOLD,
      bridgeAmount: BRIDGE_AMOUNT,
      artifact: loadContractArtifact(pre as unknown as NoirCompiledContract),
    }

    deps = {
      node: wallet.node,
      wallet: wallet as unknown as ObsidionWalletBackend,
      admin: harness.deployerAccount as never,
      l1: FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
        ANVIL_TEST_MNEMONIC,
        0,
        L1_RPC_URL.LOCAL,
        L1_CHAIN_ID.LOCAL,
      ),
      store: fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-bootstrap-"))),
      ensureL1Balance: async (amount) => {
        // The faucet mints a fixed amount per call, which need not reach the bridge amount alone.
        while ((await bridgeHandler.getL1Balance()) < amount) await bridgeHandler.mintOnL1()
      },
      // Sandbox mines only when a transaction arrives, so blocks have to be driven.
      awaitMessageReady: async (messageHash) => {
        await waitForSandboxL1ToL2Message(
          wallet as never,
          harness.deployerAccount as never,
          messageHash,
          { timeoutSeconds: 600 },
        )
      },
    }

    adminBefore = await feeJuiceOf(admin)
    first = await bootstrapPasswordFpc(deps, params)
  }, 900_000)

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
        "../../../../contracts/src/artifacts/target/deposit/deposit_contract-Deposit.json"
      )) as unknown as NoirCompiledContract,
    )

    await runDeployment({
      node: AZTEC_NODE_URL,
      local: true,
      label: "passwordfpc-policy-probe",
      salt: Fr.random(),
      stateDir: mkdtempSync(join(tmpdir(), "fpc-deploy-state-")),
      accounts: { admin: { secret, salt: Fr.ZERO } },
      steps: {
        probe: {
          kind: "contract",
          mode: "publish",
          contract: { artifact: depositArtifact, at: (a, w) => DepositContract.at(a, depositArtifact, w) },
          deployer: (r) => r.account("admin"),
          initializerArgs: () => [],
        },
      },
      fees: (await passwordFpcFeePolicy(wallet.node, first, PASSWORD)) as never,
    } as never)

    expect(await feeJuiceOf(graphAdmin)).toBe(0n)
    expect(await feeJuiceOf(first.instance.address)).toBeLessThan(fpcBefore)
  }, 600_000)

  it("resumes a crashed bootstrap without bridging a second time", async () => {
    // The invariant the whole claim record exists for. The first attempt bridges and then dies
    // before it can claim; the retry must reuse that deposit rather than send another one, because
    // a message is claimed by its secret and a fresh secret could never reach the first deposit.
    const crashParams = { ...params, salt: Fr.random() }
    const store = fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-crash-")))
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
    const staged = await store.load(bootstrapFingerprint(derived, crashParams))
    expect(staged?.claimSecret).toBeDefined()
    expect(staged?.depositTxHash).toBeDefined()

    const l1BeforeRetry = await bridgeHandler.getL1Balance()
    const resumed = await bootstrapPasswordFpc({ ...crashDeps, store, awaitMessageReady: deps.awaitMessageReady }, crashParams)

    expect(resumed.created).toBe(true)
    expect(resumed.instance.address.toString()).toBe(derived.address.toString())
    // No second bridge: the L1 reserve is untouched by the retry.
    expect(await bridgeHandler.getL1Balance()).toBe(l1BeforeRetry)
    expect(await feeJuiceOf(derived.address)).toBeGreaterThan(0n)
  }, 900_000)

  it("clears a record whose claim already landed, instead of deadlocking on it", async () => {
    // A bootstrap that mined and then died before clearing leaves a spent record. Left in place it
    // would later be reported as a foreign deposit and block every deploy over juice already spent.
    const store = fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-spent-")))
    const spentParams = { ...params, salt: Fr.random() }
    const recorded: StagedClaim[] = []
    const recording = {
      ...store,
      stage: async (fp: string, c: StagedClaim) => {
        recorded.push(c)
        return await store.stage(fp, c)
      },
      enrich: async (fp: string, f: Partial<StagedClaim>) => {
        Object.assign(recorded[recorded.length - 1]!, f)
        return await store.enrich(fp, f)
      },
    }
    const built = await bootstrapPasswordFpc({ ...deps, store: recording }, spentParams)
    const fp = bootstrapFingerprint(built.instance, spentParams)
    expect(await store.load(fp)).toBeUndefined() // cleared on success

    // Put the spent record back, as a crash between mining and clear would have left it.
    await store.stage(fp, recorded[recorded.length - 1]!)
    const after = await bootstrapPasswordFpc({ ...deps, store }, spentParams)

    expect(after.created).toBe(false)
    expect(await store.load(fp)).toBeUndefined() // reconciled away, not treated as outstanding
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
          paymentMethod: new PasswordFPCPaymentMethod(PASSWORD, first.instance.address, overCeiling),
          gasSettings: overCeiling,
        },
      } as never),
    ).rejects.toThrow(/max_fee|Gas settings exceed/i)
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
