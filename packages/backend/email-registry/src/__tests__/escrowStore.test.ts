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
  const TEST_NETWORK_ID = "test-network-123"
  const TEST_NETWORK_ID_2 = "test-network-456"
  const TEST_CONTRACT_ADDRESS = "0x1234567890abcdef1234567890abcdef12345678"
  const TEST_TX_HASH = "0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890"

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
      EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)

      const record = EscrowStore.getEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)
      console.log("record", record)

      expect(record).toBeDefined()
      expect(record?.contractAddress).toBe(TEST_CONTRACT_ADDRESS)
      expect(record?.txHash).toBe(TEST_TX_HASH)
      expect(record?.timestamp).toBeDefined()
    })

    it("should handle multiple records for different contract addresses", () => {
      const contract1 = "0xcontract1_1234567890abcdef1234567890abcdef12345678"
      const contract2 = "0xcontract2_1234567890abcdef1234567890abcdef12345678"
      const contract3 = "0xcontract3_1234567890abcdef1234567890abcdef12345678"

      EscrowStore.addEscrowRecord(contract1, "0xtx1", TEST_NETWORK_ID)
      EscrowStore.addEscrowRecord(contract2, "0xtx2", TEST_NETWORK_ID)
      EscrowStore.addEscrowRecord(contract3, "0xtx3", TEST_NETWORK_ID)

      expect(EscrowStore.getEscrowRecord(contract1, TEST_NETWORK_ID)).toBeDefined()
      expect(EscrowStore.getEscrowRecord(contract2, TEST_NETWORK_ID)).toBeDefined()
      expect(EscrowStore.getEscrowRecord(contract3, TEST_NETWORK_ID)).toBeDefined()
    })
  })

  describe("hasContractAddress", () => {
    it("should return false when contract address does not exist", () => {
      const exists = EscrowStore.hasContractAddress("0xnonexistent", TEST_NETWORK_ID)
      expect(exists).toBe(false)
    })

    it("should return true when contract address exists", () => {
      EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)

      const exists = EscrowStore.hasContractAddress(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)
      expect(exists).toBe(true)
    })

    it("should isolate contract addresses by network", () => {
      EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)

      expect(EscrowStore.hasContractAddress(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)).toBe(true)
      expect(EscrowStore.hasContractAddress(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID_2)).toBe(false)
    })
  })

  describe("getEscrowRecord", () => {
    it("should return undefined when record does not exist", () => {
      const record = EscrowStore.getEscrowRecord("0xnonexistent", TEST_NETWORK_ID)
      expect(record).toBeUndefined()
    })

    it("should return the record when it exists", () => {
      EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_TX_HASH, TEST_NETWORK_ID)

      const record = EscrowStore.getEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)
      expect(record).toBeDefined()
      expect(record?.contractAddress).toBe(TEST_CONTRACT_ADDRESS)
      expect(record?.txHash).toBe(TEST_TX_HASH)
      expect(record?.timestamp).toBeDefined()
    })

    it("should isolate records by network", () => {
      const txHash1 = "0xtxhash1_1234567890abcdef1234567890abcdef1234567890abcdef12345678"
      const txHash2 = "0xtxhash2_1234567890abcdef1234567890abcdef1234567890abcdef12345678"

      EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, txHash1, TEST_NETWORK_ID)
      EscrowStore.addEscrowRecord(TEST_CONTRACT_ADDRESS, txHash2, TEST_NETWORK_ID_2)

      const record1 = EscrowStore.getEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID)
      const record2 = EscrowStore.getEscrowRecord(TEST_CONTRACT_ADDRESS, TEST_NETWORK_ID_2)

      expect(record1?.txHash).toBe(txHash1)
      expect(record2?.txHash).toBe(txHash2)
    })
  })

  describe("Network isolation", () => {
    it("should maintain separate records per network", () => {
      const network1 = "network-1"
      const network2 = "network-2"
      const network3 = "network-3"

      EscrowStore.addEscrowRecord("0xcontract1", "0xtx1", network1)
      EscrowStore.addEscrowRecord("0xcontract2", "0xtx2", network2)
      EscrowStore.addEscrowRecord("0xcontract3", "0xtx3", network3)

      expect(EscrowStore.hasContractAddress("0xcontract1", network1)).toBe(true)
      expect(EscrowStore.hasContractAddress("0xcontract1", network2)).toBe(false)
      expect(EscrowStore.hasContractAddress("0xcontract2", network2)).toBe(true)
      expect(EscrowStore.hasContractAddress("0xcontract2", network3)).toBe(false)
      expect(EscrowStore.hasContractAddress("0xcontract3", network3)).toBe(true)
      expect(EscrowStore.hasContractAddress("0xcontract3", network1)).toBe(false)
    })
  })


})

