import { beforeAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/foundation/fields"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { BaseAccount, Salt } from "@aztec/aztec.js/account"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { PXE } from "@aztec/pxe/server"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { poseidon2Hash } from "@zkpassport/poseidon2"

import {
  ObsidionAccountWithSecretKey,
  ObsidionAuthenticatorInterface,
  ObsidionWallet,
} from "../../src/obsidion/index.js"
import { ContractService, getSponsoredFeePaymentMethod } from "../../src/index.js"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../../src/services/EcdsaK256AuthenticatorService.js"
import { MpkJwtRecoveryModuleService } from "../../src/services/MpkJwtRecoveryModuleService.js"
import {
  EcdsaK256ModuleContract,
  MpkJwtRecoveryModuleContract,
  EmailRegistryContract,
} from "../../src/artifacts/index.js"
import { AUTH_TYPE } from "../../src/utils/types.js"
import { SANDBOX_URL, TIMEOUT, getContractService } from "../utils/index.js"
import { deployEcdsaAuthenticatorContract, createAuthenticator } from "../account/utils.js"
import { stringToFixedByteArray, bytesToFields, EMAIL_LEN } from "../../src/email/utils.js"

// pnpm test test/recovery/recovery.test.ts

let pxe: PXE
let node: AztecNode
let contractService: ContractService
let feePaymentMethod: SponsoredFeePaymentMethod
let deployOption: DeployOptions
let deployer: BaseAccount

// ECDSA Authenticator Service
let ecdsaK256Service: EcdsaK256AuthenticatorService
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface

// Recovery Module Service
let recoveryModuleService: MpkJwtRecoveryModuleService
let recoveryModuleContract: MpkJwtRecoveryModuleContract
let emailRegistryContract: EmailRegistryContract

// Obsidion Account
let obsidionWallet: ObsidionWallet
let obsidionAccount: ObsidionAccountWithSecretKey
let secretKey: Fr
let salt: Salt

// Recovery test data
const TEST_EMAIL = "test@example.com"
const TEST_MPK_PREIMAGE = Fr.random()

function computeEmailHash(email: string): Fr {
  const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
  const emailFields = bytesToFields(emailBytes)
  const hash = poseidon2Hash(emailFields)
  return new Fr(hash)
}

function computeMpkHash(mpkPreimage: Fr): Fr {
  // Matches Noir: poseidon2_hash_with_separator([mpk_preimage], RECOVERY_ID_DOMAIN_SEPARATOR)
  // For now, use simple hash (domain separator = 0)
  const hash = poseidon2Hash([mpkPreimage.toBigInt()])
  return new Fr(hash)
}

describe("E2E Recovery Module Tests", () => {
  beforeAll(async () => {
    node = createAztecNodeClient(SANDBOX_URL)
    obsidionWallet = await ObsidionWallet.create(node)

    const accountData = (await getInitialTestAccountsData())[0]
    const prefundedAccount = await obsidionWallet.createSchnorrAccount(
      accountData.secret,
      accountData.salt,
    )

    deployer = await prefundedAccount.getAccount()
    console.log("deployer address:", deployer.getAddress().toString())

    contractService = await getContractService(obsidionWallet)
    pxe = obsidionWallet.pxe

    // Setup ECDSA K256 authenticator service
    ecdsaK256Service = createEcdsaK256AuthenticatorService(obsidionWallet, deployer)
    obsidionWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

    feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)
    deployOption = {
      from: deployer.getAddress(),
      fee: { paymentMethod: feePaymentMethod },
      skipInstancePublication: false,
    }

    // Deploy ECDSA authenticator module
    console.log("deploying ECDSA authenticator contract...")
    ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
      ecdsaK256Service,
      deployOption,
    )
    console.log("ECDSA authenticator:", ecdsaAuthenticatorContract.address.toString())
  }, TIMEOUT)

  describe("Recovery Module Deployment", () => {
    it("deploys EmailRegistry contract", async () => {
      console.log("deploying EmailRegistry contract...")

      const emailRegistryArtifactJson = await import(
        "../../src/artifacts/target/email_registry/email_registry-EmailRegistry.json"
      )
      const emailRegistryArtifact = loadContractArtifact(
        emailRegistryArtifactJson as unknown as NoirCompiledContract,
      )

      emailRegistryContract = (
        await EmailRegistryContract.deploy(
          obsidionWallet,
          emailRegistryArtifact,
          deployer.getAddress(), // admin
        )
          .send(deployOption)
          .wait()
      ).contract

      console.log("EmailRegistry deployed:", emailRegistryContract.address.toString())
      expect(emailRegistryContract.address).toBeDefined()
    })

    it("deploys MpkJwtRecoveryModule contract", async () => {
      console.log("deploying MpkJwtRecoveryModule contract...")

      // Create service
      recoveryModuleService = new MpkJwtRecoveryModuleService(obsidionWallet, deployer)

      // Deploy module
      recoveryModuleContract = await recoveryModuleService.deployModule(
        deployer.getAddress(), // admin
        emailRegistryContract.address,
        deployOption,
      )

      console.log("MpkJwtRecoveryModule deployed:", recoveryModuleContract.address.toString())
      expect(recoveryModuleContract.address).toBeDefined()
    })
  })

  describe("Obsidion Account Setup", () => {
    it("creates Obsidion account with ECDSA authenticator (lazy mode)", async () => {
      // Create authenticator
      ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      // Create salt from authenticator
      salt = await ecdsaAuthWitnessProvider.getSalt()

      // Create account - starts in lazy mode, can transact immediately
      secretKey = Fr.random()
      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
        { salt },
      )

      console.log("Obsidion account created:", obsidionAccount.getAddress().toString())
      console.log("Account is in lazy mode - can transact without switchAuthenticator")
      expect(obsidionAccount.getAddress()).toBeDefined()
    })

    // Note: Account deployment and authenticator enabling is handled by
    // buildRecoverySetupPayload during recovery installation
  })

  describe("Recovery Module State Queries", () => {
    it("returns 0 for latest recovery index on new account", async () => {
      const recoveryIndex = await recoveryModuleService.getLatestRecoveryIndex(
        obsidionAccount.getAddress(),
      )
      console.log("Recovery index:", recoveryIndex.toString())
      expect(recoveryIndex.toBigInt()).toBe(0n)
    })
  })

  // ============================================================================
  // BLOCKED TESTS: These require Noir bugs to be fixed first
  // - recovery_authwit.nr: witness indices all set to 0
  // - recovery_payload.nr: selector constants all set to 0
  // - mpk_with_salt_preimage capsule type mismatch
  // ============================================================================

  describe("Install Recovery Note", () => {
    it("builds recovery setup payload (deploy + enable + install)", async () => {
      const emailHash = computeEmailHash(TEST_EMAIL)
      const mpkHash = computeMpkHash(TEST_MPK_PREIMAGE)
      const recoveryIndex = await recoveryModuleService.getLatestRecoveryIndex(
        obsidionAccount.getAddress(),
      )

      // Deploy a second authenticator for recovery target
      const secondEcdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )

      // Build the combined setup payload:
      // 1. Deploy account publicly (if not already deployed)
      // 2. Enable recovery module as authenticator
      // 3. Install recovery note
      const setupPayload = await recoveryModuleService.buildRecoverySetupPayload({
        accountAddress: obsidionAccount.getAddress(),
        secretKey,
        salt,
        authenticator: ecdsaAuthWitnessProvider,
        installArgs: {
          recoveryIndex: new Fr(recoveryIndex.toBigInt() + 1n),
          mpkHash,
          emailHash,
          delay: new Fr(100), // 100 blocks
          expiry: new Fr(1000), // 1000 blocks
          newAuthmodAddress: secondEcdsaAuthenticatorContract.address,
        },
      })

      console.log(
        "Setup payload created:",
        setupPayload?.calls.length ?? 0,
        "calls:",
        setupPayload?.calls.map((c) => c.name),
      )
      expect(setupPayload).toBeDefined()
      expect(setupPayload!.calls.length).toBeGreaterThan(0)

      // The setup payload should contain:
      // - register_contract_class (if class not published)
      // - deploy (if instance not published)
      // - enable_authenticator (for recovery module)
      // - install (recovery note)
    })

    it.skip("executes recovery setup transaction", async () => {
      // This test is blocked until Noir witness indices are fixed
      // Would execute the setup payload built above via obsidionAccount.sendTx()

      console.log("Execute setup transaction - blocked until Noir fixes")
    })
  })

  describe("Propose Recovery", () => {
    it.skip("proposes recovery with valid JWT + MPK preimage", async () => {
      // This test is blocked until:
      // 1. Noir witness indices are fixed
      // 2. JWT verification is set up with test JWK
      // 3. outer_hash circularity is resolved

      // Would need:
      // - Mock JWT input (or real Google JWT for e2e)
      // - Email registered in EmailRegistry
      // - Properly computed outerHash

      console.log("Propose recovery test - blocked until Noir fixes")
    })

    it.skip("rejects proposal with invalid email hash", async () => {
      // This test validates that the recovery module correctly rejects
      // JWT verification when email doesn't match

      console.log("Invalid email test - blocked until Noir fixes")
    })

    it.skip("rejects proposal with invalid MPK preimage", async () => {
      // This test validates that the recovery module correctly rejects
      // when MPK preimage doesn't hash to stored mpk_hash

      console.log("Invalid MPK test - blocked until Noir fixes")
    })
  })

  describe("Execute Recovery", () => {
    it.skip("executes recovery after delay period", async () => {
      // This test is blocked until Noir fixes + propose works

      // Would test:
      // 1. Install note
      // 2. Propose recovery
      // 3. Wait for delay (advance blocks)
      // 4. Execute recovery
      // 5. Verify new authenticator is enabled
      // 6. Verify old authenticator can no longer sign

      console.log("Execute recovery test - blocked until Noir fixes")
    })

    it.skip("rejects execution before delay expires", async () => {
      // Validates timing check in is_recovery_executable

      console.log("Early execution rejection test - blocked until Noir fixes")
    })

    it.skip("rejects execution after expiry", async () => {
      // Validates expiry check in is_recovery_executable

      console.log("Expired recovery rejection test - blocked until Noir fixes")
    })
  })

  describe("Recovery Cancellation", () => {
    it.skip("allows account owner to cancel pending recovery", async () => {
      // Test that the account owner (with current authenticator) can
      // cancel a pending recovery proposal via uninstall

      console.log("Cancel recovery test - blocked until Noir fixes")
    })
  })
})
