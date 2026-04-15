/**
 * Account tests after nuke-lazy refactor.
 *
 * Tests the simplified flow:
 * 1. Account creation with setup entrypoint
 * 2. Normal transactions after setup
 * 3. Authenticator switching after setup
 * 4. Authwit flows for setup and normal entrypoints
 */
import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ObsidionWallet } from "../../src/obsidion/_ObsidionWallet.js"
import { ObsidionAccount } from "../../src/obsidion/account/ObsidionAccount.js"
import { ObsidionWalletTest } from "@obsidion/sdk/test"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../../src/services/modules/auth/EcdsaK256AuthenticatorService.js"
import { DepositContract, EcdsaK256ModuleContract, TokenContract } from "@obsidion/contracts"
import { TIMEOUT, deployTestToken, profile, shouldProfile } from "../../test/utils/index.js"
import { AUTH_TYPE } from "../../src/utils/types.js"
import { Fr } from "@aztec/aztec.js/fields"
import {
  createAuthenticator,
  createAuthenticatorWithAddress,
  deployDepositContract,
  deployEcdsaAuthenticatorContract,
} from "./utils"
import { setupTest } from "../utils/helper.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxStatus } from "@aztec/stdlib/tx"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { ObsidionAuthenticatorInterface } from "../../src/obsidion/authenticators/index.js"

// pnpm test test/account/account.test.ts

let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
let deployer: BaseAccount
let tokenContract: TokenContract

// Single ECDSA K256 Service
let ecdsaK256Service: EcdsaK256AuthenticatorService
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface

let obsidionWallet: ObsidionWallet
let obsidionAccount: ObsidionAccount

let secretKey: Fr

beforeAll(async () => {
  const {
    wallet,
    accounts: _accounts,
    sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
  } = await setupTest(false)

  // @ts-ignore
  obsidionWallet = wallet
  deployer = _accounts[0]
  sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod

  ecdsaK256Service = createEcdsaK256AuthenticatorService(
    // @ts-ignore
    obsidionWallet,
    deployer,
  )
  obsidionWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

  console.log("deploying ecdsa authenticator contract via service...")
  ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(ecdsaK256Service)

  console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())
}, TIMEOUT)

describe("Account setup flow (nuke-lazy)", () => {
  it(
    "should create account (not yet initialized) and fund account",
    async () => {
      // Create authenticator via service
      ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      // Create a new secret key
      secretKey = Fr.random()

      // Create obsidion account - should have pubkey index 0 (setup mode)
      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
      )

      // Verify account is not yet initialized (no tx sent yet)
      const isInitialized = await obsidionAccount.getIsInitialized()
      expect(isInitialized).toBe(false)

      // Verify pubkey index is 0 (setup mode installs at index 0)
      expect(ecdsaAuthWitnessProvider.getPubkeyIndex()).toBe(0n)

      const tokenResult = await deployTestToken(
        // @ts-ignore
        obsidionWallet,
        deployer.getAddress(),
        obsidionAccount.getAddress(),
        obsidionAccount.getAddress(),
        BigInt(10e18),
        undefined,
        "USDC",
        "USDC",
        18n,
        {
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        },
      )

      expect(tokenResult.contract).toBeDefined()

      tokenContract = tokenResult.contract as TokenContract
    },
    TIMEOUT,
  )

  // todo: implement test for calling normal entrypoint and enable_authenticator before setup

  it(
    "should initialize account on first tx (setup entrypoint)",
    async () => {
      // Deploy token as first tx - this should use entrypoint_setup

      const balanceBefore = await tokenContract.methods
        .balance_of_private(obsidionAccount.getAddress())
        .simulate({ from: obsidionAccount.getAddress() })
      console.log("balanceBefore: ", balanceBefore)

      const method = tokenContract.methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

      if (shouldProfile()) await profile(method, { from: obsidionAccount.getAddress() })

      const tx = await method.send({ from: obsidionAccount.getAddress() })

      expect([TxStatus.PROVEN, TxStatus.CHECKPOINTED]).toContain(tx.receipt.status)

      const balanceAfter = await tokenContract.methods
        .balance_of_private(obsidionAccount.getAddress())
        .simulate({ from: obsidionAccount.getAddress() })
      console.log("balanceAfter: ", balanceAfter)

      expect(balanceAfter).toBe(BigInt(10e18) - BigInt(1e18))

      // Verify account is now initialized
      const isInitialized = await obsidionAccount.getIsInitialized()
      expect(isInitialized).toBe(true)

      // Verify authenticator is enabled
      const authStatus = await obsidionAccount.getModuleStatus(
        ecdsaAuthWitnessProvider.getAddress(),
      )
      expect(authStatus).toBe(true)

      // Verify pubkey is installed at index 0
      const [pubkeyX, pubkeyY] = await ecdsaAuthWitnessProvider.getPubkeys()

      const installedIndex = await ecdsaK256Service.getPubkeyIndex(
        obsidionAccount.getAddress(),
        pubkeyX,
        pubkeyY,
        ecdsaAuthenticatorContract.address,
      )
      expect(installedIndex).toBe(0n)
    },
    TIMEOUT,
  )

  // Can't forcibly set isSetup true cuz its handled by getIsInitializedCached() automatically
  it.skip(
    "should fail setup entrypoint on already initialized account",
    async () => {
      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
      )

      const method = tokenContract.methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

      // Try to deploy another token - should fail with "account already initialized"
      await expect(method.send({ from: obsidionAccount.getAddress() })).rejects.toThrow(
        /Existing nullifier/,
      )
    },
    TIMEOUT,
  )

  it(
    "should switch to normal mode after initialization",
    async () => {
      // Switch authenticator - should detect initialized and use normal mode
      await obsidionAccount.switchAuthenticator(ecdsaAuthWitnessProvider)

      // Verify account is now initialized and pubkey index is set
      const isInitialized = await obsidionAccount.getIsInitializedCached()
      expect(isInitialized).toBe(true)
      expect(ecdsaAuthWitnessProvider.getPubkeyIndex()).toBe(0n) // First installed key
    },
    TIMEOUT,
  )

  it(
    "should send normal tx after setup",
    async () => {
      // Deploy a token with the account in normal mode
      const method = tokenContract.methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

      if (shouldProfile()) await profile(method, { from: obsidionAccount.getAddress() })

      const tx = await method.send({ from: obsidionAccount.getAddress() })

      expect([TxStatus.PROVEN, TxStatus.CHECKPOINTED]).toContain(tx.receipt.status)
    },
    TIMEOUT,
  )
})

describe("Authenticator switching after setup", () => {
  let secondAuthenticator: ObsidionAuthenticatorInterface

  it(
    "should create second authenticator",
    async () => {
      secondAuthenticator = await createAuthenticator(ecdsaK256Service)
      expect(secondAuthenticator).toBeDefined()
      expect(secondAuthenticator.getAddress()).toBeDefined()
    },
    TIMEOUT,
  )

  it(
    "should switch to new key on same module (install only)",
    async () => {
      // Switch to second authenticator - same module is already enabled, only installs new pubkey
      const result = await obsidionAccount.switchAuthenticator(secondAuthenticator, {
        profile: true,
      })

      // A tx should have been sent for enable + install
      expect(result).toBeDefined()
      console.log("Switch authenticator tx hash:", (await result!.txHash).toString())

      // Wait for the transaction to complete before checking state
      await result!.txPromise

      // Verify authenticator is now enabled
      const authStatus = await obsidionAccount.getModuleStatus(secondAuthenticator.getAddress())
      expect(authStatus).toBe(true)

      // Verify pubkey is installed
      const [pubkeyX, pubkeyY] = await secondAuthenticator.getPubkeys()

      const installedIndex = await ecdsaK256Service.getPubkeyIndex(
        obsidionAccount.getAddress(),
        pubkeyX,
        pubkeyY,
        ecdsaAuthenticatorContract.address,
      )
      console.log("installedIndex: ", installedIndex)
      expect(installedIndex).toBeDefined()
      expect(installedIndex! >= 0n).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "should send tx with new authenticator",
    async () => {
      const method = tokenContract.methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

      const tx = await method.send({ from: obsidionAccount.getAddress() })
      expect([TxStatus.PROVEN, TxStatus.CHECKPOINTED]).toContain(tx.receipt.status)
    },
    TIMEOUT,
  )

  it(
    "should switch back to original authenticator (no enable/install needed)",
    async () => {
      // Switch back to original authenticator
      const result = await obsidionAccount.switchAuthenticator(ecdsaAuthWitnessProvider)

      expect(result).toBeUndefined()

      // Verify we can still send tx
      const method = tokenContract.methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

      const tx = await method.send({ from: obsidionAccount.getAddress() })
      expect([TxStatus.PROVEN, TxStatus.CHECKPOINTED]).toContain(tx.receipt.status)
    },
    TIMEOUT,
  )
})

// ============================================================================
// Switching to a new authenticator module (enable_module + install)
// ============================================================================
describe("Switching to new authenticator module", () => {
  let secondModuleContract: EcdsaK256ModuleContract
  let authenticatorWithNewModule: ObsidionAuthenticatorInterface

  it(
    "should deploy second authenticator module contract",
    async () => {
      // Deploy a completely new module contract (different address)
      secondModuleContract = await deployEcdsaAuthenticatorContract(ecdsaK256Service)

      console.log("Second module contract:", secondModuleContract.address.toString())
      console.log("First module contract:", ecdsaAuthenticatorContract.address.toString())

      // Verify it's a different address
      expect(secondModuleContract.address.toString()).not.toEqual(
        ecdsaAuthenticatorContract.address.toString(),
      )
    },
    TIMEOUT,
  )

  it(
    "should switch to new module (enable_module + install)",
    async () => {
      // Create authenticator with the NEW module contract address
      authenticatorWithNewModule = createAuthenticatorWithAddress(secondModuleContract.address)

      // Verify the new module is NOT yet enabled
      const moduleStatusBefore = await obsidionAccount.getModuleStatus(secondModuleContract.address)
      expect(moduleStatusBefore).toBe(false)

      // Switch to new module - should trigger both enable_module AND install
      const result = await obsidionAccount.switchAuthenticator(authenticatorWithNewModule, {
        profile: true,
      })

      // A tx should have been sent
      expect(result).toBeDefined()
      console.log("Switch to new module tx hash:", (await result!.txHash).toString())

      // Wait for the transaction to complete
      await result!.txPromise

      // Verify the new module is now enabled
      const moduleStatusAfter = await obsidionAccount.getModuleStatus(secondModuleContract.address)
      expect(moduleStatusAfter).toBe(true)

      // Verify pubkey is installed on the new module
      const [pubkeyX, pubkeyY] = await authenticatorWithNewModule.getPubkeys()
      const installedIndex = await ecdsaK256Service.getPubkeyIndex(
        obsidionAccount.getAddress(),
        pubkeyX,
        pubkeyY,
        secondModuleContract.address,
      )
      console.log("installedIndex on new module:", installedIndex)
      expect(installedIndex).toBeDefined()
      expect(installedIndex! >= 0n).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "should send tx with new module authenticator",
    async () => {
      const method = tokenContract.methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

      const tx = await method.send({ from: obsidionAccount.getAddress() })
      expect([TxStatus.PROVEN, TxStatus.CHECKPOINTED]).toContain(tx.receipt.status)
    },
    TIMEOUT,
  )
})

// ============================================================================
// Authwit flow tests
// ============================================================================
describe("Authwit flow - setup entrypoint", () => {
  let authwitAccount: ObsidionAccount
  let authwitAuthenticator: ObsidionAuthenticatorInterface
  let authwitSecretKey: Fr
  let authwitToken: TokenContract
  let depositContract: DepositContract

  it(
    "should create fresh account for authwit setup test",
    async () => {
      // Create a fresh account for authwit testing
      authwitAuthenticator = await createAuthenticator(ecdsaK256Service)
      authwitSecretKey = Fr.random()

      authwitAccount = await obsidionWallet.createObsidionAccount(
        authwitSecretKey,
        authwitAuthenticator,
      )

      console.log("authwitAccount address:", authwitAccount.getAddress().toString())

      // Verify not initialized
      const isInitialized = await authwitAccount.getIsInitialized()
      expect(isInitialized).toBe(false)

      // Verify pubkey index is 0 (setup mode)
      expect(authwitAuthenticator.getPubkeyIndex()).toBe(0n)
    },
    TIMEOUT,
  )

  it(
    "should deploy token and deposit contract for authwit test",
    async () => {
      // Deploy token with initial balance to authwit account
      const tokenResult = await deployTestToken(
        // @ts-ignore
        obsidionWallet,
        deployer.getAddress(),
        authwitAccount.getAddress(),
        BigInt(10e18),
        undefined,
        "USDC",
        "USDC",
        18n,
        {
          from: authwitAccount.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        },
      )

      authwitToken = tokenResult.contract as TokenContract
      console.log("Authwit token deployed at:", authwitToken.address.toString())

      // Deploy deposit contract
      depositContract = await deployDepositContract(
        // @ts-ignore
        obsidionWallet,
        deployer.getAddress(),
      )
      console.log("Deposit contract deployed at:", depositContract.address.toString())
    },
    TIMEOUT,
  )

  it(
    "should execute authwit tx with setup entrypoint (entrypoint_setup_with_intent)",
    async () => {
      // Get balance before
      const balanceBefore = await authwitToken.methods
        .balance_of_private(authwitAccount.getAddress())
        .simulate({ from: authwitAccount.getAddress() })
      console.log("balanceBefore:", balanceBefore)

      // Create the deposit call
      const nonce = Fr.random()
      const depositCall = depositContract.methods.deposit_private(
        authwitAccount.getAddress(),
        BigInt(1e18),
        nonce,
        authwitToken.address,
      )

      // Create the intent action - what the deposit contract will do on our behalf
      const intentAction = {
        caller: depositContract.address,
        action: authwitToken.methods.transfer_private_to_private(
          authwitAccount.getAddress(),
          depositContract.address,
          BigInt(1e18),
          nonce,
        ),
      }

      // Compute request hash for the authwit
      const requestHash = await computeAuthWitMessageHash(intentAction, {
        chainId: authwitAccount.getChainId(),
        version: authwitAccount.getVersion(),
      })
      console.log("requestHash:", requestHash.toString())

      // Create authwit using the authenticator
      const authWitness = await authwitAuthenticator.createAuthWit(requestHash)

      // Send tx with authwit - this should use entrypoint_setup_with_intent
      const options = {
        from: authwitAccount.getAddress(),
        authWitnesses: [authWitness],
      }

      if (shouldProfile()) await profile(depositCall, options)

      const tx = await depositCall.send(options)
      console.log("tx hash:", tx.receipt.txHash.toString())

      expect([TxStatus.PROVEN, TxStatus.CHECKPOINTED]).toContain(tx.receipt.status)

      // Verify balance decreased
      const balanceAfter = await authwitToken.methods
        .balance_of_private(authwitAccount.getAddress())
        .simulate({ from: authwitAccount.getAddress() })
      console.log("balanceAfter:", balanceAfter)

      expect(balanceAfter.result).toBe(balanceBefore.result - BigInt(1e18))

      // Verify account is now initialized
      const isInitialized = await authwitAccount.getIsInitialized()
      expect(isInitialized).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "should switch to normal mode after authwit setup",
    async () => {
      // Switch authenticator to detect initialized state
      await authwitAccount.switchAuthenticator(authwitAuthenticator, { profile: true })

      // Verify account is now initialized and pubkey index is set
      const isInitialized = await authwitAccount.getIsInitializedCached()
      expect(isInitialized).toBe(true)
      expect(authwitAuthenticator.getPubkeyIndex()).toBe(0n)
    },
    TIMEOUT,
  )

  it(
    "should execute authwit tx with normal entrypoint (entrypoint_with_intent)",
    async () => {
      // Get balance before
      const balanceBefore = await authwitToken.methods
        .balance_of_private(authwitAccount.getAddress())
        .simulate({ from: authwitAccount.getAddress() })
      console.log("balanceBefore:", balanceBefore)

      // Create the deposit call
      const nonce = Fr.random()
      const depositCall = depositContract.methods.deposit_private(
        authwitAccount.getAddress(),
        BigInt(1e18),
        nonce,
        authwitToken.address,
      )

      // Create the intent action
      const intentAction = {
        caller: depositContract.address,
        action: authwitToken.methods.transfer_private_to_private(
          authwitAccount.getAddress(),
          depositContract.address,
          BigInt(1e18),
          nonce,
        ),
      }

      // Compute request hash
      const requestHash = await computeAuthWitMessageHash(intentAction, {
        chainId: authwitAccount.getChainId(),
        version: authwitAccount.getVersion(),
      })
      console.log("requestHash:", requestHash.toString())

      // Create authwit using the authenticator
      const authWitness = await authwitAuthenticator.createAuthWit(requestHash)

      // Send tx with authwit - this should use entrypoint_with_intent (normal mode)
      const options = {
        from: authwitAccount.getAddress(),
        authWitnesses: [authWitness],
      }

      if (shouldProfile()) await profile(depositCall, options)

      const tx = await depositCall.send(options)
      console.log("tx hash:", tx.receipt.txHash.toString())

      expect([TxStatus.PROVEN, TxStatus.CHECKPOINTED]).toContain(tx.receipt.status)

      // Verify balance decreased
      const balanceAfter = await authwitToken.methods
        .balance_of_private(authwitAccount.getAddress())
        .simulate({ from: authwitAccount.getAddress() })
      console.log("balanceAfter:", balanceAfter)

      expect(balanceAfter.result).toBe(balanceBefore.result - BigInt(1e18))
    },
    TIMEOUT,
  )
})
