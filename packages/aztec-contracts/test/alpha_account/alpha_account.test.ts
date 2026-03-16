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

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TokenContract, DepositContract } from "../../src/artifacts/index.js"
import { TIMEOUT, deployTestToken, profile, shouldProfile } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { deployDepositContract } from "../account/utils.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"

let obsidionWallet: ObsidionWalletTest
let deployer: BaseAccount
let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod

beforeAll(async () => {
  const {
    wallet,
    accounts: _accounts,
    sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
  } = await setupTest(false)

  obsidionWallet = wallet
  deployer = _accounts[0]
  sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod
}, TIMEOUT)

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

// ============================================================================
// 0. Initialization guard tests
// ============================================================================
describe("Alpha Account: initialization guards", () => {
  it(
    "should fail entrypoint before account is initialized",
    async () => {
      const { account } = await createAlphaTestAccount()

      const tokenResult = await deployTestToken(
        obsidionWallet,
        deployer.getAddress(),
        account.getAddress(),
        BigInt(10e18),
      )
      const tokenContract = tokenResult.contract as TokenContract

      // Force the account to think it's already initialized so it uses entrypoint (not entrypoint_setup)
      ;(account as any).isInitializedCache = true

      const method = tokenContract.methods.transfer_private_to_private(
        account.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

      await expect(method.send({ from: account.getAddress() })).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "should fail entrypoint_setup after account is already initialized",
    async () => {
      const { account } = await createAlphaTestAccount()

      const tokenResult = await deployTestToken(
        obsidionWallet,
        deployer.getAddress(),
        account.getAddress(),
        BigInt(10e18),
      )
      const tokenContract = tokenResult.contract as TokenContract

      // First tx initializes the account via entrypoint_setup
      await tokenContract.methods
        .transfer_private_to_private(account.getAddress(), await AztecAddress.random(), 1e18, 0)
        .send({ from: account.getAddress() })

      // Force the account to think it's NOT initialized so it uses entrypoint_setup again
      ;(account as any).isInitializedCache = false
      ;(account as any).checkInitialized = undefined

      const method = tokenContract.methods.transfer_private_to_private(
        account.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

      await expect(method.send({ from: account.getAddress() })).rejects.toThrow()
    },
    TIMEOUT,
  )
})

// ============================================================================
// 1. entrypoint_setup benchmark
// ============================================================================
describe("Alpha Account: entrypoint_setup", () => {
  let alphaAccount: ObsidionAccount
  let tokenContract: TokenContract

  it(
    "should create alpha account and fund it",
    async () => {
      const { account } = await createAlphaTestAccount()
      alphaAccount = account

      const tokenResult = await deployTestToken(
        obsidionWallet,
        deployer.getAddress(),
        alphaAccount.getAddress(),
        BigInt(10e18),
      )
      tokenContract = tokenResult.contract as TokenContract
    },
    TIMEOUT,
  )

  it(
    "should execute first tx via entrypoint_setup (profile)",
    async () => {
      const method = tokenContract.methods.transfer_private_to_private(
        alphaAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

      if (shouldProfile()) await profile(method, { from: alphaAccount.getAddress() })

      const tx = await method.send({ from: alphaAccount.getAddress() })
      expect(tx.status).toBe(TxStatus.CHECKPOINTED)

      // Mark as initialized for subsequent tests

    },
    TIMEOUT,
  )
})

// ============================================================================
// 2. entrypoint benchmark
// ============================================================================
describe("Alpha Account: entrypoint", () => {
  let alphaAccount: ObsidionAccount
  let tokenContract: TokenContract

  it(
    "should create and initialize alpha account",
    async () => {
      const { account } = await createAlphaTestAccount()
      alphaAccount = account

      const tokenResult = await deployTestToken(
        obsidionWallet,
        deployer.getAddress(),
        alphaAccount.getAddress(),
        BigInt(10e18),
      )
      tokenContract = tokenResult.contract as TokenContract

      // First tx to initialize
      await tokenContract.methods
        .transfer_private_to_private(alphaAccount.getAddress(), await AztecAddress.random(), 1e18, 0)
        .send({ from: alphaAccount.getAddress() })


    },
    TIMEOUT,
  )

  it(
    "should execute normal tx via entrypoint (profile)",
    async () => {
      const method = tokenContract.methods.transfer_private_to_private(
        alphaAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

      if (shouldProfile()) await profile(method, { from: alphaAccount.getAddress() })

      const tx = await method.send({ from: alphaAccount.getAddress() })
      expect(tx.status).toBe(TxStatus.CHECKPOINTED)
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
  let tokenContract: TokenContract
  let depositContract: DepositContract

  it(
    "should create alpha account and deploy contracts for authwit setup test",
    async () => {
      const result = await createAlphaTestAccount()
      alphaAccount = result.account
      authProvider = result.authProvider

      const tokenResult = await deployTestToken(
        obsidionWallet,
        deployer.getAddress(),
        alphaAccount.getAddress(),
        BigInt(10e18),
      )
      tokenContract = tokenResult.contract as TokenContract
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
        action: tokenContract.methods.transfer_private_to_private(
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

      const options = {
        from: alphaAccount.getAddress(),
        authWitnesses: [authWitness],
      }

      if (shouldProfile()) await profile(depositCall, options)

      const tx = await depositCall.send(options)
      expect(tx.status).toBe(TxStatus.CHECKPOINTED)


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
  let tokenContract: TokenContract
  let depositContract: DepositContract

  it(
    "should create, initialize alpha account and deploy contracts",
    async () => {
      const result = await createAlphaTestAccount()
      alphaAccount = result.account
      authProvider = result.authProvider

      const tokenResult = await deployTestToken(
        obsidionWallet,
        deployer.getAddress(),
        alphaAccount.getAddress(),
        BigInt(10e18),
      )
      tokenContract = tokenResult.contract as TokenContract

      // First tx to initialize
      await tokenContract.methods
        .transfer_private_to_private(alphaAccount.getAddress(), await AztecAddress.random(), 1e18, 0)
        .send({ from: alphaAccount.getAddress() })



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
        action: tokenContract.methods.transfer_private_to_private(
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

      const options = {
        from: alphaAccount.getAddress(),
        authWitnesses: [authWitness],
      }

      if (shouldProfile()) await profile(depositCall, options)

      const tx = await depositCall.send(options)
      expect(tx.status).toBe(TxStatus.CHECKPOINTED)
    },
    TIMEOUT,
  )
})
