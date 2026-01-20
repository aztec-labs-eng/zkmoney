/**
 * Auto-Shield Server Test
 *
 * Tests the AutoShielder flow using the AutoShielderAdminService
 * running as a backend HTTP server.
 *
 * This test simulates:
 * 1. User sets up auto-shield on their PXE
 * 2. User exports notes and contract instances
 * 3. User sends request to admin server via HTTP
 * 4. Server processes auto-shield request
 * 5. User verifies balances
 *
 * SETUP:
 *   1. Start the backend server:
 *      cd packages/backend/auto-shielder && bun run app
 *   2. Run the test:
 *      pnpm test test/auto-shield/auto-shield-server.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { ContractInstanceWithAddress, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { TxStatus } from "@aztec/stdlib/tx"
import { NoteDao } from "@aztec/stdlib/note"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"

import {
  ObsidionAccount,
  ObsidionAuthenticatorInterface,
  ObsidionWalletTest,
} from "../../src/obsidion/index.js"
import { sendEmptyTx, TokenContract } from "../../src/index.js"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../../src/services/modules/EcdsaK256AuthenticatorService.js"
import { AutoShielderService } from "../../src/services/modules/AutoShielderService.js"
import {
  AutoShielderAdminService,
  AutoShieldRequest,
  AutoShieldResponse,
} from "../../src/services/modules/AutoShielderAdminService.js"
import { EcdsaK256ModuleContract } from "../../src/artifacts/index.js"
import { AUTH_TYPE } from "../../src/utils/types.js"
import {
  TIMEOUT,
  setupTest,
  deployToken,
  getTokenArtifact,
  TestSetupResult,
} from "../utils/index.js"
import { deployEcdsaAuthenticatorContract, createAuthenticator } from "../account/utils.js"

const LONG_TIMEOUT = 300_000 // 5 minutes
const SERVER_PORT = process.env.AUTO_SHIELD_SERVER_PORT ?? 3456
const SERVER_URL = `http://localhost:${SERVER_PORT}`

// Test amounts
const INITIAL_PUBLIC_BALANCE = BigInt(1000e18)
const SHIELD_AMOUNT = BigInt(100e18)

// Storage slot constants from ObsidionAccount contract
const ENABLED_MODULES_SLOT = new Fr(1n)
const IS_INITIALIZED_SLOT = new Fr(2n)

/**
 * Compute the storage slot for a map entry.
 */
async function computeMapSlot(baseSlot: Fr, key: Fr): Promise<Fr> {
  return await poseidon2Hash([baseSlot.toBigInt(), key.toBigInt()])
}

/**
 * Check if server is available (responding to requests).
 * Server will be "initializing" until module is registered.
 */
async function checkServerReady(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER_URL}/health`)
    if (response.ok) {
      const data = await response.json()
      // Accept both "initializing" and "ready" - module will be registered later in test
      return data.status === "ready" || data.status === "initializing"
    }
  } catch {
    // Server not available
  }
  return false
}

/**
 * Wait for server to be available (with retries).
 */
async function waitForServer(maxAttempts = 10, delayMs = 2000): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    if (await checkServerReady()) {
      console.log("Server is available!")
      return true
    }
    console.log(`Waiting for server... (attempt ${i + 1}/${maxAttempts})`)
    await new Promise((resolve) => setTimeout(resolve, delayMs))
  }
  return false
}

/**
 * Register module with server.
 */
async function registerModuleWithServer(
  moduleAddress: string,
): Promise<{ success: boolean; error?: string }> {
  const response = await fetch(`${SERVER_URL}/register-module`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      moduleAddress,
    }),
  })

  return (await response.json()) as { success: boolean; error?: string }
}

/**
 * Send auto-shield request to server.
 */
async function sendAutoShieldRequest(request: AutoShieldRequest): Promise<AutoShieldResponse> {
  const response = await fetch(`${SERVER_URL}/auto-shield`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  })

  return (await response.json()) as AutoShieldResponse
}

describe("Auto-Shield Server Test", () => {
  // User's PXE context
  let userSetup: TestSetupResult
  let userWallet: ObsidionWalletTest
  let userAccount: ObsidionAccount
  let userEcdsaService: EcdsaK256AuthenticatorService
  let userEcdsaContract: EcdsaK256ModuleContract
  let userAuthenticator: ObsidionAuthenticatorInterface
  let userSponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let userDeployer: AccountWithSecretKey
  let userDeployerOptions: SendInteractionOptions

  // Shared contracts
  let tokenContract: TokenContract
  let autoShielderService: AutoShielderService

  // Contract instances
  let tokenInstance: ContractInstanceWithAddress | undefined
  let autoShielderInstance: ContractInstanceWithAddress | undefined
  let userAccountInstance: ContractInstanceWithAddress | undefined

  // Notes for transfer
  let isInitializedNote: NoteDao
  let enabledModuleNote: NoteDao

  beforeAll(async () => {
    console.log("\n=== Checking Auto-Shield Server ===")
    console.log(`Server URL: ${SERVER_URL}`)

    // Check if server is running
    const isReady = await waitForServer()
    if (!isReady) {
      throw new Error(
        `Auto-Shield Server not running at ${SERVER_URL}.\n` +
          `Please start it first:\n` +
          `  cd packages/backend/auto-shielder && bun run app`,
      )
    }
  }, LONG_TIMEOUT)

  afterAll(async () => {
    console.log("\n=== Cleanup ===")

    // Stop user wallet
    if (userWallet) {
      await userWallet.stop()
      console.log("User PXE stopped")
    }
  })

  describe("User PXE Setup", () => {
    it(
      "sets up user PXE and creates account",
      async () => {
        console.log("\n=== Setting up User PXE ===")

        userSetup = await setupTest()
        userWallet = userSetup.wallet
        userDeployer = userSetup.accounts[0]
        userSponsoredFeePaymentMethod = userSetup.sponsoredFeePaymentMethod
        userDeployerOptions = {
          from: userDeployer.getAddress(),
          fee: { paymentMethod: userSponsoredFeePaymentMethod },
        }

        // Setup ECDSA authenticator
        userEcdsaService = createEcdsaK256AuthenticatorService(userWallet, userDeployer)
        userWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, userEcdsaService)

        console.log("Deploying ECDSA authenticator...")
        userEcdsaContract = await deployEcdsaAuthenticatorContract(userEcdsaService)
        console.log("ECDSA authenticator:", userEcdsaContract.address.toString())

        // Create authenticator and account
        userAuthenticator = await createAuthenticator(userEcdsaService)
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
        const tokenResult = await deployToken(
          userWallet,
          userDeployer.getAddress(),
          userAccount.getAddress(),
          0n,
          undefined,
          "TestToken",
          "TT",
          18n,
          userDeployerOptions,
        )
        tokenContract = tokenResult.contract as TokenContract
        tokenInstance = tokenResult.instance
        console.log("Token deployed at:", tokenContract.address.toString())

        // Mint tokens to user's PUBLIC balance
        console.log("Minting tokens to user's public balance...")
        await tokenContract.methods
          .mint_to_public(userAccount.getAddress(), INITIAL_PUBLIC_BALANCE)
          .send(userDeployerOptions)
          .wait()

        // Verify public balance
        const publicBalance = await tokenContract.methods
          .balance_of_public(userAccount.getAddress())
          .simulate({ from: userAccount.getAddress() })
        console.log("User public balance:", publicBalance.toString())
        expect(publicBalance).toBe(INITIAL_PUBLIC_BALANCE)

        // Deploy AutoShielder
        console.log("Deploying AutoShielder...")
        autoShielderService = new AutoShielderService(userWallet, userDeployer)
        const autoShielderContract = await autoShielderService.deployModule(
          userDeployer.getAddress(),
        )
        autoShielderInstance = await userWallet.pxe.getContractInstance(
          autoShielderContract.address,
        )
        console.log("AutoShielder deployed at:", autoShielderContract.address.toString())

        // Register module with server
        console.log("\nRegistering module with server...")
        const registerResult = await registerModuleWithServer(
          autoShielderContract.address.toString(),
        )
        console.log("Module registration result:", registerResult)
        expect(registerResult.success).toBe(true)
      },
      LONG_TIMEOUT,
    )

    it(
      "user installs auto-shield for token",
      async () => {
        console.log("\n=== User installing auto-shield ===")

        const setupPayload = await autoShielderService.buildSetupPayload(
          userAccount,
          tokenContract.address,
        )

        expect(setupPayload).toBeDefined()
        if (!setupPayload) throw new Error("Setup payload is undefined")

        const tx = await userAccount.sendTxWithFee(setupPayload, userSponsoredFeePaymentMethod)
        expect(tx.status).toBe(TxStatus.SUCCESS)
        console.log("Setup transaction hash:", tx.txHash.toString())

        // Get user account instance after deployment
        userAccountInstance = await userWallet.pxe.getContractInstance(userAccount.getAddress())
        console.log("User account instance:", userAccountInstance?.address.toString())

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
        console.log("\n=== Exporting notes ===")

        // Get is_initialized note
        const isInitializedNotes = await userWallet.getNotes({
          contractAddress: userAccount.getAddress(),
          storageSlot: IS_INITIALIZED_SLOT,
        })
        expect(isInitializedNotes.length).toBeGreaterThan(0)
        isInitializedNote = isInitializedNotes[0]
        console.log("is_initialized note index:", isInitializedNote.index.toString())

        // Get enabled_modules note
        const moduleAddress = await autoShielderService.getContractAddress()
        const enabledModulesSlot = await computeMapSlot(
          ENABLED_MODULES_SLOT,
          moduleAddress.toField(),
        )

        const enabledModulesNotes = await userWallet.getNotes({
          contractAddress: userAccount.getAddress(),
          storageSlot: enabledModulesSlot,
        })
        expect(enabledModulesNotes.length).toBeGreaterThan(0)
        enabledModuleNote = enabledModulesNotes[0]
        console.log("enabled_modules note index:", enabledModuleNote.index.toString())

        console.log("Notes exported successfully!")
      },
      TIMEOUT,
    )
  })

  describe("Auto-Shield via HTTP Server", () => {
    it(
      "sends auto-shield request to server",
      async () => {
        console.log("\n=== Sending Auto-Shield Request to Server ===")

        if (!tokenInstance || !autoShielderInstance || !userAccountInstance) {
          throw new Error("Contract instances not available")
        }

        // Build the request
        const request: AutoShieldRequest = {
          userAddress: userAccount.getAddress().toString(),
          tokenAddress: tokenContract.address.toString(),
          moduleAddress: (await autoShielderService.getContractAddress()).toString(),
          amount: SHIELD_AMOUNT.toString(),
          isInitializedNote: AutoShielderAdminService.serializeNoteDao(isInitializedNote),
          enabledModuleNote: AutoShielderAdminService.serializeNoteDao(enabledModuleNote),
          userAccountInstance:
            AutoShielderAdminService.serializeContractInstance(userAccountInstance),
          tokenInstance: AutoShielderAdminService.serializeContractInstance(tokenInstance),
          autoShielderInstance:
            AutoShielderAdminService.serializeContractInstance(autoShielderInstance),
        }

        console.log("Request payload:")
        console.log("  User:", request.userAddress)
        console.log("  Token:", request.tokenAddress)
        console.log("  Amount:", request.amount)
        console.log("  Payload size:", JSON.stringify(request).length, "bytes")

        // Send request to server
        console.log("\nSending request to server...")
        const response = await sendAutoShieldRequest(request)

        console.log("\nServer response:", response)
        expect(response.success).toBe(true)
        expect(response.txHash).toBeDefined()
        console.log("=== Auto-shield executed successfully via server! ===")
      },
      LONG_TIMEOUT,
    )
  })

  describe("Verification on User PXE", () => {
    it(
      "user verifies balances",
      async () => {
        console.log("\n=== Verifying balances ===")

        const tokenArtifact = await getTokenArtifact()
        const tokenAsUser = TokenContract.at(tokenContract.address, tokenArtifact, userWallet)

        // Public balance should have decreased
        const userPublicBalance = await tokenAsUser.methods
          .balance_of_public(userAccount.getAddress())
          .simulate({ from: userAccount.getAddress() })
        console.log("User public balance after:", userPublicBalance.toString())
        expect(userPublicBalance).toBe(INITIAL_PUBLIC_BALANCE - SHIELD_AMOUNT)

        // Private balance should have increased
        const userPrivateBalance = await tokenAsUser.methods
          .balance_of_private(userAccount.getAddress())
          .simulate({ from: userAccount.getAddress() })
        console.log("User private balance after:", userPrivateBalance.toString())
        expect(userPrivateBalance).toBe(SHIELD_AMOUNT)

        console.log("=== Auto-Shield Server Test PASSED! ===")
      },
      TIMEOUT,
    )
  })
})
