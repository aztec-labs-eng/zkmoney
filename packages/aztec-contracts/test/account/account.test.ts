/**
 * Account tests after nuke-lazy refactor.
 * 
 * Tests the simplified flow:
 * 1. Account creation with setup entrypoint
 * 2. Normal transactions after setup
 * 3. Authenticator switching after setup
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
import { EcdsaK256ModuleContract, TokenContract } from "../../src/artifacts/index.js"
import { TIMEOUT, deployToken, profile, shouldProfile } from "../../test/utils/index.js"
import { AUTH_TYPE } from "../../src/utils/types.js"
import { Fr } from "@aztec/aztec.js/fields"
import {
  createAuthenticator,
  deployEcdsaAuthenticatorContract,
  getObsidionAccountContract,
} from "./utils"
import { ContractService } from "../../src/services/contractService"
import { setupTest } from "../utils/helper.js"
import { AuthenticatorStatus } from "../../src/obsidion/ObsidionAccount.js"

// pnpm test test/account/account.test.ts

let feePaymentMethod: SponsoredFeePaymentMethod
let deployOption: DeployOptions
let deployer: BaseAccount
let contractService: ContractService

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
  contractService = _contractService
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
  it("should create account (not yet initialized)", async () => {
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
  }, TIMEOUT)

  it("should initialize account on first tx (setup entrypoint)", async () => {
    // Deploy token as first tx - this should use entrypoint_setup
    const tokenResult = await deployToken(
      obsidionWallet,
      deployer.getAddress(),
      obsidionAccount.getAddress(),
      100_000_000n,
      undefined,
      "TestToken",
      "TT",
      18n,
      {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      },
    )

    expect(tokenResult.contract).toBeDefined()
    console.log("Token deployed at:", tokenResult.contract.address.toString())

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
  }, TIMEOUT)

  it("should fail setup entrypoint on already initialized account", async () => {
    // Try to send another tx with setup mode - should fail
    // First, create a new authenticator with setup mode
    const newAuthenticator = await createAuthenticator(ecdsaK256Service)
    
    // Manually set validation mode to setup (simulating incorrect state)
    const { ValidationMode } = await import("../../src/obsidion/authenticators/ValidationMode.js")
    newAuthenticator.setValidationMode(ValidationMode.setup())
    
    // Try to deploy another token - should fail with "account already initialized"
    await expect(
      deployToken(
        obsidionWallet,
        deployer.getAddress(),
        obsidionAccount.getAddress(),
        100_000n,
        undefined,
        "FailToken",
        "FT",
        18n,
        {
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        },
      )
    ).rejects.toThrow()
  }, TIMEOUT)

  it("should switch to normal mode after initialization", async () => {
    // Switch authenticator - should detect initialized and use normal mode
    await obsidionAccount.switchAuthenticator(ecdsaAuthWitnessProvider, {
      fee: { paymentMethod: feePaymentMethod },
    })

    // Verify validation mode is now normal
    const validationMode = ecdsaAuthWitnessProvider.getValidationMode()
    expect(validationMode.isSetup).toBe(false)
    expect(validationMode.pubkeyIndex).toBe(0n) // First installed key
  }, TIMEOUT)

  it("should send normal tx after setup", async () => {
    // Get the token contract
    const tokenArtifact = await contractService.getArtifactForContract("token")
    
    // We need to get a token that was deployed - for this test we'll deploy a new one
    // with the account in normal mode
    const tokenResult = await deployToken(
      obsidionWallet,
      deployer.getAddress(),
      obsidionAccount.getAddress(),
      50_000_000n,
      undefined,
      "NormalToken",
      "NT",
      18n,
      {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      },
    )

    expect(tokenResult.contract).toBeDefined()
    console.log("Normal mode token deployed at:", tokenResult.contract.address.toString())
  }, TIMEOUT)
})

describe("Authenticator switching after setup", () => {
  let secondAuthenticator: ObsidionAuthenticatorInterface

  it("should create second authenticator", async () => {
    secondAuthenticator = await createAuthenticator(ecdsaK256Service)
    expect(secondAuthenticator).toBeDefined()
    expect(secondAuthenticator.getAddress()).toBeDefined()
  }, TIMEOUT)

  it("should switch to new authenticator (enables + installs)", async () => {
    // Switch to second authenticator - should enable and install pubkey
    const txHash = await obsidionAccount.switchAuthenticator(secondAuthenticator, {
      fee: { paymentMethod: feePaymentMethod },
    })

    // A tx should have been sent for enable + install
    expect(txHash).toBeDefined()
    console.log("Switch authenticator tx hash:", txHash?.toString())

    // Verify authenticator is now enabled
    const authStatus = await obsidionAccount.getAuthenticatorStatus(secondAuthenticator.getAddress())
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
    expect(installedIndex).toBeDefined()
    expect(installedIndex! >= 0n).toBe(true)
  }, TIMEOUT)

  it("should send tx with new authenticator", async () => {
    // Deploy another token with the new authenticator
    const tokenResult = await deployToken(
      obsidionWallet,
      deployer.getAddress(),
      obsidionAccount.getAddress(),
      10_000_000n,
      undefined,
      "NewAuthToken",
      "NAT",
      18n,
      {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      },
    )

    expect(tokenResult.contract).toBeDefined()
    console.log("Token with new auth deployed at:", tokenResult.contract.address.toString())
  }, TIMEOUT)

  it("should switch back to original authenticator (no enable/install needed)", async () => {
    // Switch back to original authenticator
    const txHash = await obsidionAccount.switchAuthenticator(ecdsaAuthWitnessProvider, {
      fee: { paymentMethod: feePaymentMethod },
    })

    // No tx should be needed since already enabled and installed
    // (though implementation might still check)
    
    // Verify we can still send tx
    const tokenResult = await deployToken(
      obsidionWallet,
      deployer.getAddress(),
      obsidionAccount.getAddress(),
      5_000_000n,
      undefined,
      "OrigAuthToken",
      "OAT",
      18n,
      {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      },
    )

    expect(tokenResult.contract).toBeDefined()
  }, TIMEOUT)
})

describe("Gate count benchmarks", () => {
  it("should profile setup entrypoint", async () => {
    if (!shouldProfile) {
      console.log("Skipping profile test - set PROFILE=true to run")
      return
    }

    // Create a fresh account for profiling
    const newSecretKey = Fr.random()
    const newAuthenticator = await createAuthenticator(ecdsaK256Service)
    
    const newAccount = await obsidionWallet.createObsidionAccount(
      newSecretKey,
      newAuthenticator,
    )

    // Profile the setup entrypoint
    const result = await profile(async () => {
      return deployToken(
        obsidionWallet,
        deployer.getAddress(),
        newAccount.getAddress(),
        1_000n,
        undefined,
        "ProfileToken",
        "PT",
        18n,
        {
          from: newAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        },
      )
    })

    console.log("Setup entrypoint profile:", result)
  }, TIMEOUT)

  it("should profile normal entrypoint", async () => {
    if (!shouldProfile) {
      console.log("Skipping profile test - set PROFILE=true to run")
      return
    }

    // Use existing initialized account
    // Profile a normal transaction
    const result = await profile(async () => {
      return deployToken(
        obsidionWallet,
        deployer.getAddress(),
        obsidionAccount.getAddress(),
        1_000n,
        undefined,
        "ProfileNormalToken",
        "PNT",
        18n,
        {
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        },
      )
    })

    console.log("Normal entrypoint profile:", result)
  }, TIMEOUT)
})

