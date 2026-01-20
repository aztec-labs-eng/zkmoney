import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import EscrowStore2 from "../escrowStore2"
import {
  setupTestDatabase,
  cleanDatabase,
  teardownTestDatabase,
  ensureTablesExist,
  isDatabaseAvailable,
} from "./setup/db"

describe("EscrowStore2 (PostgreSQL)", () => {
  const TEST_NETWORK_ID = "0x" + "a".repeat(64)
  const TEST_NETWORK_ID_2 = "0x" + "b".repeat(64)
  const TEST_CONTRACT_ADDRESS = "0x" + "c".repeat(64)
  const TEST_TX_HASH = "0x" + "d".repeat(64)
  const TEST_CONTRACT_ADDRESS_2 = "0x" + "e".repeat(64)

  let dbAvailable = false

  beforeAll(async () => {
    dbAvailable = await isDatabaseAvailable()
    if (dbAvailable) {
      await setupTestDatabase()
      await ensureTablesExist()
    }
  })

  beforeEach(async () => {
    if (dbAvailable) {
      await cleanDatabase()
    }
  })

  afterAll(async () => {
    if (dbAvailable) {
      await teardownTestDatabase()
    }
  })

  describe("addEscrowRecord", () => {
    it("should successfully add a new escrow record", async () => {
      if (!dbAvailable) {
        throw new Error("Database not available")
      }

      const result = await EscrowStore2.addEscrowRecord(
        TEST_CONTRACT_ADDRESS,
        TEST_TX_HASH,
        TEST_NETWORK_ID,
      )

      expect(result.isOk()).toBe(true)
    })

    it("should return ok(undefined) on success", async () => {
      if (!dbAvailable) {
        throw new Error("Database not available")
      }

      const result = await EscrowStore2.addEscrowRecord(
        TEST_CONTRACT_ADDRESS,
        TEST_TX_HASH,
        TEST_NETWORK_ID,
      )

      expect(result.isOk()).toBe(true)
      if (result.isOk()) {
        expect(result.value).toBeUndefined()
      }
    })

    it("should not add a new record when adding the same contract address twice", async () => {
      if (!dbAvailable) {
        throw new Error("Database not available")
      }

      const newTxHash = "0x" + "e".repeat(64)

      // Add first record
      await EscrowStore2.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)

      // Add second record with same contract address but different tx hash
      const result = await EscrowStore2.addEscrowRecord(
        TEST_CONTRACT_ADDRESS,
        newTxHash,
        TEST_NETWORK_ID,
      )

      expect(result.isOk()).toBe(false)
      if (result.isErr()) {
        expect(result.error.code).toBe("ALREADY_EXISTS")
      }
    })
  })

  describe("hasContractAddress", () => {
    it("should return false when contract address does not exist", async () => {
      if (!dbAvailable) {
        throw new Error("Database not available")
      }

      const result = await EscrowStore2.hasContractAddress(
        TEST_CONTRACT_ADDRESS_2,
        TEST_NETWORK_ID,
      )

      expect(result.isOk()).toBe(true)
      if (result.isOk()) {
        expect(result.value).toBe(false)
      }
    })

    it("should return true when contract address exists", async () => {
      if (!dbAvailable) {
        throw new Error("Database not available")
      }

      // Add a record first
      await EscrowStore2.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)

      const result = await EscrowStore2.hasContractAddress(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)

      expect(result.isOk()).toBe(true)
      if (result.isOk()) {
        expect(result.value).toBe(true)
      }
    })

    it("should isolate contract addresses by network", async () => {
      if (!dbAvailable) {
        throw new Error("Database not available")
      }

      // Add record to network 1
      await EscrowStore2.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)

      // Check network 1 - should exist
      const result1 = await EscrowStore2.hasContractAddress(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)
      expect(result1.isOk()).toBe(true)
      if (result1.isOk()) {
        expect(result1.value).toBe(true)
      }

      // Check network 2 - should not exist
      const result2 = await EscrowStore2.hasContractAddress(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID_2)
      expect(result2.isOk()).toBe(true)
      if (result2.isOk()) {
        expect(result2.value).toBe(false)
      }
    })
  })

  describe("getEscrowRecord", () => {
    it("should return undefined when record does not exist", async () => {
      if (!dbAvailable) {
        throw new Error("Database not available")
      }

      const result = await EscrowStore2.getEscrowRecord(TEST_CONTRACT_ADDRESS_2, TEST_NETWORK_ID)

      expect(result.isOk()).toBe(true)
      if (result.isOk()) {
        expect(result.value).toBeUndefined()
      }
    })

    it("should return the record when it exists", async () => {
      if (!dbAvailable) {
        console.log("Skipping test - database not available")
        return
      }

      // Add a record first
      await EscrowStore2.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)

      const result = await EscrowStore2.getEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)

      expect(result.isOk()).toBe(true)
      if (result.isOk()) {
        expect(result.value).toBeDefined()
        expect(result.value?.contractAddress).toBe(TEST_CONTRACT_ADDRESS)
        expect(result.value?.txHash).toBe(TEST_TX_HASH)
        expect(result.value?.timestamp).toBeDefined()
        expect(typeof result.value?.timestamp).toBe("number")
      }
    })

    it("should isolate records by network", async () => {
      if (!dbAvailable) {
        console.log("Skipping test - database not available")
        return
      }

      const txHash1 = "0x" + "a".repeat(64)
      const txHash2 = "0x" + "b".repeat(64)

      // Add records to different networks
      await EscrowStore2.addEscrowRecord(TEST_CONTRACT_ADDRESS, txHash1, TEST_NETWORK_ID)
      await EscrowStore2.addEscrowRecord(TEST_CONTRACT_ADDRESS, txHash2, TEST_NETWORK_ID_2)

      // Get from network 1
      const result1 = await EscrowStore2.getEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)
      expect(result1.isOk()).toBe(true)
      if (result1.isOk()) {
        expect(result1.value?.txHash).toBe(txHash1)
      }

      // Get from network 2
      const result2 = await EscrowStore2.getEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID_2)
      expect(result2.isOk()).toBe(true)
      if (result2.isOk()) {
        expect(result2.value?.txHash).toBe(txHash2)
      }
    })
  })

  describe("Result type handling", () => {
    it("should return Result with ok for successful operations", async () => {
      if (!dbAvailable) {
        console.log("Skipping test - database not available")
        return
      }

      const addResult = await EscrowStore2.addEscrowRecord(
        TEST_CONTRACT_ADDRESS,
        TEST_TX_HASH,
        TEST_NETWORK_ID,
      )
      expect(addResult.isOk()).toBe(true)
      expect(addResult.isErr()).toBe(false)

      const hasResult = await EscrowStore2.hasContractAddress(
        TEST_CONTRACT_ADDRESS,
        TEST_NETWORK_ID,
      )
      expect(hasResult.isOk()).toBe(true)
      expect(hasResult.isErr()).toBe(false)

      const getResult = await EscrowStore2.getEscrowRecord(
        TEST_CONTRACT_ADDRESS,
        TEST_NETWORK_ID,
      )
      expect(getResult.isOk()).toBe(true)
      expect(getResult.isErr()).toBe(false)
    })
  })

  describe("Multiple records", () => {
    it("should handle multiple records for different contract addresses", async () => {
      if (!dbAvailable) {
        console.log("Skipping test - database not available")
        return
      }

      const contracts = [
        { address: "0x" + "c".repeat(64), txHash: "0x" + "a".repeat(64) },
        { address: "0x" + "d".repeat(64), txHash: "0x" + "b".repeat(64) },
        { address: "0x" + "e".repeat(64), txHash: "0x" + "c".repeat(64) },
      ]

      // Add all records
      for (const contract of contracts) {
        const result = await EscrowStore2.addEscrowRecord(
          contract.address,
          contract.txHash,
          TEST_NETWORK_ID,
        )
        expect(result.isOk()).toBe(true)
      }

      // Verify all records exist
      for (const contract of contracts) {
        const hasResult = await EscrowStore2.hasContractAddress(contract.address, TEST_NETWORK_ID)
        expect(hasResult.isOk()).toBe(true)
        if (hasResult.isOk()) {
          expect(hasResult.value).toBe(true)
        }

        const getResult = await EscrowStore2.getEscrowRecord(contract.address, TEST_NETWORK_ID)
        expect(getResult.isOk()).toBe(true)
        if (getResult.isOk()) {
          expect(getResult.value?.txHash).toBe(contract.txHash)
        }
      }
    })
  })
})

