import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import EscrowStore from "../escrowStore"
import * as fs from "fs"

// Mock fs and logger
vi.mock("fs")
vi.mock("../utils/logger", () => ({
  logger: {
    log: vi.fn(),
  },
}))

describe("EscrowStore", () => {
  const TEST_NETWORK_ID = "0x" + "1".repeat(64)
  const TEST_NETWORK_ID_2 = "0x" + "2".repeat(64)
  const TEST_CONTRACT_ADDRESS = "0x" + "a".repeat(64)
  const TEST_TX_HASH = "0x" + "b".repeat(64)

  beforeEach(() => {
    vi.clearAllMocks()

    // Mock filesystem operations to prevent actual disk I/O during tests
    vi.mocked(fs.existsSync).mockReturnValue(false)
    vi.mocked(fs.mkdirSync).mockReturnValue(undefined)
    vi.mocked(fs.writeFileSync).mockReturnValue(undefined)
    vi.mocked(fs.readFileSync).mockReturnValue("{}")

    // Reset the store's internal state by accessing private properties
    // This is a workaround since the store is a singleton
    ;(EscrowStore as any).escrowRecordsByNetwork = new Map()
    ;(EscrowStore as any).initialized = false
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("addEscrowRecord", () => {
    it("should add a new escrow record", () => {
      const result = EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)
      expect(result.isOk()).toBe(true)

      const record = EscrowStore.getEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)
      expect(record.isOk()).toBe(true)
      expect(record._unsafeUnwrap().contractAddress).toBe(TEST_CONTRACT_ADDRESS)
      expect(record._unsafeUnwrap().txHash).toBe(TEST_TX_HASH)
      expect(record._unsafeUnwrap().timestamp).toBeDefined()
    })

    it("should handle multiple records for different contract addresses", () => {
      const contract1 = "0x" + "c".repeat(64)
      const contract2 = "0x" + "d".repeat(64)
      const contract3 = "0x" + "e".repeat(64)
      const tx1 = "0x" + "1".repeat(64)
      const tx2 = "0x" + "2".repeat(64)
      const tx3 = "0x" + "3".repeat(64)

      EscrowStore.addEscrowRecord(contract1, tx1, TEST_NETWORK_ID)
      EscrowStore.addEscrowRecord(contract2, tx2, TEST_NETWORK_ID)
      EscrowStore.addEscrowRecord(contract3, tx3, TEST_NETWORK_ID)

      expect(EscrowStore.getEscrowRecord(contract1, TEST_NETWORK_ID).isOk()).toBe(true)
      expect(EscrowStore.getEscrowRecord(contract2, TEST_NETWORK_ID).isOk()).toBe(true)
      expect(EscrowStore.getEscrowRecord(contract3, TEST_NETWORK_ID).isOk()).toBe(true)
    })

    it("should reject invalid contract address format", () => {
      const result = EscrowStore.addEscrowRecord("invalid", TEST_TX_HASH, TEST_NETWORK_ID)
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toContain("Invalid Aztec address format")
    })

    it("should reject invalid transaction hash format", () => {
      const result = EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, "invalid", TEST_NETWORK_ID)
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toContain("Invalid transaction hash format")
    })

    it("should reject invalid network ID format", () => {
      const result = EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, "invalid")
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toContain("Must be 32 bytes with 0x prefix (66 hex characters)")
    })
  })

  describe("hasContractAddress", () => {
    it("should return false when contract address does not exist", () => {
      const nonexistent = "0x" + "9".repeat(64)
      const result = EscrowStore.hasContractAddress(nonexistent, TEST_NETWORK_ID)
      expect(result.isOk()).toBe(true)
      expect(result._unsafeUnwrap()).toBe(false)
    })

    it("should return true when contract address exists", () => {
      EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)

      const result = EscrowStore.hasContractAddress(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)
      expect(result.isOk()).toBe(true)
      expect(result._unsafeUnwrap()).toBe(true)
    })

    it("should isolate contract addresses by network", () => {
      EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)

      const result1 = EscrowStore.hasContractAddress(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)
      const result2 = EscrowStore.hasContractAddress(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID_2)

      expect(result1.isOk() && result1._unsafeUnwrap()).toBe(true)
      expect(result2.isOk() && result2._unsafeUnwrap()).toBe(false)
    })

    it("should reject invalid contract address format", () => {
      const result = EscrowStore.hasContractAddress("invalid", TEST_NETWORK_ID)
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toContain("Invalid Aztec address format")
    })

    it("should reject invalid network ID format", () => {
      const result = EscrowStore.hasContractAddress(TEST_CONTRACT_ADDRESS, "invalid")
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toContain("Must be 32 bytes with 0x prefix (66 hex characters)")
    })
  })

  describe("getEscrowRecord", () => {
    it("should return error when record does not exist", () => {
      const nonexistent = "0x" + "9".repeat(64)
      const result = EscrowStore.getEscrowRecord(nonexistent, TEST_NETWORK_ID)
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toBe("Escrow record not found")
    })

    it("should return the record when it exists", () => {
      EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)

      const result = EscrowStore.getEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)
      expect(result.isOk()).toBe(true)
      const record = result._unsafeUnwrap()
      expect(record.contractAddress).toBe(TEST_CONTRACT_ADDRESS)
      expect(record.txHash).toBe(TEST_TX_HASH)
      expect(record.timestamp).toBeDefined()
    })

    it("should isolate records by network", () => {
      const txHash1 = "0x" + "f".repeat(64)
      const txHash2 = "0x" + "e".repeat(64)

      EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, txHash1, TEST_NETWORK_ID)
      EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, txHash2, TEST_NETWORK_ID_2)

      const result1 = EscrowStore.getEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)
      const result2 = EscrowStore.getEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID_2)

      expect(result1.isOk() && result1._unsafeUnwrap().txHash).toBe(txHash1)
      expect(result2.isOk() && result2._unsafeUnwrap().txHash).toBe(txHash2)
    })

    it("should reject invalid contract address format", () => {
      const result = EscrowStore.getEscrowRecord("invalid", TEST_NETWORK_ID)
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toContain("Invalid Aztec address format")
    })

    it("should reject invalid network ID format", () => {
      const result = EscrowStore.getEscrowRecord(TEST_CONTRACT_ADDRESS, "invalid")
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toContain("Must be 32 bytes with 0x prefix (66 hex characters)")
    })
  })

  describe("Network isolation", () => {
    it("should maintain separate records per network", () => {
      const network1 = "0x" + "3".repeat(64)
      const network2 = "0x" + "4".repeat(64)
      const network3 = "0x" + "5".repeat(64)
      const contract1 = "0x" + "6".repeat(64)
      const contract2 = "0x" + "7".repeat(64)
      const contract3 = "0x" + "8".repeat(64)
      const tx1 = "0x" + "a".repeat(64)
      const tx2 = "0x" + "b".repeat(64)
      const tx3 = "0x" + "c".repeat(64)

      EscrowStore.addEscrowRecord(contract1, tx1, network1)
      EscrowStore.addEscrowRecord(contract2, tx2, network2)
      EscrowStore.addEscrowRecord(contract3, tx3, network3)

      const has1_1 = EscrowStore.hasContractAddress(contract1, network1)
      const has1_2 = EscrowStore.hasContractAddress(contract1, network2)
      const has2_2 = EscrowStore.hasContractAddress(contract2, network2)
      const has2_3 = EscrowStore.hasContractAddress(contract2, network3)
      const has3_3 = EscrowStore.hasContractAddress(contract3, network3)
      const has3_1 = EscrowStore.hasContractAddress(contract3, network1)

      expect(has1_1.isOk() && has1_1._unsafeUnwrap()).toBe(true)
      expect(has1_2.isOk() && has1_2._unsafeUnwrap()).toBe(false)
      expect(has2_2.isOk() && has2_2._unsafeUnwrap()).toBe(true)
      expect(has2_3.isOk() && has2_3._unsafeUnwrap()).toBe(false)
      expect(has3_3.isOk() && has3_3._unsafeUnwrap()).toBe(true)
      expect(has3_1.isOk() && has3_1._unsafeUnwrap()).toBe(false)
    })
  })


})

