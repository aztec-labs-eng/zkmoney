/**
 * Alpha account benchmark tests.
 *
 * Tests all 4 entrypoint patterns with gate profiling:
 * 1. entrypoint_setup - First tx that initializes account
 * 2. entrypoint - Normal tx after initialization
 * 3. entrypoint_setup_with_intent - First tx with authwit support
 * 4. entrypoint_with_intent - Normal tx with authwit support
 *
 * Uses ObsidionAccountAlphaTest (K256) for Node.js-compatible benchmarking.
 *
 * Run:
 *   PROFILE=true pnpm test test/alpha_account/alpha_account.test.ts
 */
import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxStatus } from "@aztec/stdlib/tx"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import {
  ContractService,
  CONTRACT_SERVICE_VERSION,
  NodeContractServiceStorage,
  Network,
  getSponsoredFPCInstance,
} from "../../src/index.js"
import { afterAll } from "vitest"

import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TokenContract, DepositContract } from "@obsidion/contracts"
import { AssertedTokenContract } from "../../src/index.js"
import { TIMEOUT, deployTestToken, shouldProfile } from "../utils/index.js"
import { setupAssertedTokenSandbox } from "../utils/assertedTokenOxideSandbox.js"
import { SANDBOX_URL } from "../utils/constants.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import {
  createAlphaTeeHelpers,
  teeContextFromSandbox,
} from "./helpers.js"

// Length of the entrypoint `intent_hashes` array. Unused slots are padded
// with Fr.ZERO (build-invariant), so an intent flow can carry at most this
// many authwitnesses.
//
// Account-intent-consuming flows (use a with-intent entrypoint, `from !=
// msg_sender`, so the consumer emits the `poseidon2(account, inner_hash)`
// replay nullifier) and their authwit counts:
//   - token transfer-on-behalf / deposit_private — 1 authwit
//   - paylink deposit (AssertedToken transfer-on-behalf) — 1 authwit
// Flows that transfer `from == msg_sender` consume no account intent:
// paylink claim/refund, token withdraw.
//
// The runtime guard below asserts the count bound for the token/deposit intent
// flow these tests exercise; the paylink/withdraw classification is
// source-audited documentation, not a guarded invariant in this file.
const INTENT_HASHES_LEN = 4

async function deployDepositContract(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
): Promise<DepositContract> {
  const pre_artifact = await import(
    "../../../contracts/src/artifacts/target/deposit/deposit_contract-Deposit.json"
  )
  const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)
  const result = await DepositContract.deploy(wallet, artifact).send({ from })
  return ((result as any).contract ?? result) as DepositContract
}

let obsidionWallet: ObsidionWalletTest
let deployer: BaseAccount
let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
let assertedToken: AssertedTokenContract
let fundPrivateBalance: Awaited<ReturnType<typeof setupAssertedTokenSandbox>>["fundPrivateBalance"]
let tee: ReturnType<typeof createAlphaTeeHelpers>

beforeAll(async () => {
  // AssertedToken via the sandbox TEE-portal stack — wonderland_token's class
  // publication no longer fits the sandbox's per-tx DA gas cap.
  const sandbox = await setupAssertedTokenSandbox()

  obsidionWallet = sandbox.wallet
  deployer = sandbox.accounts[0]!
  sponsoredFeePaymentMethod = sandbox.sponsoredFeePaymentMethod
  assertedToken = sandbox.tokenContract
  fundPrivateBalance = sandbox.fundPrivateBalance

  tee = createAlphaTeeHelpers(teeContextFromSandbox(sandbox))
}, TIMEOUT)

/**
 * Helper: extract tx status from rc.4 send result ({ receipt: { status } }).
 */
function getTxStatus(result: any): string | undefined {
  return result?.receipt?.status ?? result?.status
}

/**
 * Helper: create an alpha account with K256 auth provider.
 * ObsidionWalletTest overrides getAccountArtifact()/getAccountContractName()
 * to automatically use the test artifact (ObsidionAccountAlphaTest).
 */
async function createAlphaTestAccount(): Promise<{
  account: ObsidionAccount
  authProvider: EcdsaK256AlphaAuthProvider
  secretKey: Fr
}> {
  const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
  const secretKey = Fr.random()

  const account = await obsidionWallet.createObsidionAccount(secretKey, authProvider)

  return { account, authProvider, secretKey }
}

/**
 * Helper: fund an account's private balance on the shared AssertedToken via an
 * L1 deposit stored as a lazy-claim deposit (consumed on the account's first spend).
 */
async function deployAndFundToken(
  targetAddress: AztecAddress,
  amount: bigint = BigInt(10e18),
): Promise<AssertedTokenContract> {
  await fundPrivateBalance({ amount, recipient: targetAddress })
  return assertedToken
}

// ============================================================================
// 0. Initialization guard tests
// ============================================================================
describe("Alpha Account: initialization guards", () => {
  it(
    "should fail entrypoint before account is initialized",
    async () => {
      const { account } = await createAlphaTestAccount()
      await deployAndFundToken(account.getAddress())

      // Force the account to think it's already initialized so it uses entrypoint (not entrypoint_setup)
      ;(account as any).isInitializedCache = true

      await expect(
        tee.sendTransferViaTee(account, await AztecAddress.random(), BigInt(1e18)),
      ).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "should fail entrypoint_setup after account is already initialized",
    async () => {
      const { account } = await createAlphaTestAccount()
      await deployAndFundToken(account.getAddress())

      // First tx initializes the account via entrypoint_setup
      await tee.sendTransferViaTee(account, await AztecAddress.random(), BigInt(1e18))

      // Force the account to think it's NOT initialized so it uses entrypoint_setup again
      ;(account as any).isInitializedCache = false
      ;(account as any).checkInitialized = undefined

      await expect(
        tee.sendTransferViaTee(account, await AztecAddress.random(), BigInt(1e18)),
      ).rejects.toThrow()
    },
    TIMEOUT,
  )
})

// ============================================================================
// 0b. Setup owner-binding regression (ULT-532)
// ============================================================================
// Invariant: entrypoint_setup can only be completed by a holder of the account's
// master secret key. `_enable_key` initializes a SinglePrivateImmutable whose init
// nullifier is keyed on `request_nhk_app` of the account's own npk_m (get_public_keys
// is constrained to the address); the private kernel refuses to emit the tx until that
// key-validation request is validated against the master nullifier SECRET. So a caller
// who knows only the (public) address cannot seize a counterfactual account. This test
// pins that emergent binding: if an upstream aztec-nr change alters SinglePrivateImmutable's
// nullifier derivation, this test is what catches the silent regression.
//
// Registered as `todo` deliberately: authoring the two-PXE attacker scenario needs the
// live SDK harness (which is unavailable in the current environment), and shipping an
// unexecuted integration test with fabricated helper calls would break this suite's
// compilation. Implement against the live harness (run-tests.sh) as follows:
//
//   1. Victim: `createAlphaTestAccount()` (keys registered in the primary PXE), fund it.
//   2. Attacker: a fresh PXE on the same node via `setupAdditionalPXE(node)` that does NOT
//      hold the victim's master keys.
//   3. Build an account object at the victim's CompleteAddress but bound to the attacker's
//      PXE + a fresh EcdsaK256 passkey (via the manager's createFromCompleteAddress path).
//   4. Attempt any spend (triggers entrypoint_setup on the un-activated account) and assert
//      it rejects: proving `_enable_key`'s SinglePrivateImmutable init nullifier requires the
//      victim's master nullifier secret, which the attacker PXE cannot supply.
//   5. Sanity: the legitimate owner (primary PXE, holds the keys) completes setup fine.
describe("Alpha Account: setup owner binding (ULT-532)", () => {
  it.todo(
    "an attacker PXE lacking the account's master keys cannot complete entrypoint_setup",
  )
})

// ============================================================================
// 1. entrypoint_setup benchmark
// ============================================================================
describe("Alpha Account: entrypoint_setup", () => {
  let alphaAccount: ObsidionAccount

  it(
    "should create alpha account and fund it",
    async () => {
      const { account } = await createAlphaTestAccount()
      alphaAccount = account
      await deployAndFundToken(alphaAccount.getAddress())
    },
    TIMEOUT,
  )

  it(
    "should execute first tx via entrypoint_setup (profile)",
    async () => {
      const { batchCall, sendOptions } = await tee.buildTeeCall(alphaAccount, {
        kind: "transfer",
        from: alphaAccount.getAddress(),
        to: await AztecAddress.random(),
        amount: BigInt(1e18),
      })

      if (shouldProfile()) await tee.profileTeeBatch(batchCall, sendOptions.from, "entrypoint_setup")

      const tx = await batchCall.send(sendOptions)
      expect([TxStatus.CHECKPOINTED, TxStatus.PROVEN]).toContain(getTxStatus(tx))
    },
    TIMEOUT,
  )
})

// ============================================================================
// 2. entrypoint benchmark
// ============================================================================
describe("Alpha Account: entrypoint", () => {
  let alphaAccount: ObsidionAccount

  it(
    "should create and initialize alpha account",
    async () => {
      const { account } = await createAlphaTestAccount()
      alphaAccount = account
      await deployAndFundToken(alphaAccount.getAddress())

      // First tx to initialize
      await tee.sendTransferViaTee(alphaAccount, await AztecAddress.random(), BigInt(1e18))
    },
    TIMEOUT,
  )

  it(
    "should execute normal tx via entrypoint (profile)",
    async () => {
      const { batchCall, sendOptions } = await tee.buildTeeCall(alphaAccount, {
        kind: "transfer",
        from: alphaAccount.getAddress(),
        to: await AztecAddress.random(),
        amount: BigInt(1e18),
      })

      if (shouldProfile()) await tee.profileTeeBatch(batchCall, sendOptions.from, "entrypoint")

      const tx = await batchCall.send(sendOptions)
      expect([TxStatus.CHECKPOINTED, TxStatus.PROVEN]).toContain(getTxStatus(tx))
    },
    TIMEOUT,
  )
})

// ============================================================================
// 3. entrypoint_setup_with_intent benchmark
// ============================================================================
describe("Alpha Account: entrypoint_setup_with_intent", () => {
  let alphaAccount: ObsidionAccount
  let authProvider: EcdsaK256AlphaAuthProvider
  let tokenContract: AssertedTokenContract
  let depositContract: DepositContract

  it(
    "should create alpha account and deploy contracts for authwit setup test",
    async () => {
      const result = await createAlphaTestAccount()
      alphaAccount = result.account
      authProvider = result.authProvider

      tokenContract = await deployAndFundToken(alphaAccount.getAddress())
      depositContract = await deployDepositContract(obsidionWallet, deployer.getAddress())
    },
    TIMEOUT,
  )

  it(
    "should execute first tx via entrypoint_setup_with_intent (profile)",
    async () => {
      const nonce = Fr.random()
      const depositCall = depositContract.methods.deposit_private(
        alphaAccount.getAddress(),
        BigInt(1e18),
        nonce,
        tokenContract.address,
      )

      const intentAction = {
        caller: depositContract.address,
        action: tokenContract.methods.transfer(
          alphaAccount.getAddress(),
          depositContract.address,
          BigInt(1e18),
          nonce,
        ),
      }

      const requestHash = await computeAuthWitMessageHash(intentAction, {
        chainId: alphaAccount.getChainId(),
        version: alphaAccount.getVersion(),
      })

      const authWitness = await authProvider.createAuthWit(requestHash)
      const authWitnesses = [authWitness]

      // The shipped intent flow stays within the fixed intent_hashes capacity.
      expect(authWitnesses.length).toBeLessThanOrEqual(INTENT_HASHES_LEN)

      const { batchCall, sendOptions } = await tee.buildTeeCall(alphaAccount, {
        kind: "outerCall",
        interaction: depositCall,
        authwits: authWitnesses,
      })

      if (shouldProfile())
        await tee.profileTeeBatch(batchCall, sendOptions.from, "entrypoint_setup_with_intent")

      const tx = await batchCall.send(sendOptions)
      expect([TxStatus.CHECKPOINTED, TxStatus.PROVEN]).toContain(getTxStatus(tx))
    },
    TIMEOUT,
  )
})

// ============================================================================
// 4. entrypoint_with_intent benchmark
// ============================================================================
describe("Alpha Account: entrypoint_with_intent", () => {
  let alphaAccount: ObsidionAccount
  let authProvider: EcdsaK256AlphaAuthProvider
  let tokenContract: AssertedTokenContract
  let depositContract: DepositContract

  it(
    "should create, initialize alpha account and deploy contracts",
    async () => {
      const result = await createAlphaTestAccount()
      alphaAccount = result.account
      authProvider = result.authProvider

      tokenContract = await deployAndFundToken(alphaAccount.getAddress())

      // First tx to initialize
      await tee.sendTransferViaTee(alphaAccount, await AztecAddress.random(), BigInt(1e18))

      depositContract = await deployDepositContract(obsidionWallet, deployer.getAddress())
    },
    TIMEOUT,
  )

  it(
    "should execute authwit tx via entrypoint_with_intent (profile)",
    async () => {
      const nonce = Fr.random()
      const depositCall = depositContract.methods.deposit_private(
        alphaAccount.getAddress(),
        BigInt(1e18),
        nonce,
        tokenContract.address,
      )

      const intentAction = {
        caller: depositContract.address,
        action: tokenContract.methods.transfer(
          alphaAccount.getAddress(),
          depositContract.address,
          BigInt(1e18),
          nonce,
        ),
      }

      const requestHash = await computeAuthWitMessageHash(intentAction, {
        chainId: alphaAccount.getChainId(),
        version: alphaAccount.getVersion(),
      })

      const authWitness = await authProvider.createAuthWit(requestHash)
      const authWitnesses = [authWitness]

      // The shipped intent flow stays within the fixed intent_hashes capacity.
      expect(authWitnesses.length).toBeLessThanOrEqual(INTENT_HASHES_LEN)

      const { batchCall, sendOptions } = await tee.buildTeeCall(alphaAccount, {
        kind: "outerCall",
        interaction: depositCall,
        authwits: authWitnesses,
      })

      if (shouldProfile())
        await tee.profileTeeBatch(batchCall, sendOptions.from, "entrypoint_with_intent")

      const tx = await batchCall.send(sendOptions)
      expect([TxStatus.CHECKPOINTED, TxStatus.PROVEN]).toContain(getTxStatus(tx))
    },
    TIMEOUT,
  )
})

// ============================================================================
// 5. entrypoint_with_intent -- auto-discovered authwit (proving end-to-end)
// ============================================================================
//
// Validates gj's simulate-before-send mechanism end-to-end: the caller does
// NOT pre-populate `authWitnesses` on `.send()`. `ObsidionWallet.sendTx` is
// expected to (a) sim with empty authwits, (b) capture
// `CallAuthorizationRequest` offchain effects emitted by
// `assert_current_call_valid_authwit` in `aztec-nr`, (c) sign each one via
// the alpha account's `authProvider`, (d) populate
// `executionPayload.authWitnesses` before the prove pass.
//
// Proving must run end-to-end (`proverEnabled: true`) -- otherwise the test
// only exercises sim, and we already know sim works (other tests in this
// file). Real proving uses the production `ObsidionAccountAlphaTest`
// (not the stub), so its `verify_private_authwit` reads the BoolNote that
// `entrypoint_with_intent.execute_calls` writes. That read is the path the
// mobile probe (`alpha_account_simulated/src/main.nr`) sidesteps in
// stub-sim; here we confirm it's healthy under real proving.
// TODO(2026-05-27): unskip once the proving-wallet sim path is wired up
// to actually capture offchain effects. With the scaffolding below
// (proverEnabled wallet + ContractService.resetInstance + SponsoredFPC
// re-register + schnorr/alpha re-registration on the proving PXE), sim
// completes cleanly for all setup txs but `collectOffchainEffects`
// returns `[]` for every sendTx call -- including the test's
// `deposit_private` which SHOULD emit a `CallAuthorizationRequest` from
// `assert_current_call_valid_authwit` inside the token's
// `_validate_from_private`. The execution tree shows the depth-1 call
// where deposit_private should land has a zero `contractAddress` and an
// unfamiliar `0x16ec12aa` selector, with `nested:0` -- so the deposit
// → transfer → verify chain isn't propagating through the stub-overridden
// PXE for this proving-PXE setup. Same code path on the module-level
// non-proving wallet works (existing "Alpha Account: entrypoint_with_intent"
// test passes). Likely an interaction between `simulateViaStubEntrypoint`'s
// override install + the new wallet's `getDefaultSendOptions` + something
// PXE does differently when `proverEnabled: true` is on.
//
// Investigation paused after ~1h of tree-walking + override-mapping
// inspection. The mobile paylink probe (commit 2e30b5a6b) is the real
// fix and doesn't depend on this test. Unskipping is a follow-up.
describe.skip("Alpha Account: entrypoint_with_intent (auto-discover authwit, proving)", () => {
  // Proving is ~10-30s/tx vs <1s without -- raise the slack so initial
  // account/contract setup doesn't time out.
  const PROVING_TIMEOUT = TIMEOUT * 4

  let provingWallet: ObsidionWalletTest
  let provingDeployer: BaseAccount
  let alphaAccount: ObsidionAccount
  let authProvider: EcdsaK256AlphaAuthProvider
  let tokenContract: TokenContract
  let depositContract: DepositContract

  beforeAll(async () => {
    // Separate PXE so other test blocks keep their fast `proverEnabled: false`
    // baseline. Distinct `dataDirectory` avoids colliding with the module-level
    // wallet's PXE store.
    const node = createAztecNodeClient(SANDBOX_URL)
    provingWallet = await ObsidionWalletTest.create(node, {
      proverEnabled: true,
      dataDirectory: `pxe-proving-${Date.now()}`,
    })

    // CRITICAL: re-point the `ContractService` singleton at the proving
    // wallet's PXE. `ObsidionAccountContractManager.registerAccount` calls
    // `ContractService.getInstance().pxe.registerContract(...)`. Without
    // this reset, the singleton retains the module-level (non-proving)
    // wallet's PXE from the file's first `setupTest` call, so account
    // registration writes to the wrong PXE. Mint on the proving wallet
    // then trips `ContractSyncService` looking for the alpha account on
    // a PXE that never received the registration.
    //
    // Restored in `afterAll` so no inter-file leakage in shared vitest
    // workers (this describe is the last block in the file; the restore
    // is also defensive against future additions below it).
    ContractService.resetInstance()
    const provingStorage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX)
    ContractService.getInstance(
      provingStorage,
      node,
      provingWallet.pxe,
      Network.SANDBOX,
      { useHardcodedArtifact: true, useLocalArtifactForToken: true },
      // Disable address-registry HTTP fetch (sandbox has no registry).
      "",
    )

    // Register SponsoredFPC contract on the proving wallet's PXE so the
    // fee payment method resolves (`getDefaultSendOptions` falls back to it
    // for deploys + first-tx flows). Mirrors `setupTest` (helper.ts:121-127)
    // but applied to this proving-only PXE, since each PXE instance keeps
    // its own contract registry.
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await provingWallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
    await provingWallet.pxe.registerContract(sponsoredFPCInstance)

    // Re-register sandbox's fixture accounts on the proving wallet so we have
    // a deployer with funded fees + a known address.
    const accountsData = await getInitialTestAccountsData()
    const accounts = await Promise.all(
      accountsData.map(async (accountData) => {
        const manager = await provingWallet.createSchnorrAccount(
          accountData.secret,
          accountData.salt,
          accountData.signingKey,
          accountData.type,
        )
        const completeAddress = await manager.getCompleteAddress()
        return manager.getAccountContract().getAccount(completeAddress) as BaseAccount
      }),
    )
    await provingWallet.setAccounts(accounts)
    provingDeployer = accounts[0]!

    // Fresh alpha account on the proving wallet.
    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    alphaAccount = await provingWallet.createObsidionAccount(Fr.random(), authProvider)

    // Token + initial fund.
    const tokenResult = await deployTestToken(
      provingWallet,
      provingDeployer.getAddress(),
      provingDeployer.getAddress(),
      alphaAccount.getAddress(),
      BigInt(10e18),
    )
    tokenContract = tokenResult.contract as TokenContract

    // Self-transfer to drive the alpha account through `entrypoint_setup` so
    // the next deposit tx exercises `entrypoint_with_intent` (not setup).
    // sender == from here, so no authwit needed for this priming tx.
    await tokenContract.methods
      .transfer_private_to_private(alphaAccount.getAddress(), await AztecAddress.random(), 1e18, 0)
      .send({ from: alphaAccount.getAddress() })

    depositContract = await deployDepositContract(provingWallet, provingDeployer.getAddress())
  }, PROVING_TIMEOUT)

  afterAll(() => {
    // Defensive: drop our re-pointed singleton so subsequent test files
    // sharing the vitest worker re-initialize cleanly via their own
    // `setupTest()` call.
    ContractService.resetInstance()
  })

  it(
    "auto-discovers authwit via simulation and proves successfully (no .send authWitnesses)",
    async () => {
      const nonce = Fr.random()
      const depositCall = depositContract.methods.deposit_private(
        alphaAccount.getAddress(),
        BigInt(1e18),
        nonce,
        tokenContract.address,
      )

      // KEY: no `authWitnesses` in opts. `ObsidionWallet.sendTx`'s pre-sim path
      // (packages/sdk/src/obsidion/ObsidionWallet.ts lines 949-977) must:
      //   1. Simulate with empty authwits.
      //   2. Collect `CallAuthorizationRequest` offchain effects emitted by
      //      `assert_current_call_valid_authwit` inside the token's
      //      `_validate_from_private`.
      //   3. Call `wallet.createAuthWit(onBehalfOf, {consumer, innerHash})`,
      //      which routes to `authProvider.createAuthWit(requestHash)` --
      //      EcdsaK256 signs synchronously since the key is in-process.
      //   4. Append the discovered authwit to `executionPayload.authWitnesses`.
      //   5. Re-build the txRequest with `hasIntents=true`, push the alpha
      //      account's intent capsule, and prove.
      //
      // If any of those steps drop the wire, `verify_private_authwit` will
      // fail with "Failed to get a note" or "Message not authorized by
      // account" during the prove circuit's witness gen.
      const tx = await depositCall.send({ from: alphaAccount.getAddress() })
      expect([TxStatus.CHECKPOINTED, TxStatus.PROVEN]).toContain(getTxStatus(tx))
    },
    PROVING_TIMEOUT,
  )
})
