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
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  ObsidionAccount,
  ObsidionAuthenticatorInterface,
  ObsidionWalletTest,
} from "../../src/obsidion"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../../src/services/EcdsaK256AuthenticatorService.js"
import {
  DepositContract,
  EcdsaK256ModuleContract,
  TokenContract,
} from "../../src/artifacts/index.js"
import { TIMEOUT, deployToken, profile, shouldProfile } from "../../test/utils/index.js"
import { AUTH_TYPE } from "../../src/utils/types.js"
import { Fr } from "@aztec/aztec.js/fields"
import {
  createAuthenticator,
  deployDepositContract,
  deployEcdsaAuthenticatorContract,
} from "./utils"
import { setupTest } from "../utils/helper.js"
import { AuthenticatorStatus } from "../../src/obsidion/ObsidionAccount.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxStatus } from "@aztec/stdlib/tx"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"

// pnpm test test/account/account.test.ts

let feePaymentMethod: SponsoredFeePaymentMethod
let deployOption: DeployOptions
let deployer: BaseAccount
let tokenContract: TokenContract

// Single ECDSA K256 Service
let ecdsaK256Service: EcdsaK256AuthenticatorService
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface

let obsidionWallet: ObsidionWalletTest
let obsidionAccount: ObsidionAccount

let secretKey: Fr

beforeAll(async () => {
  const {
    node: _node,
    pxe: _pxe,
    wallet,
    accounts: _accounts,
    contractService: _contractService,
    feePaymentMethod: _feePaymentMethod,
    deployOptions: _deployOptions,
  } = await setupTest(false)

  obsidionWallet = wallet
  deployer = _accounts[0]
  feePaymentMethod = _feePaymentMethod
  deployOption = _deployOptions

  ecdsaK256Service = createEcdsaK256AuthenticatorService(obsidionWallet, deployer)
  obsidionWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

  console.log("deploying ecdsa authenticator contract via service...")
  ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
    ecdsaK256Service,
    deployOption,
  )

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
      console.log("secretKey: ", secretKey.toString())

      // Create obsidion account - should have ValidationMode.setup()
      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
      )

      console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())

      // Verify account is not yet initialized (no tx sent yet)
      const isInitialized = await obsidionAccount.getIsInitialized()
      expect(isInitialized).toBe(false)

      // Verify validation mode is setup
      const validationMode = ecdsaAuthWitnessProvider.getValidationMode()
      expect(validationMode.isSetup).toBe(true)
      expect(validationMode.pubkeyIndex).toBe(0n)

      const tokenResult = await deployToken(
        obsidionWallet,
        deployer.getAddress(),
        obsidionAccount.getAddress(),
        BigInt(10e18),
        undefined,
        "TestToken",
        "TT",
        18n,
        {
          from: deployer.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        },
      )

      expect(tokenResult.contract).toBeDefined()
      console.log("Token deployed at:", tokenResult.contract.address.toString())

      tokenContract = tokenResult.contract as TokenContract
    },
    TIMEOUT,
  )

  // todo: implement test for calling normal entrypoint and enable_authenticator before setup

  it(
    "should initialize account on first tx (setup entrypoint)",
    async () => {
      // Deploy token as first tx - this should use entrypoint_setup

      const balanceBefore = await tokenContract
        .withWallet(obsidionWallet)
        .methods.balance_of_private(obsidionAccount.getAddress())
        .simulate({ from: obsidionAccount.getAddress() })
      console.log("balanceBefore: ", balanceBefore)

      const method = tokenContract
        .withWallet(obsidionWallet)
        .methods.transfer_private_to_private(
          obsidionAccount.getAddress(),
          await AztecAddress.random(),
          1e18,
          0,
        )

      if (shouldProfile())
        await profile(method, {
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })

      // First lazy tx: init_lazy=true (set via validationMode.needsInitLazy)
      const tx = await method
        .send({ from: obsidionAccount.getAddress(), fee: { paymentMethod: feePaymentMethod } })
        .wait()

      expect(tx.status).toBe(TxStatus.SUCCESS)

      const balanceAfter = await tokenContract
        .withWallet(obsidionWallet)
        .methods.balance_of_private(obsidionAccount.getAddress())
        .simulate({ from: obsidionAccount.getAddress() })
      console.log("balanceAfter: ", balanceAfter)

      expect(balanceAfter).toBe(BigInt(10e18) - BigInt(1e18))

      // Verify account is now initialized
      const isInitialized = await obsidionAccount.getIsInitialized()
      expect(isInitialized).toBe(true)

      // Verify authenticator is enabled
      const authStatus = await obsidionAccount.getAuthenticatorStatus()
      expect(authStatus).toBe(AuthenticatorStatus.ENABLED)

      // Verify pubkey is installed at index 0
      const pubkeys = await ecdsaAuthWitnessProvider.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)
      const pubkeyY = pubkeys.subarray(32, 64)

      const installedIndex = await ecdsaK256Service.getPubkeyIndex(
        obsidionAccount.getAddress(),
        pubkeyX,
        pubkeyY,
        ecdsaAuthenticatorContract.address,
      )
      expect(installedIndex).toBe(0n)

      obsidionAccount.clearSetupParams()
    },
    TIMEOUT,
  )

  it(
    "should fail setup entrypoint on already initialized account",
    async () => {
      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
      )

      const method = tokenContract
        .withWallet(obsidionWallet)
        .methods.transfer_private_to_private(
          obsidionAccount.getAddress(),
          await AztecAddress.random(),
          1e18,
          0,
        )

      // Try to deploy another token - should fail with "account already initialized"
      await expect(
        method
          .send({ from: obsidionAccount.getAddress(), fee: { paymentMethod: feePaymentMethod } })
          .wait(),
      ).rejects.toThrow(/Existing nullifier/)
    },
    TIMEOUT,
  )

  it(
    "should switch to normal mode after initialization",
    async () => {
      // Switch authenticator - should detect initialized and use normal mode
      await obsidionAccount.switchAuthenticator(ecdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

      // Verify validation mode is now normal
      const validationMode = ecdsaAuthWitnessProvider.getValidationMode()
      expect(validationMode.isSetup).toBe(false)
      expect(validationMode.pubkeyIndex).toBe(0n) // First installed key
    },
    TIMEOUT,
  )

  it(
    "should send normal tx after setup",
    async () => {
      // Deploy a token with the account in normal mode
      const method = tokenContract
        .withWallet(obsidionWallet)
        .methods.transfer_private_to_private(
          obsidionAccount.getAddress(),
          await AztecAddress.random(),
          1e18,
          0,
        )

      if (shouldProfile())
        await profile(method, {
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })

      // First lazy tx: init_lazy=true (set via validationMode.needsInitLazy)
      const tx = await method
        .send({ from: obsidionAccount.getAddress(), fee: { paymentMethod: feePaymentMethod } })
        .wait()

      expect(tx.status).toBe(TxStatus.SUCCESS)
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
    "should switch to new authenticator (enables + installs)",
    async () => {
      // Switch to second authenticator - should enable and install pubkey
      const txHash = await obsidionAccount.switchAuthenticator(secondAuthenticator, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

      // A tx should have been sent for enable + install
      expect(txHash).toBeDefined()
      console.log("Switch authenticator tx hash:", txHash?.toString())

      // Verify authenticator is now enabled
      const authStatus = await obsidionAccount.getAuthenticatorStatus(
        secondAuthenticator.getAddress(),
      )
      expect(authStatus).toBe(AuthenticatorStatus.ENABLED)

      // Verify pubkey is installed
      const pubkeys = await secondAuthenticator.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)
      const pubkeyY = pubkeys.subarray(32, 64)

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
      const method = tokenContract
        .withWallet(obsidionWallet)
        .methods.transfer_private_to_private(
          obsidionAccount.getAddress(),
          await AztecAddress.random(),
          1e18,
          0,
        )

      const tx = await method
        .send({ from: obsidionAccount.getAddress(), fee: { paymentMethod: feePaymentMethod } })
        .wait()
      expect(tx.status).toBe(TxStatus.SUCCESS)
    },
    TIMEOUT,
  )

  it(
    "should switch back to original authenticator (no enable/install needed)",
    async () => {
      // Switch back to original authenticator
      const txHash = await obsidionAccount.switchAuthenticator(ecdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

      // No tx should be needed since already enabled and installed
      // (though implementation might still check)

      // Verify we can still send tx
      const method = tokenContract
        .withWallet(obsidionWallet)
        .methods.transfer_private_to_private(
          obsidionAccount.getAddress(),
          await AztecAddress.random(),
          1e18,
          0,
        )

      const tx = await method
        .send({ from: obsidionAccount.getAddress(), fee: { paymentMethod: feePaymentMethod } })
        .wait()
      expect(tx.status).toBe(TxStatus.SUCCESS)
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

      // Verify in setup mode
      const validationMode = authwitAuthenticator.getValidationMode()
      expect(validationMode.isSetup).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "should deploy token and deposit contract for authwit test",
    async () => {
      // Deploy token with initial balance to authwit account
      const tokenResult = await deployToken(
        obsidionWallet,
        deployer.getAddress(),
        authwitAccount.getAddress(),
        BigInt(10e18),
        undefined,
        "AuthwitToken",
        "AWT",
        18n,
        {
          from: deployer.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        },
      )

      authwitToken = tokenResult.contract as TokenContract
      console.log("Authwit token deployed at:", authwitToken.address.toString())

      // Deploy deposit contract
      depositContract = await deployDepositContract(
        obsidionWallet,
        deployer.getAddress(),
        feePaymentMethod,
      )
      console.log("Deposit contract deployed at:", depositContract.address.toString())
    },
    TIMEOUT,
  )

  it(
    "should execute authwit tx with setup entrypoint (entrypoint_setup_with_intent)",
    async () => {
      // Get balance before
      const balanceBefore = await authwitToken
        .withWallet(obsidionWallet)
        .methods.balance_of_private(authwitAccount.getAddress())
        .simulate({ from: authwitAccount.getAddress() })
      console.log("balanceBefore:", balanceBefore)

      // Create the deposit call
      const nonce = Fr.random()
      const depositCall = depositContract
        .withWallet(obsidionWallet)
        .methods.deposit_private(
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

      // Send tx with authwit - this should use entrypoint_setup_with_intent
      const options = {
        from: authwitAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
        authWitnesses: [new AuthWitness(requestHash, [])],
      }

      if (shouldProfile()) await profile(depositCall, options)

      const tx = await depositCall.send(options).wait()
      console.log("tx hash:", tx.txHash.toString())

      expect(tx.status).toBe(TxStatus.SUCCESS)

      // Verify balance decreased
      const balanceAfter = await authwitToken
        .withWallet(obsidionWallet)
        .methods.balance_of_private(authwitAccount.getAddress())
        .simulate({ from: authwitAccount.getAddress() })
      console.log("balanceAfter:", balanceAfter)

      expect(balanceAfter).toBe(balanceBefore - BigInt(1e18))

      // Verify account is now initialized
      const isInitialized = await authwitAccount.getIsInitialized()
      expect(isInitialized).toBe(true)

      // Clear setup params for future tests
      authwitAccount.clearSetupParams()
    },
    TIMEOUT,
  )

  it(
    "should switch to normal mode after authwit setup",
    async () => {
      // Switch authenticator to detect initialized state
      await authwitAccount.switchAuthenticator(authwitAuthenticator, {
        from: authwitAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

      // Verify now in normal mode
      const validationMode = authwitAuthenticator.getValidationMode()
      expect(validationMode.isSetup).toBe(false)
      expect(validationMode.pubkeyIndex).toBe(0n)
    },
    TIMEOUT,
  )

  it(
    "should execute authwit tx with normal entrypoint (entrypoint_with_intent)",
    async () => {
      // Get balance before
      const balanceBefore = await authwitToken
        .withWallet(obsidionWallet)
        .methods.balance_of_private(authwitAccount.getAddress())
        .simulate({ from: authwitAccount.getAddress() })
      console.log("balanceBefore:", balanceBefore)

      // Create the deposit call
      const nonce = Fr.random()
      const depositCall = depositContract
        .withWallet(obsidionWallet)
        .methods.deposit_private(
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

      // Send tx with authwit - this should use entrypoint_with_intent (normal mode)
      const options = {
        from: authwitAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
        authWitnesses: [new AuthWitness(requestHash, [])],
      }

      if (shouldProfile()) await profile(depositCall, options)

      const tx = await depositCall.send(options).wait()
      console.log("tx hash:", tx.txHash.toString())

      expect(tx.status).toBe(TxStatus.SUCCESS)

      // Verify balance decreased
      const balanceAfter = await authwitToken
        .withWallet(obsidionWallet)
        .methods.balance_of_private(authwitAccount.getAddress())
        .simulate({ from: authwitAccount.getAddress() })
      console.log("balanceAfter:", balanceAfter)

      expect(balanceAfter).toBe(balanceBefore - BigInt(1e18))
    },
    TIMEOUT,
  )
})
