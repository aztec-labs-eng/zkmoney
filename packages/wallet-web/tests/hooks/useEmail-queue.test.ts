import { describe, it, expect, beforeEach, vi, afterEach } from "vitest"

// Mock utils/faucet first
vi.mock("../../src/utils/faucet", () => ({
  faucetAssets: [
    {
      name: "WETH",
      symbol: "WETH",
      decimals: 18,
      amount: "1",
    },
    {
      name: "DAI",
      symbol: "DAI",
      decimals: 9,
      amount: "1000",
    },
    {
      name: "USDC",
      symbol: "USDC",
      decimals: 6,
      amount: "1000",
    },
  ],
  getLogoForSymbol: vi.fn((symbol: string) => `https://example.com/${symbol.toLowerCase()}.png`),
  getPriceForSymbol: vi.fn(() => 1),
}))

// Mock backend
vi.mock("../../src/backend", async () => {
  const actual = await vi.importActual("../../src/backend")
  return {
    ...actual,
    ASSET_CONSTANTS: {
      WETH: {
        name: "WETH",
        symbol: "WETH",
        color: "blue",
        logo: "https://example.com/eth.png",
        price: 1796.55,
        change: 0.5,
        changeAmount: 8.98,
        decimals: 18,
      },
      DAI: {
        name: "DAI",
        symbol: "DAI",
        color: "yellow",
        logo: "https://example.com/dai.png",
        price: 1.0,
        change: 0,
        changeAmount: 0,
        decimals: 18,
      },
      USDC: {
        name: "USDC",
        symbol: "USDC",
        color: "cyan",
        logo: "https://example.com/usdc.png",
        price: 1.0,
        change: 0,
        changeAmount: 0,
        decimals: 6,
      },
      ANY: {
        name: "Unknown",
        symbol: "??",
        color: "gray",
        logo: "https://example.com/unknown.png",
        price: 1.0,
        change: 0,
        changeAmount: 0,
        decimals: 18,
      },
    },
    DEFAULT_DECIMALS: 18,
    USDC_DECIMALS: 6,
  }
})

import { TransactionService, TransactionStore, TransactionQueueManager } from "../../src/backend"
import { EmailAction } from "../../src/hooks/useEmail"
import { QueueStatus } from "@obsidion/sdk"
import EventEmitter from "eventemitter3"

// Mock the services
vi.mock("../../src/backend/services/transactions/TransactionStore", () => ({
  TransactionStore: {
    createEmailRegistryTransaction: vi.fn(),
    updateActiveTransactionsFromQueue: vi.fn(),
    updateTransactionCompletion: vi.fn(),
  },
}))

vi.mock("../../src/backend/services/transactions/TransactionQueueManager", () => ({
  TransactionQueueManager: {
    getInstance: vi.fn(),
  },
}))

describe("useEmail Queue Integration with TransactionService", () => {
  let manager: TransactionService
  let mockQueueService: any
  let mockTransactionService: any

  beforeEach(() => {
    // Clear all mocks
    vi.clearAllMocks()

    // Reset singleton instance
    // @ts-expect-error - accessing private property for testing
    TransactionService.instance = null

    // Get fresh instance
    manager = TransactionService.getInstance()

    // Setup mock queue service
    mockQueueService = {
      addToQueue: vi.fn().mockReturnValue("queue123"),
      updateStatus: vi.fn(),
      getQueue: vi.fn().mockReturnValue([
        {
          id: "queue123",
          status: QueueStatus.PENDING,
          progress: 0,
          description: "Test transaction",
          startTime: Date.now(),
        },
      ]),
    }
    vi.mocked(TransactionQueueManager.getInstance).mockReturnValue(mockQueueService)

    // Setup mock transaction service
    mockTransactionService = {
      createEmailRegistryTransaction: vi.fn(),
      updateActiveTransactionsFromQueue: vi.fn(),
      updateTransactionCompletion: vi.fn(),
    }

    // Mock TransactionStore static methods
    vi.mocked(TransactionStore.createEmailRegistryTransaction).mockImplementation(
      mockTransactionService.createEmailRegistryTransaction,
    )
    vi.mocked(TransactionStore.updateActiveTransactionsFromQueue).mockImplementation(
      mockTransactionService.updateActiveTransactionsFromQueue,
    )
    vi.mocked(TransactionStore.updateTransactionCompletion).mockImplementation(
      mockTransactionService.updateTransactionCompletion,
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("Email Operation Queue Management", () => {
    it("should create queue entry for registering email", () => {
      const email = "user@example.com"

      const queueId = manager.startTrackingTx(EmailAction.Register, 240000, new EventEmitter(), {
        email,
      })

      expect(mockQueueService.addToQueue).toHaveBeenCalledWith("Register Email in Registry", 240000)
      expect(queueId).toBe("queue123")
    })

    it("should create queue entry for changing email", () => {
      const email = "newuser@example.com"

      const queueId = manager.startTrackingTx(EmailAction.Change, 240000, new EventEmitter(), {
        email,
      })

      expect(mockQueueService.addToQueue).toHaveBeenCalledWith("Change Email in Registry", 240000)
      expect(queueId).toBe("queue123")
    })

    it("should create queue entry for removing email", () => {
      const email = "user@example.com"

      const queueId = manager.startTrackingTx(EmailAction.Remove, 240000, new EventEmitter(), {
        email,
      })

      expect(mockQueueService.addToQueue).toHaveBeenCalledWith(
        "Removing Email from Registry",
        240000,
      )
      expect(queueId).toBe("queue123")
    })

    it("should use custom duration for email operations", () => {
      const email = "user@example.com"
      const customDuration = 180000

      const queueId = manager.startTrackingTx(
        EmailAction.Register,
        customDuration,
        new EventEmitter(),
        {
          email,
        },
      )

      expect(mockQueueService.addToQueue).toHaveBeenCalledWith(
        "Register Email in Registry",
        customDuration,
      )
      expect(queueId).toBe("queue123")
    })
  })

  describe("Email Transaction Flow", () => {
    it("should handle complete email registration flow", () => {
      const email = "user@example.com"
      const txHash = "0xtxhash123"

      // Step 1: Start email operation
      const queueId = manager.startTrackingTx(EmailAction.Register, 240000, new EventEmitter(), {
        email,
      })
      expect(queueId).toBe("queue123")

      // Step 2: Create transaction record
      manager.recordTransaction(queueId, txHash, EmailAction.Register, {
        email,
      })
      expect(mockTransactionService.createEmailRegistryTransaction).toHaveBeenCalledWith(
        queueId,
        txHash,
        EmailAction.Register,
        email,
      )

      // Step 3: Update transaction hash
      manager.updateTransactionHash(queueId, txHash)
      expect(mockQueueService.updateStatus).toHaveBeenCalledWith(
        queueId,
        QueueStatus.MINING,
        80, // TransactionProgress.MINING
        undefined,
        txHash,
      )
      expect(mockTransactionService.updateActiveTransactionsFromQueue).toHaveBeenCalled()

      // Step 4: Complete transaction
      manager.completeTransaction(queueId, QueueStatus.SUCCESS, txHash)
      expect(mockQueueService.updateStatus).toHaveBeenCalledWith(
        queueId,
        QueueStatus.SUCCESS,
        100, // TransactionProgress.SUCCESS
        undefined, // error parameter
        txHash,
      )
      expect(mockTransactionService.updateTransactionCompletion).toHaveBeenCalledWith(
        queueId,
        QueueStatus.SUCCESS,
        expect.any(Number),
      )
    })

    it("should handle email registration failure", () => {
      const email = "user@example.com"
      const error = "Registration failed"

      // Step 1: Start email operation
      const queueId = manager.startTrackingTx(EmailAction.Register, 240000, new EventEmitter(), {
        email,
      })

      // Step 2: Fail the transaction
      manager.completeTransaction(queueId, QueueStatus.FAILED, undefined, error)

      expect(mockQueueService.updateStatus).toHaveBeenCalledWith(
        queueId,
        QueueStatus.FAILED,
        100, // TransactionProgress.FAILED
        error,
        undefined,
      )
      expect(mockTransactionService.updateTransactionCompletion).toHaveBeenCalledWith(
        queueId,
        QueueStatus.FAILED,
        expect.any(Number),
      )
    })
  })

  describe("Transaction Progress Updates", () => {
    it("should update transaction progress from service events", () => {
      const queueId = "queue123"
      const status = QueueStatus.PROVING_AND_SENDING
      const progress = 50
      const txHash = "0xtxhash123"

      // Update queue item to reflect new status
      mockQueueService.getQueue.mockReturnValue([
        {
          id: queueId,
          status,
          progress,
          txHash,
          description: "Test transaction",
          startTime: Date.now(),
        },
      ])

      manager.updateTransactionProgress(queueId, status, progress, txHash)

      // Verify queue update
      expect(mockQueueService.updateStatus).toHaveBeenCalledWith(
        queueId,
        status,
        progress,
        undefined,
        txHash,
      )

      // Verify transaction sync
      expect(mockTransactionService.updateActiveTransactionsFromQueue).toHaveBeenCalledWith([
        expect.objectContaining({
          id: queueId,
          status,
          progress,
          txHash,
        }),
      ])
    })
  })
})
