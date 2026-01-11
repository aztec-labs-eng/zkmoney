/**
 * Two-PXE AutoShielder Test
 *
 * Tests the AutoShielder flow across two separate PXE instances, simulating
 * the production scenario where:
 * - User installs auto-shield on their own PXE
 * - Admin executes auto-shield from admin's PXE
 *
 * Key requirements:
 * - Admin's PXE needs: Token, AutoShielder, User Account contracts registered
 * - Admin's PXE needs: User's is_initialized and enabled_modules notes
 * - User's secret key is NOT shared with admin
 */
import { afterAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { ContractInstanceWithAddress, DeployOptions } from "@aztec/aztec.js/contracts"
import { TxStatus } from "@aztec/stdlib/tx"
import { NoteDao } from "@aztec/stdlib/note"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"

import {
  ObsidionAccount,
  ObsidionAuthenticatorInterface,
  ObsidionWalletTest,
} from "../../src/obsidion/index.js"
import {
  ContractService,
  TokenContract,
  AutoShielderContract,
  DEFAULT_CONTRACTS,
} from "../../src/index.js"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../../src/services/modules/EcdsaK256AuthenticatorService.js"
import { AutoShielderService } from "../../src/services/modules/AutoShielderService.js"
import { EcdsaK256ModuleContract } from "../../src/artifacts/index.js"
import { AUTH_TYPE } from "../../src/utils/types.js"
import {
  TIMEOUT,
  setupTest,
  setupAdditionalPXE,
  deployToken,
  getTokenArtifact,
  shouldProfile,
  profile,
  TestSetupResult,
} from "../utils/index.js"
import { deployEcdsaAuthenticatorContract, createAuthenticator } from "../account/utils.js"

// pnpm test test/auto-shield-two-pxe.test.ts

const LONG_TIMEOUT = 300_000 // 5 minutes for cross-PXE operations

// Test amounts
const INITIAL_PUBLIC_BALANCE = BigInt(1000e18)
const SHIELD_AMOUNT = BigInt(100e18)

// Storage slot constants from ObsidionAccount contract
const ENABLED_MODULES_SLOT = new Fr(1n)
const IS_INITIALIZED_SLOT = new Fr(2n)

/**
 * Compute the storage slot for a map entry.
 * In Aztec, Map<K, V> slot for key K is: poseidon2_hash([base_slot, key])
 */
async function computeMapSlot(baseSlot: Fr, key: Fr): Promise<Fr> {
  return await poseidon2Hash([baseSlot.toBigInt(), key.toBigInt()])
}

describe("Two-PXE AutoShielder Test", () => {
  // User's PXE context (from setupTest)
  let userSetup: TestSetupResult
  let userWallet: ObsidionWalletTest
  let userAccount: ObsidionAccount
  let userEcdsaService: EcdsaK256AuthenticatorService
  let userEcdsaContract: EcdsaK256ModuleContract
  let userAuthenticator: ObsidionAuthenticatorInterface
  let userFeePaymentMethod: SponsoredFeePaymentMethod
  let userDeployer: AccountWithSecretKey
  let userDeployOptions: DeployOptions

  // Admin's PXE context (from setupAdditionalPXE)
  let adminWallet: ObsidionWalletTest
  let adminDeployOptions: DeployOptions

  // Shared contracts (deployed by user, registered on both PXEs)
  let tokenContract: TokenContract
  let autoShielderContract: AutoShielderContract
  let autoShielderService: AutoShielderService

  // Contract instances for registration
  let tokenInstance: ContractInstanceWithAddress | undefined
  let autoShielderInstance: ContractInstanceWithAddress | undefined
  let userAccountInstance: ContractInstanceWithAddress | undefined
  let ecdsaModuleInstance: ContractInstanceWithAddress | undefined

  // Notes to transfer from user PXE to admin PXE
  let isInitializedNote: NoteDao
  let enabledModuleNote: NoteDao

  describe("User PXE Setup", () => {
    it(
      "sets up user PXE using setupTest",
      async () => {
        console.log("\n=== Setting up User PXE using setupTest ===")

        userSetup = await setupTest()
        userWallet = userSetup.wallet
        userDeployer = userSetup.accounts[0]
        userFeePaymentMethod = userSetup.feePaymentMethod
        userDeployOptions = userSetup.deployOptions

        console.log("User PXE created")
        console.log("User deployer:", userDeployer.getAddress().toString())
      },
      LONG_TIMEOUT,
    )

    it(
      "sets up ECDSA authenticator and creates ObsidionAccount",
      async () => {
        console.log("\n=== Setting up ECDSA and ObsidionAccount ===")

        // Setup ECDSA K256 authenticator service
        userEcdsaService = createEcdsaK256AuthenticatorService(userWallet, userDeployer)
        userWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, userEcdsaService)

        // Deploy ECDSA authenticator module
        console.log("Deploying ECDSA authenticator contract...")
        userEcdsaContract = await deployEcdsaAuthenticatorContract(
          userEcdsaService,
          userDeployOptions,
        )
        console.log("ECDSA authenticator:", userEcdsaContract.address.toString())

        // Get instance for later registration on admin PXE
        ecdsaModuleInstance = await userWallet.pxe.getContractInstance(userEcdsaContract.address)

        // Create authenticator
        userAuthenticator = await createAuthenticator(userEcdsaService)

        // Create user's ObsidionAccount
        const userSecretKey = Fr.random()
        userAccount = await userWallet.createObsidionAccount(userSecretKey, userAuthenticator)
        console.log("User account created:", userAccount.getAddress().toString())

        expect(userAccount.getAddress()).toBeDefined()
      },
      LONG_TIMEOUT,
    )

    it(
      "deploys token and AutoShielder",
      async () => {
        console.log("\n=== Deploying contracts ===")

        // Deploy token
        console.log("Deploying token contract...")
        const tokenResult = await deployToken(
          userWallet,
          userDeployer.getAddress(),
          userAccount.getAddress(),
          0n,
          undefined,
          "TestToken",
          "TT",
          18n,
          userDeployOptions,
        )
        tokenContract = tokenResult.contract as TokenContract
        tokenInstance = tokenResult.instance
        console.log("Token deployed at:", tokenContract.address.toString())

        // Mint tokens to user's PUBLIC balance
        console.log("Minting tokens to user's public balance...")
        await tokenContract
          .withWallet(userWallet)
          .methods.mint_to_public(userAccount.getAddress(), INITIAL_PUBLIC_BALANCE)
          .send(userDeployOptions)
          .wait()

        // Verify public balance
        const publicBalance = await tokenContract
          .withWallet(userWallet)
          .methods.balance_of_public(userAccount.getAddress())
          .simulate({ from: userAccount.getAddress() })
        console.log("User public balance:", publicBalance.toString())
        expect(publicBalance).toBe(INITIAL_PUBLIC_BALANCE)

        // Deploy AutoShielder with userDeployer as admin
        console.log("Deploying AutoShielder contract...")
        autoShielderService = new AutoShielderService(userWallet, userDeployer)
        autoShielderContract = await autoShielderService.deployModule(
          userDeployer.getAddress(),
          userDeployOptions,
        )
        autoShielderInstance = await userWallet.pxe.getContractInstance(
          autoShielderContract.address,
        )
        console.log("AutoShielder deployed at:", autoShielderContract.address.toString())
      },
      LONG_TIMEOUT,
    )

    it(
      "user installs auto-shield for token",
      async () => {
        console.log("\n=== User installing auto-shield ===")

        // Build setup payload (enable module + install for token)
        const setupPayload = await autoShielderService.buildSetupPayload(
          userAccount,
          tokenContract.address,
        )

        console.log(
          "Setup payload created:",
          setupPayload?.calls.length ?? 0,
          "calls:",
          setupPayload?.calls.map((c) => c.name),
        )
        expect(setupPayload).toBeDefined()

        if (!setupPayload) {
          throw new Error("Setup payload is undefined")
        }

        // Send the setup transaction
        const tx = await userAccount.sendTxWithFee(setupPayload, userFeePaymentMethod)
        expect(tx.status).toBe(TxStatus.SUCCESS)
        console.log("Setup transaction hash:", tx.txHash.toString())

        // Now that account is deployed, get its instance for later registration on admin PXE
        userAccountInstance = await userWallet.pxe.getContractInstance(userAccount.getAddress())
        console.log("User account instance retrieved:", userAccountInstance?.address.toString())

        // Verify auto-shield is enabled
        const isEnabled = await autoShielderService.isTokenShieldEnabled(
          userAccount.getAddress(),
          tokenContract.address,
        )
        console.log("Token shield enabled:", isEnabled)
        expect(isEnabled).toBe(true)
      },
      LONG_TIMEOUT,
    )

    it(
      "exports notes from user PXE",
      async () => {
        console.log("\n=== Exporting notes from User PXE ===")

        // Get is_initialized note
        const isInitializedNotes = await userWallet.getNotes({
          contractAddress: userAccount.getAddress(),
          storageSlot: IS_INITIALIZED_SLOT,
        })
        console.log("Found", isInitializedNotes.length, "is_initialized notes")
        expect(isInitializedNotes.length).toBeGreaterThan(0)
        isInitializedNote = isInitializedNotes[0]
        console.log("is_initialized note index:", isInitializedNote.index.toString())

        // Get enabled_modules note for AutoShielder
        const enabledModulesSlot = await computeMapSlot(
          ENABLED_MODULES_SLOT,
          autoShielderContract.address.toField(),
        )
        console.log("enabled_modules slot for AutoShielder:", enabledModulesSlot.toString())

        const enabledModulesNotes = await userWallet.getNotes({
          contractAddress: userAccount.getAddress(),
          storageSlot: enabledModulesSlot,
        })
        console.log("Found", enabledModulesNotes.length, "enabled_modules notes")
        expect(enabledModulesNotes.length).toBeGreaterThan(0)
        enabledModuleNote = enabledModulesNotes[0]
        console.log("enabled_modules note index:", enabledModuleNote.index.toString())

        console.log("Notes exported successfully!")
      },
      TIMEOUT,
    )
  })

  describe("Admin PXE Setup", () => {
    it(
      "sets up admin PXE using setupAdditionalPXE",
      async () => {
        console.log("\n=== Setting up Admin PXE using setupAdditionalPXE ===")

        const adminSetup = await setupAdditionalPXE(userSetup.node)
        adminWallet = adminSetup.wallet
        adminDeployOptions = adminSetup.deployOptions

        console.log("Admin PXE created")
      },
      LONG_TIMEOUT,
    )

    it(
      "registers contracts on admin PXE",
      async () => {
        console.log("\n=== Registering contracts on Admin PXE ===")

        // Register Token contract
        const tokenArtifact = await getTokenArtifact()

        if (!tokenInstance) {
          throw new Error("Token instance is undefined")
        }
        await adminWallet.pxe.registerContract({
          instance: tokenInstance,
          artifact: tokenArtifact,
        })
        console.log("Token registered on admin PXE")

        // Register AutoShielder contract
        const autoShielderArtifact = await ContractService.getInstance().getArtifactForContract(
          DEFAULT_CONTRACTS.autoShielder,
        )

        if (!autoShielderInstance) {
          throw new Error("AutoShielder instance is undefined")
        }
        await adminWallet.pxe.registerContract({
          instance: autoShielderInstance,
          artifact: autoShielderArtifact,
        })
        console.log("AutoShielder registered on admin PXE")

        // // Register ECDSA Module contract
        // const ecdsaArtifactJson = await ContractService.getInstance().getArtifactForContract(
        //   DEFAULT_CONTRACTS.ecdsaK256Module,
        // )
        // const ecdsaArtifact = loadContractArtifact(
        //   ecdsaArtifactJson as unknown as NoirCompiledContract,
        // )

        // if (!ecdsaModuleInstance) {
        //   throw new Error("ECDSA module instance is undefined")
        // }
        // await adminWallet.pxe.registerContract({
        //   instance: ecdsaModuleInstance,
        //   artifact: ecdsaArtifact,
        // })
        // console.log("ECDSA Module registered on admin PXE")

        // Register User's ObsidionAccount contract
        const obsidionAccountArtifact = await ContractService.getInstance().getArtifactForContract(
          DEFAULT_CONTRACTS.obsidionAccount,
        )

        if (!userAccountInstance) {
          throw new Error("User account instance is undefined")
        }
        await adminWallet.pxe.registerContract({
          instance: userAccountInstance,
          artifact: obsidionAccountArtifact,
        })
        console.log("User's ObsidionAccount registered on admin PXE")

        console.log("All contracts registered on admin PXE!")
      },
      TIMEOUT,
    )

    it(
      "imports user notes on admin PXE",
      async () => {
        console.log("\n=== Importing notes on Admin PXE ===")

        // Import is_initialized note
        await adminWallet.pxe.addNoteFromBackup(isInitializedNote, userAccount.getAddress())
        console.log("is_initialized note imported")

        // Import enabled_modules note
        await adminWallet.pxe.addNoteFromBackup(enabledModuleNote, userAccount.getAddress())
        console.log("enabled_modules note imported")

        console.log("Notes imported successfully!")
      },
      TIMEOUT,
    )
  })

  describe("Cross-PXE Auto Shield Execution", () => {
    it(
      "admin executes auto-shield from admin PXE",
      async () => {
        console.log("\n=== Admin executing auto-shield from Admin PXE ===")
        console.log("  user account:", userAccount.getAddress().toString())
        console.log("  token:", tokenContract.address.toString())
        console.log("  amount:", SHIELD_AMOUNT.toString())

        // Get AutoShielder contract instance on admin's wallet
        const autoShielderArtifact = await ContractService.getInstance().getArtifactForContract(
          DEFAULT_CONTRACTS.autoShielder,
        )

        if (!autoShielderInstance) {
          throw new Error("AutoShielder instance is undefined")
        }
        const autoShielderOnAdmin = AutoShielderContract.at(
          autoShielderInstance.address,
          autoShielderArtifact,
          adminWallet,
        )
        // Execute auto-shield from admin's PXE
        const executeMethod = autoShielderOnAdmin.methods.execute_auto_shield(
          userAccount.getAddress(),
          tokenContract.address,
          SHIELD_AMOUNT,
        )

        // Profile the execution if enabled
        if (shouldProfile()) {
          await profile(executeMethod, adminDeployOptions)
        }

        console.log("Sending execute_auto_shield transaction from admin PXE...")
        const tx = await executeMethod.send(adminDeployOptions).wait()

        console.log("Execute tx status:", tx.status)
        console.log("Execute tx hash:", tx.txHash.toString())
        expect(tx.status).toBe(TxStatus.SUCCESS)

        console.log("=== Auto-shield executed successfully from Admin PXE! ===")
      },
      LONG_TIMEOUT,
    )
  })

  describe("Verification on User PXE", () => {
    it(
      "user verifies balances on user PXE",
      async () => {
        console.log("\n=== Verifying balances on User PXE ===")

        const tokenArtifact = await getTokenArtifact()
        const tokenAsUser = TokenContract.at(tokenContract.address, tokenArtifact, userWallet)

        // User's public balance should have decreased
        const userPublicBalance = await tokenAsUser.methods
          .balance_of_public(userAccount.getAddress())
          .simulate({ from: userAccount.getAddress() })
        console.log("User public balance after:", userPublicBalance.toString())
        expect(userPublicBalance).toBe(INITIAL_PUBLIC_BALANCE - SHIELD_AMOUNT)

        // User's private balance should have increased
        const userPrivateBalance = await tokenAsUser.methods
          .balance_of_private(userAccount.getAddress())
          .simulate({ from: userAccount.getAddress() })
        console.log("User private balance after:", userPrivateBalance.toString())
        expect(userPrivateBalance).toBe(SHIELD_AMOUNT)

        console.log("=== Two-PXE AutoShield Test PASSED! ===")
      },
      TIMEOUT,
    )
  })

  // Cleanup
  afterAll(async () => {
    console.log("\n=== Cleanup ===")
    if (userWallet) {
      await userWallet.stop()
      console.log("User PXE stopped")
    }
    if (adminWallet) {
      await adminWallet.stop()
      console.log("Admin PXE stopped")
    }
  })
})
