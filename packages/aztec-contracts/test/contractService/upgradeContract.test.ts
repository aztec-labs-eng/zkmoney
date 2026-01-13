//test to make account, simulate the load of the pxe

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { createPXE, PXE } from "@aztec/pxe/server"
import { getPXEConfig } from "@aztec/pxe/config"
import { makeFetch } from "@aztec/foundation/json-rpc/client"
import { PublicKeys } from "@aztec/stdlib/keys"
import { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import {
  ContractService,
  TESTNET_TIMEOUT,
  NodeContractServiceStorage,
  ObsidionWalletTest,
} from "../../src"
import { BaseWallet } from "@aztec/wallet-sdk/base-wallet"
import { setupTest } from "../utils/helper"
import { BaseAccount } from "@aztec/aztec.js/account"

// Reason for this test is to make a function in the contract service that can be called
// before each transaction to ensure that the classID for the contract we are using is correct.

// If it is not correct, this means that we have the incorrect artifact and we will need to fetch this from
// the artifact registry.

const ADDRESS_REGISTRY_URL = "http://localhost:8081"

//TODO: Need to mock an instance when the upgrade occurs and the current and original
// class IDs are different.

// Mock class IDs for testing
// const MOCK_CLASS_IDS = {
//   obsidionDeployerFPC: AztecAddress.random(),
//   webauthnModule: AztecAddress.random(),
//   devModule: AztecAddress.random(),
//   emailRegistry: AztecAddress.random(),
//   identityRegistry: AztecAddress.random(),
//   WETH: AztecAddress.random(),
//   DAI: AztecAddress.random(),
//   USDC: AztecAddress.random(),
//   tokenDripper: AztecAddress.random(),
// }

// Create a mock contract instance
function createMockContractInstance(
  address: AztecAddress,
  classId: Fr,
  newClassId?: Fr,
): ContractInstanceWithAddress {
  return {
    version: 1,
    salt: new Fr(123n),
    deployer: AztecAddress.ZERO,
    currentContractClassId: newClassId ?? classId,
    originalContractClassId: classId,
    initializationHash: new Fr(456n),
    publicKeys: PublicKeys.default(),
    address,
  }
}

// Create a mock artifact for testing
function createMockArtifact() {
  return {
    name: "MockContract",
    functions: [],
    events: [],
    fileMap: {},
  }
}

describe("Contract Service Upgrade", () => {
  console.time("ContractServiceTests")
  let contractService: ContractService
  let pxe: PXE
  let node: AztecNode
  let storage: NodeContractServiceStorage
  let mockGetContract: ReturnType<typeof vi.fn>
  let account: BaseAccount
  let wallet: ObsidionWalletTest

  const TESTNET_NODE_URL = "https://aztec-testnet-fullnode.zkv.xyz"
  const NETWORK_TYPE = "testnet"

  const customFetch = makeFetch([1, 1, 1, 2, 4, 8], false)

  beforeAll(async () => {
    // Reset the singleton to ensure clean state
    ContractService.resetInstance()

    // Create a real node client but we'll mock getContract
    node = createAztecNodeClient(TESTNET_NODE_URL, {}, customFetch)

    // Create a mock for getContract that returns mock instances
    mockGetContract = vi.fn().mockImplementation(async (address: AztecAddress) => {
      // Return a mock contract instance with a classId derived from the address
      const classId = Fr.random()
      return createMockContractInstance(address, classId)
    })

    // Replace the node's getContract method with our mock
    node.getContract = mockGetContract

    const pxeConfig = getPXEConfig()
    pxeConfig.proverEnabled = false
    pxe = await createPXE(node, pxeConfig)

    storage = new NodeContractServiceStorage("0.4.0", NETWORK_TYPE)
    contractService = ContractService.getInstance(
      storage,
      node,
      pxe,
      NETWORK_TYPE,
      undefined,
      ADDRESS_REGISTRY_URL,
    )

    wallet = await ObsidionWalletTest.create(node)
  }, TESTNET_TIMEOUT)

  afterAll(async () => {
    // Reset the singleton after tests
    ContractService.resetInstance()
    console.timeEnd("ContractServiceTests")
  })

  beforeEach(() => {
    // Reset mock call history before each test
    mockGetContract.mockClear()
  })

  describe("ClassID Caching", () => {
    it(
      "should cache classIDs when fetching addresses from registry",
      async () => {
        // Clear storage to start fresh
        await storage.clearAll()

        // Fetch addresses from registry (this should also cache classIDs)
        await contractService.fetchAddressesForRegistry()

        // Check that classIDs are cached for contracts that have addresses
        const classIdCache = await storage.getContractClassIdCache()

        // We should have at least some classIDs cached
        expect(classIdCache.size).toBeGreaterThan(0)

        // Check a specific contract has a classID cached
        const obsidionDeployerFPCClassId = await storage.getContractClassId("obsidionDeployerFPC")
        expect(obsidionDeployerFPCClassId).toBeDefined()
        expect(obsidionDeployerFPCClassId).toBeInstanceOf(Fr)

        // Verify that getContract was called for each contract with an address
        expect(mockGetContract).toHaveBeenCalled()
      },
      TESTNET_TIMEOUT,
    )

    it(
      "should return the cached classID for a contract",
      async () => {
        // Ensure we have data loaded
        await contractService.fetchAddressesForRegistry()

        // Get the classID for a known contract
        const classId1 = await storage.getContractClassId("obsidionDeployerFPC")
        const classId2 = await storage.getContractClassId("obsidionDeployerFPC")

        // Both calls should return the same value
        expect(classId1).toBeDefined()
        expect(classId2).toBeDefined()
        expect(classId1!.equals(classId2!)).toBe(true)
      },
      TESTNET_TIMEOUT,
    )
  })

  describe("Upgrade Detection", () => {
    it(
      "should properly cache classIDs for multiple contracts",
      async () => {
        // Load contracts first
        await contractService.fetchAddressesForRegistry()

        // Get classIDs for multiple contracts
        const obsidionClassId = await storage.getContractClassId("obsidionDeployerFPC")
        const webauthnClassId = await storage.getContractClassId("webauthnModule")

        expect(obsidionClassId).toBeDefined()
        expect(webauthnClassId).toBeDefined()

        // Both classIDs should be properly cached
        expect(obsidionClassId).toBeInstanceOf(Fr)
        expect(webauthnClassId).toBeInstanceOf(Fr)
      },
      TESTNET_TIMEOUT,
    )
  })

  describe("Storage Operations", () => {
    it(
      "should clear classID when removing a contract",
      async () => {
        // Load contracts
        await contractService.fetchAddressesForRegistry()

        // Verify classID exists
        const classIdBefore = await storage.getContractClassId("obsidionDeployerFPC")
        expect(classIdBefore).toBeDefined()

        // Remove the contract
        await storage.removeContract("obsidionDeployerFPC")

        // ClassID should be cleared
        const classIdAfter = await storage.getContractClassId("obsidionDeployerFPC")
        expect(classIdAfter).toBeNull()

        // Reload to restore state for other tests
        await contractService.fetchAddressesForRegistry()
      },
      TESTNET_TIMEOUT,
    )

    it(
      "should clear all classIDs when calling clearAll",
      async () => {
        // Load contracts
        await contractService.fetchAddressesForRegistry()

        // Verify we have some classIDs cached
        const cacheSize = (await storage.getContractClassIdCache()).size
        expect(cacheSize).toBeGreaterThan(0)

        // Clear all
        await storage.clearAll()

        // All classIDs should be cleared
        const cacheSizeAfter = (await storage.getContractClassIdCache()).size
        expect(cacheSizeAfter).toBe(0)

        // Reload to restore state
        await contractService.fetchAddressesForRegistry()
      },
      TESTNET_TIMEOUT,
    )
  })

  describe("Mock Verification", () => {
    it("should have called node.getContract for contracts with addresses", async () => {
      // Clear and reload
      await storage.clearAll()
      mockGetContract.mockClear()

      await contractService.fetchAddressesForRegistry()

      // Verify that getContract was called
      console.log("getContract call count:", mockGetContract.mock.calls.length)
      expect(mockGetContract).toHaveBeenCalled()

      // Each contract with an address should have triggered a getContract call
      const addressMap = await storage.getContractAddressMap()
      console.log("Contracts with addresses:", addressMap.size)

      // The number of getContract calls should match the number of contracts with addresses
      expect(mockGetContract.mock.calls.length).toBe(addressMap.size)
    })

    it("should detect an upgrade when the classID changes and refresh cache", async () => {
      // Load contracts first
      await contractService.fetchAddressesForRegistry()

      // Get the current cached classID
      const originalClassId = await storage.getContractClassId("obsidionDeployerFPC")
      expect(originalClassId).toBeDefined()

      // Create spies on the registry methods
      const fetchAddressesSpy = vi.spyOn(contractService, "fetchAddressesForRegistry")
      const getArtifactSpy = vi
        .spyOn(contractService as any, "getArtifactByHash")
        .mockResolvedValue(createMockArtifact())

      // verify the contract - should return false because mock returns random classIds
      const verify = await (contractService as any).verifyContractClassId("obsidionDeployerFPC")
      expect(verify).toBe(false)

      // Call getContract which should trigger the upgrade flow
      // Since verify returned false, it should call refreshContractData
      // which calls fetchAddressesForRegistry to update the cache
      await contractService.getContract("obsidionDeployerFPC", wallet)

      // Verify that both address registry and artifact registry were called
      expect(fetchAddressesSpy).toHaveBeenCalled()
      expect(getArtifactSpy).toHaveBeenCalled()

      // Verify that the cache was updated after refresh
      const refreshedClassId = await storage.getContractClassId("obsidionDeployerFPC")
      expect(refreshedClassId).toBeDefined()
      // The refreshed classID should be different from the original (since mock returns random values)
      // but it should be a valid Fr instance
      expect(refreshedClassId).toBeInstanceOf(Fr)
    })

    it("should cache artifact hash when forced=false", async () => {
      // Create a test classId
      const testClassId = Fr.random()
      const mockArtifactHash = "0x192f9b0020dd672838dcbbf544a8a5f3808bc0863db31083a5cb446ba1c3c0be"

      // Mock node.getContractClass to return a contract class with an artifact hash
      const mockContractClass = {
        artifactHash: { toString: () => mockArtifactHash },
      }
      const getContractClassSpy = vi
        .spyOn(node, "getContractClass")
        .mockResolvedValue(mockContractClass as any)

      // First call - should fetch from node
      const hash1 = await (contractService as any).getArtifactHashByClassId(testClassId, false)
      expect(hash1).toBe(mockArtifactHash)
      expect(getContractClassSpy).toHaveBeenCalledTimes(1)

      // Second call with forced=false - should use cache, not call node again
      const hash2 = await (contractService as any).getArtifactHashByClassId(testClassId, false)
      expect(hash2).toBe(mockArtifactHash)
      expect(getContractClassSpy).toHaveBeenCalledTimes(1) // Still only 1 call

      getContractClassSpy.mockRestore()
    })

    it("should bypass cache when forced=true", async () => {
      // Create a test classId
      const testClassId = Fr.random()
      const mockArtifactHash1 = "0x192f9b0020dd672838dcbbf544a8a5f3808bc0863db31083a5cb446ba1c3c0be"
      const mockArtifactHash2 = "0x292f9b0020dd672838dcbbf544a8a5f3808bc0863db31083a5cb446ba1c3c0be"

      // Mock node.getContractClass
      const mockContractClass1 = {
        artifactHash: { toString: () => mockArtifactHash1 },
      }
      const mockContractClass2 = {
        artifactHash: { toString: () => mockArtifactHash2 },
      }
      const getContractClassSpy = vi
        .spyOn(node, "getContractClass")
        .mockResolvedValueOnce(mockContractClass1 as any)
        .mockResolvedValueOnce(mockContractClass2 as any)

      // First call - should fetch from node
      const hash1 = await (contractService as any).getArtifactHashByClassId(testClassId, false)
      expect(hash1).toBe(mockArtifactHash1)
      expect(getContractClassSpy).toHaveBeenCalledTimes(1)

      // Second call with forced=true - should bypass cache and call node again
      const hash2 = await (contractService as any).getArtifactHashByClassId(testClassId, true)
      expect(hash2).toBe(mockArtifactHash2)
      expect(getContractClassSpy).toHaveBeenCalledTimes(2) // Called twice

      getContractClassSpy.mockRestore()
    })

    it("should use cached classID when forced=false and classIDs match", async () => {
      // Load contracts first
      await contractService.fetchAddressesForRegistry()

      // Get the original cached classID and address
      const originalClassId = await storage.getContractClassId("obsidionDeployerFPC")
      const address = await storage.getContractAddress("obsidionDeployerFPC")
      expect(originalClassId).toBeDefined()
      expect(address).toBeDefined()

      // Mock node.getContract to return instance with the SAME classId as cached
      const mockInstance = createMockContractInstance(address!, originalClassId!)
      const getContractSpy = vi.spyOn(node, "getContract").mockResolvedValue(mockInstance)

      // Call verify with forced=false - should verify and return true since classIDs match
      const isValid = await (contractService as any).verifyContractClassId(
        "obsidionDeployerFPC",
        false,
      )

      // Since cache exists and classIDs match, should return true
      expect(isValid).toBe(true)
      expect(getContractSpy).toHaveBeenCalled()

      getContractSpy.mockRestore()
    })

    it("should bypass early return and always fetch when forced=true", async () => {
      // Load contracts first to populate cache
      await contractService.fetchAddressesForRegistry()

      const address = await storage.getContractAddress("obsidionDeployerFPC")
      const cachedClassId = await storage.getContractClassId("obsidionDeployerFPC")
      expect(address).toBeDefined()
      expect(cachedClassId).toBeDefined()

      // Mock node.getContract to return instance with the SAME classId
      const mockInstance = createMockContractInstance(address!, cachedClassId!)
      const getContractSpy = vi.spyOn(node, "getContract").mockResolvedValue(mockInstance)

      // Call verify with forced=true - should always fetch from node, even though cache exists
      const isValid = await (contractService as any).verifyContractClassId(
        "obsidionDeployerFPC",
        true,
      )

      // Should have called node.getContract because forced=true bypasses early return
      expect(getContractSpy).toHaveBeenCalled()
      // Should return true since classIDs match
      expect(isValid).toBe(true)

      getContractSpy.mockRestore()
    })

    it("should detect mismatch when forced=true and classIDs differ", async () => {
      // Load contracts first to populate cache
      await contractService.fetchAddressesForRegistry()

      const address = await storage.getContractAddress("obsidionDeployerFPC")
      expect(address).toBeDefined()

      // Create a new classID to simulate an upgrade
      const newClassId = Fr.random()
      const mockInstance = createMockContractInstance(address!, Fr.random(), newClassId)

      // Spy on node.getContract and mock the return value
      const getContractSpy = vi.spyOn(node, "getContract").mockResolvedValue(mockInstance)

      // Call verify with forced=true
      const isValid = await (contractService as any).verifyContractClassId(
        "obsidionDeployerFPC",
        true,
      )

      // Should have called node.getContract
      expect(getContractSpy).toHaveBeenCalled()
      // Should return false because classIDs don't match (upgrade detected)
      expect(isValid).toBe(false)

      getContractSpy.mockRestore()
    })
  })
})
