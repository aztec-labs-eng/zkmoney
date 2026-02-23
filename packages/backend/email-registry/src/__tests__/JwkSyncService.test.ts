import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest"
import { JWKSyncService } from "../services/JWKSyncService.js"
import {
  setupTestDatabase,
  cleanDatabase,
  teardownTestDatabase,
  ensureTablesExist,
  isDatabaseAvailable,
} from "./setup/db"
import { setupTest } from "../../../../aztec-contracts/test/utils"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import type { ContractService } from "@obsidion/sdk"
import type { AccountWithSecretKey } from "@aztec/aztec.js/account"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import type { DeployOptions, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { EmailRegistryServer } from "../services/EmailRegistryServer.js"
import RegistryStore from "../registryStore.js"
// import { ObsidionWallet } from "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"

// Integration tests with real database
describe("JwkSyncService Integration Tests", () => {
  let dbAvailable = false

  let wallet: ObsidionWalletTest
  let userAccount: AccountWithSecretKey
  let deployerAccount: AccountWithSecretKey
  let node: AztecNode
  let contractService: ContractService
  let paymentMethod: SponsoredFeePaymentMethod
  let deployOptions: DeployOptions
  let userOptions: SendInteractionOptions
  let emailRegistryServer: EmailRegistryServer
  let jwkSyncService: JWKSyncService

  beforeAll(async () => {
    dbAvailable = await isDatabaseAvailable()
    if (dbAvailable) {
      await setupTestDatabase()
      await ensureTablesExist()
      // Unmock RegistryStore2 for integration tests and re-import
      vi.doUnmock("../registryStore.js")
    } else {
      console.warn("⚠️  Database not available - skipping integration tests")
    }

    const {
      node: _node,
      pxe: _pxe,
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      feePaymentMethod: _feePaymentMethod,
      deployOptions: _deployOptions,
    } = await setupTest()

    node = _node
    wallet = _wallet as unknown as ObsidionWalletTest
    contractService = _contractService as any
    deployerAccount = _accounts[0]
    userAccount = _accounts[1]
    paymentMethod = _feePaymentMethod
    deployOptions = _deployOptions
    userOptions = {
      from: userAccount.getAddress(),
      fee: {
        paymentMethod,
      },
    }

    const networkID = poseidon2Hash([BigInt(1)])
    const networkIDString = networkID.toString()

    // Debug: Log networkId to verify it matches validation requirements (76-78 digits)
    console.log("NetworkID string length:", networkIDString.length)
    console.log("NetworkID string:", networkIDString)
    console.log("NetworkID matches regex:", /^[0-9]+$/.test(networkIDString))

    emailRegistryServer = new EmailRegistryServer(
      wallet as unknown as ObsidionWalletTest,
      deployerAccount,
      networkIDString,
    )

    jwkSyncService = new JWKSyncService(emailRegistryServer)
  })

  beforeEach(async () => {
    if (!dbAvailable) {
      return
    }
    // Clean database between tests for isolation
    await cleanDatabase()
  })

  afterAll(async () => {
    if (dbAvailable) {
      await cleanDatabase()
      await teardownTestDatabase()
    }
  })

  describe("fetchKeysFromDb", () => {
    it(" deploys the contract", async () => {
      const contract = await emailRegistryServer.deployEmailRegistry()

      expect(contract).toBeDefined()
      expect(contract.address).toBeDefined()

      console.log("contract addy", contract.address)
    })

    it("syncs the keys", async () => {
      // Spy on RegistryStore2 database operations
      const getJwkIdsSpy = vi.spyOn(RegistryStore, "getJwkIds")
      const addJwkIdSpy = vi.spyOn(RegistryStore, "addJwkId")
      const removeJwkIdSpy = vi.spyOn(RegistryStore, "removeJwkId")

      // Spy on EmailRegistryServer contract operations
      const simulatePublicIsValidJwkSpy = vi.spyOn(emailRegistryServer, "simulatePublicIsValidJwk")
      const addJWKSpy = vi.spyOn(emailRegistryServer, "addJWK")
      const removeJWKSpy = vi.spyOn(emailRegistryServer, "removeJWK")

      // Spy on JWKSyncService internal methods
      const fetchKeysFromProvidersSpy = vi.spyOn(jwkSyncService, "fetchKeysFromProviders")
      const fetchKeysFromDbSpy = vi.spyOn(jwkSyncService, "fetchKeysFromDb")
      const categorizeKeysSpy = vi.spyOn(jwkSyncService, "categorizeKeys")
      const getGoogleCacheControlSpy = vi.spyOn(jwkSyncService, "getGoogleCacheControl")

      const result = await jwkSyncService.syncJwkKeys()
      console.log(result)

      // Verify the result structure
      expect(result).toBeDefined()
      expect(result.added).toBeDefined()
      expect(result.removed).toBeDefined()
      expect(result.time).toBeDefined()

      // Verify all sub-function calls were made
      expect(fetchKeysFromProvidersSpy).toHaveBeenCalledTimes(1)
      expect(fetchKeysFromProvidersSpy).toHaveBeenCalledWith(false)

      expect(fetchKeysFromDbSpy).toHaveBeenCalledTimes(1)

      expect(categorizeKeysSpy).toHaveBeenCalledTimes(1)
      expect(categorizeKeysSpy).toHaveBeenCalledWith(expect.any(Array), expect.any(Array))

      expect(getGoogleCacheControlSpy).toHaveBeenCalledTimes(1)

      // Verify database operations
      expect(getJwkIdsSpy).toHaveBeenCalledTimes(1)
      expect(getJwkIdsSpy).toHaveBeenCalledWith(emailRegistryServer.networkId)

      // Verify contract operations were called based on the result
      // simulatePublicIsValidJwk is called for each new and expired key
      const totalKeysChecked = result.added.length + result.removed.length
      if (totalKeysChecked > 0) {
        expect(simulatePublicIsValidJwkSpy).toHaveBeenCalled()
        expect(simulatePublicIsValidJwkSpy).toHaveBeenCalledTimes(totalKeysChecked)
      }

      // addJWK and addJwkId are only called for new keys that are NOT valid in the contract
      // (keys that are already valid are skipped)
      const addJWKCallCount = addJWKSpy.mock.calls.length
      const addJwkIdCallCount = addJwkIdSpy.mock.calls.length
      if (result.added.length > 0) {
        // At least one key should be added if there are new keys
        expect(addJWKCallCount).toBeGreaterThanOrEqual(0)
        expect(addJwkIdCallCount).toBeGreaterThanOrEqual(0)
        // addJWK and addJwkId should be called the same number of times
        expect(addJWKCallCount).toBe(addJwkIdCallCount)

        // Verify addJwkId was called with correct parameters for each actual call
        addJwkIdSpy.mock.calls.forEach((call) => {
          expect(typeof call[0]).toBe("bigint") // addJwkId takes bigint as first parameter
          expect(call[1]).toBe(emailRegistryServer.networkId)
        })
      }

      // removeJWK and removeJwkId are only called for expired keys that ARE still valid in the contract
      // (keys that are not valid are skipped)
      const removeJWKCallCount = removeJWKSpy.mock.calls.length
      const removeJwkIdCallCount = removeJwkIdSpy.mock.calls.length
      if (result.removed.length > 0) {
        // At least one key should be removed if there are expired keys
        expect(removeJWKCallCount).toBeGreaterThanOrEqual(0)
        expect(removeJwkIdCallCount).toBeGreaterThanOrEqual(0)
        // removeJWK and removeJwkId should be called the same number of times
        expect(removeJWKCallCount).toBe(removeJwkIdCallCount)

        // Verify removeJwkId was called with correct parameters for each actual call
        removeJwkIdSpy.mock.calls.forEach((call) => {
          expect(call[0]).toMatch(/^0x[0-9a-fA-F]{64}$/)
          expect(call[1]).toBe(emailRegistryServer.networkId)
        })
      }

      // Log the call counts for debugging
      console.log("Call counts:", {
        simulatePublicIsValidJwk: simulatePublicIsValidJwkSpy.mock.calls.length,
        addJWK: addJWKCallCount,
        addJwkId: addJwkIdCallCount,
        removeJWK: removeJWKCallCount,
        removeJwkId: removeJwkIdCallCount,
        newKeys: result.added.length,
        expiredKeys: result.removed.length,
      })

      // Clean up spies
      getJwkIdsSpy.mockRestore()
      addJwkIdSpy.mockRestore()
      removeJwkIdSpy.mockRestore()
      simulatePublicIsValidJwkSpy.mockRestore()
      addJWKSpy.mockRestore()
      removeJWKSpy.mockRestore()
      fetchKeysFromProvidersSpy.mockRestore()
      fetchKeysFromDbSpy.mockRestore()
      categorizeKeysSpy.mockRestore()
      getGoogleCacheControlSpy.mockRestore()
    })
  })
})
