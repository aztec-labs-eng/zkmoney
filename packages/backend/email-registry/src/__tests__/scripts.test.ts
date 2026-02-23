import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { type AztecNode } from "@aztec/aztec.js/node"
import {
  ObsidionWalletTest,
  ObsidionWallet,
} from "../../../../aztec-contracts/src/obsidion/index.js"
import { EmailRegistryServer } from "../services/EmailRegistryServer.js"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { processAud } from "../../../../aztec-contracts/src/email/utils.js"
import { placeholder } from "../scripts/placeholder.js"
import type { ContractService } from "../../../../aztec-contracts/src/services/contractService/ContractService.js"
import { JWKSyncService } from "../services/JWKSyncService.js"

// Test configuration
const GOOGLE_CLIENT_ID = "test-client-id.apps.googleusercontent.com"
const BACKEND_URL = "http://localhost:5010/email"
const NETWORK_ID = "1".repeat(77)

describe("Email Registry Scripts", () => {
  let node: AztecNode
  let wallet: ObsidionWalletTest
  let adminAccount: AccountWithSecretKey
  let emailRegistryServer: EmailRegistryServer
  let contractService: ContractService
  let jwkSyncService: JWKSyncService

  beforeAll(async () => {
    // Setup Aztec node and wallet
    const {
      wallet: walletTest,
      adminAccount: account,
      contractService: contractServiceTest,
    } = await placeholder()
    wallet = walletTest as unknown as ObsidionWalletTest
    adminAccount = account
    contractService = contractServiceTest as unknown as ContractService

    // Initialize EmailRegistryServer
    emailRegistryServer = new EmailRegistryServer(
      wallet as unknown as ObsidionWallet,
      adminAccount,
      NETWORK_ID,
      contractService,
    )

    jwkSyncService = new JWKSyncService(emailRegistryServer)
  }, 120000)

  afterAll(async () => {
    // Cleanup if needed
  })

  describe("Deploy Script Operations", () => {
    it("should deploy and initialize email registry contract", async () => {
      // This tests the deploy.ts script functionality
      const contract = await emailRegistryServer.deployEmailRegistryAndInitialize(GOOGLE_CLIENT_ID)

      expect(contract).toBeDefined()
      expect(contract.address).toBeDefined()
      expect(emailRegistryServer.emailRegistryAddress).toEqual(contract.address)

      // Verify the contract is properly initialized by checking if the AUD is allowed
      const emailRegistry = await emailRegistryServer.getEmailRegistry()
      const audHash = processAud(GOOGLE_CLIENT_ID)
      const isAudAllowed = await emailRegistry.methods
        .is_aud_allowed(audHash)
        .simulate({ from: adminAccount.getAddress() })

      expect(isAudAllowed).toBe(true)
    }, 180000)
  })

  describe("AUD Management Script Operations", () => {
    beforeAll(async () => {
      // Ensure we have a deployed contract
      if (!emailRegistryServer.emailRegistryAddress) {
        await emailRegistryServer.deployEmailRegistryAndInitialize(GOOGLE_CLIENT_ID)
      }
    }, 120000)

    it("should add an AUD to the contract (update_aud.ts)", async () => {
      const testAud = "test-aud.apps.googleusercontent.com"

      await emailRegistryServer.addAudToContract(testAud)

      // Verify the AUD was added
      const emailRegistry = await emailRegistryServer.getEmailRegistry()
      const audHash = processAud(testAud)
      const isAudAllowed = await emailRegistry.methods
        .is_aud_allowed(audHash)
        .simulate({ from: adminAccount.getAddress() })

      expect(isAudAllowed).toBe(true)
    }, 120000)

    it("should remove an AUD from the contract (remove_aud.ts)", async () => {
      const testAud = "test-aud-to-remove.apps.googleusercontent.com"

      // First add the AUD
      await emailRegistryServer.addAudToContract(testAud)

      // Verify it was added
      const emailRegistry = await emailRegistryServer.getEmailRegistry()
      const audHash = processAud(testAud)
      let isAudAllowed = await emailRegistry.methods
        .is_aud_allowed(audHash)
        .simulate({ from: adminAccount.getAddress() })
      expect(isAudAllowed).toBe(true)

      // Now remove it
      await emailRegistryServer.removeAudFromContract(testAud)

      // Verify it was removed
      isAudAllowed = await emailRegistry.methods
        .is_aud_allowed(audHash)
        .simulate({ from: adminAccount.getAddress() })
      expect(isAudAllowed).toBe(false)
    }, 120000)
  })

  describe("JWK Management Script Operations", () => {
    beforeAll(async () => {
      // Ensure we have a deployed contract
      if (!emailRegistryServer.emailRegistryAddress) {
        await emailRegistryServer.deployEmailRegistryAndInitialize(GOOGLE_CLIENT_ID)
      }
    }, 120000)

    it("should update JWK IDs from Google public keys (update_jwk.ts)", async () => {
      // Fetch current Google public keys
      const googleKeys = await jwkSyncService.fetchGooglePublicKeys(false)
      expect(googleKeys.length).toBeGreaterThan(0)

      // Update the contract with current keys
      await jwkSyncService.syncJwkKeys()

      // Verify at least one key is valid in the contract
      const isValid = await emailRegistryServer.simulatePublicIsValidJwk(BigInt(googleKeys[0]))
      expect(isValid).toBe(true)
    }, 180000)

    it("should remove a specific JWK ID from the contract (remove_jwk.ts)", async () => {
      // First, add a test JWK
      const testJwkId = Fr.fromString("123456789")
      const emailRegistry = await emailRegistryServer.getEmailRegistry()

      const addTx = emailRegistry
        .withWallet(wallet as unknown as ObsidionWallet)
        .methods.add_jwk(testJwkId)
        .send({ from: adminAccount.getAddress() })

      await addTx.wait({ timeout: 120000 })

      // Verify it was added
      let isValid = await emailRegistryServer.simulatePublicIsValidJwk(BigInt(testJwkId.toString()))
      expect(isValid).toBe(true)

      // Now remove it (simulating the remove_jwk.ts script)
      const removeTx = emailRegistry
        .withWallet(wallet as unknown as ObsidionWallet)
        .methods.remove_jwk(testJwkId)
        .send({ from: adminAccount.getAddress() })

      await removeTx.wait({ timeout: 120000 })

      // Verify it was removed
      isValid = await emailRegistryServer.simulatePublicIsValidJwk(BigInt(testJwkId.toString()))
      expect(isValid).toBe(false)
    }, 180000)
  })
})
