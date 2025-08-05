import { describe, it, expect, beforeEach, vi, afterEach } from "vitest"
import { UnifiedTransactionManager } from "../../src/backend/services/UnifiedTransactionManager"
import { TransactionService } from "../../src/backend/services/TransactionService"
import { TransactionQueueService } from "../../src/backend/services/TransactionQueueService"
import { QueueStatus, TransactionProgress } from "@obsidion/sdk"
import type { TokenInTxService, Transaction } from "../../src/types"
import { TOKEN_ACTIONS } from "../../src/backend/services/constants"
import { EmailAction } from "../../src/hooks"

// Mock the services
vi.mock("../../src/backend/services/TransactionService")
vi.mock("../../src/backend/services/TransactionQueueService")

describe("UnifiedTransactionManager", () => {
  let manager: UnifiedTransactionManager
  let mockQueueService: any
  let mockTransactionService: any
  let mockToken: TokenInTxService

  beforeEach(() => {
    // Clear all mocks
    vi.clearAllMocks()

    // Reset singleton instance
    // @ts-expect-error - accessing private property for testing
    UnifiedTransactionManager.instance = null

    // Get fresh instance
    manager = UnifiedTransactionManager.getInstance()

    // Setup mock token
    mockToken = {
      name: "Ethereum",
      symbol: "ETH",
      decimals: 18,
      address: "0xtoken123",
      amount: 1000,
      hasUnknownAmount: false,
      logo: "https://example.com/eth.png",
      price: 2000,
    }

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
    vi.mocked(TransactionQueueService.getInstance).mockReturnValue(mockQueueService)

    // Setup mock transaction service
    mockTransactionService = {
      addTokenTransaction: vi.fn(),
      createEmailRegistryTransaction: vi.fn(),
      createIdentityRegistryTransaction: vi.fn(),
      updateActiveTransactionsFromQueue: vi.fn(),
      updateTransactionCompletion: vi.fn(),
      getTransactions: vi.fn().mockResolvedValue([]),
      checkTransactionStatuses: vi.fn().mockResolvedValue(undefined),
      clearTransactions: vi.fn(),
      disableMonitoring: vi.fn(),
      isMonitoring: vi.fn().mockReturnValue(false),
    }

    // Mock TransactionService static methods
    vi.mocked(TransactionService.addTokenTransaction).mockImplementation(
      mockTransactionService.addTokenTransaction,
    )
    vi.mocked(TransactionService.createEmailRegistryTransaction).mockImplementation(
      mockTransactionService.createEmailRegistryTransaction,
    )
    vi.mocked(TransactionService.createIdentityRegistryTransaction).mockImplementation(
      mockTransactionService.createIdentityRegistryTransaction,
    )
    vi.mocked(TransactionService.updateActiveTransactionsFromQueue).mockImplementation(
      mockTransactionService.updateActiveTransactionsFromQueue,
    )
    vi.mocked(TransactionService.updateTransactionCompletion).mockImplementation(
      mockTransactionService.updateTransactionCompletion,
    )
    vi.mocked(TransactionService.getTransactions).mockImplementation(
      mockTransactionService.getTransactions,
    )
    vi.mocked(TransactionService.checkTransactionStatuses).mockImplementation(
      mockTransactionService.checkTransactionStatuses,
    )
    vi.mocked(TransactionService.clearTransactions).mockImplementation(
      mockTransactionService.clearTransactions,
    )
    vi.mocked(TransactionService.disableMonitoring).mockImplementation(
      mockTransactionService.disableMonitoring,
    )
    vi.mocked(TransactionService.isMonitoring).mockImplementation(
      mockTransactionService.isMonitoring,
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("getInstance", () => {
    it("should return singleton instance", () => {
      const instance1 = UnifiedTransactionManager.getInstance()
      const instance2 = UnifiedTransactionManager.getInstance()
      expect(instance1).toBe(instance2)
    })
  })

  describe("addTokenTransaction", () => {
    it("should add token transaction with queue management", async () => {
      const action = TOKEN_ACTIONS.SEND
      const to = "0xrecipient123"

      const queueId = await manager.addTokenTransaction(action, mockToken, to)

      // Verify queue was created
      expect(mockQueueService.addToQueue).toHaveBeenCalledWith("send ETH", 30000)
      expect(queueId).toBe("queue123")

      // Verify transaction was added
      expect(mockTransactionService.addTokenTransaction).toHaveBeenCalledWith(
        action,
        mockToken,
        "pending",
        undefined, // txHash
        to,
        "queue123",
      )
    })

    it("should use custom description and duration", async () => {
      const customDescription = "Custom ETH Transfer"
      const customDuration = 60000

      await manager.addTokenTransaction(
        TOKEN_ACTIONS.SEND,
        mockToken,
        undefined,
        customDescription,
        customDuration,
      )

      expect(mockQueueService.addToQueue).toHaveBeenCalledWith(customDescription, customDuration)
    })
  })

  describe("createQueueEntry", () => {
    it("should create queue entry with default duration", () => {
      const description = "Test Operation"

      const queueId = manager.createQueueEntry(description)

      expect(mockQueueService.addToQueue).toHaveBeenCalledWith(description, 120000)
      expect(queueId).toBe("queue123")
    })

    it("should create queue entry with custom duration", () => {
      const description = "Custom Operation"
      const customDuration = 300000

      const queueId = manager.createQueueEntry(description, customDuration)

      expect(mockQueueService.addToQueue).toHaveBeenCalledWith(description, customDuration)
      expect(queueId).toBe("queue123")
    })
  })

  describe("startEmailOperation", () => {
    it("should start register email operation", () => {
      const email = "user@example.com"

      const queueId = manager.startEmailOperation(EmailAction.Register, email)

      expect(mockQueueService.addToQueue).toHaveBeenCalledWith("Register Email in Registry", 240000)
      expect(queueId).toBe("queue123")
    })

    it("should start change email operation", () => {
      const email = "newuser@example.com"

      const queueId = manager.startEmailOperation(EmailAction.Change, email)

      expect(mockQueueService.addToQueue).toHaveBeenCalledWith("Change Email in Registry", 240000)
      expect(queueId).toBe("queue123")
    })

    it("should start remove email operation", () => {
      const email = "user@example.com"

      const queueId = manager.startEmailOperation(EmailAction.Remove, email)

      expect(mockQueueService.addToQueue).toHaveBeenCalledWith(
        "Removing Email from Registry",
        240000,
      )
      expect(queueId).toBe("queue123")
    })

    it("should use custom duration for email operations", () => {
      const email = "user@example.com"
      const customDuration = 180000

      const queueId = manager.startEmailOperation(EmailAction.Register, email, customDuration)

      expect(mockQueueService.addToQueue).toHaveBeenCalledWith(
        "Register Email in Registry",
        customDuration,
      )
      expect(queueId).toBe("queue123")
    })
  })

  describe("createEmailRegistryTransaction", () => {
    it("should create email registry transaction", () => {
      const queueId = "queue123"
      const txHash = "0xtxhash123"
      const actionType = EmailAction.Register
      const email = "user@example.com"

      manager.createEmailRegistryTransaction(queueId, txHash, actionType, email)

      expect(mockTransactionService.createEmailRegistryTransaction).toHaveBeenCalledWith(
        queueId,
        txHash,
        actionType,
        email,
      )
    })
  })

  describe("createIdentityRegistryTransaction", () => {
    it("should create identity registry transaction", () => {
      const queueId = "queue123"
      const txHash = "0xtxhash123"
      const actionType = "Add ZKID"
      const zkId = "123456789"

      manager.createIdentityRegistryTransaction(queueId, txHash, actionType, zkId)

      expect(mockTransactionService.createIdentityRegistryTransaction).toHaveBeenCalledWith(
        queueId,
        txHash,
        actionType,
        zkId,
      )
    })
  })

  describe("updateTransactionHash", () => {
    it("should update queue and transaction with tx hash", () => {
      const queueId = "queue123"
      const txHash = "0xtxhash123"

      manager.updateTransactionHash(queueId, txHash)

      // Verify queue was updated
      expect(mockQueueService.updateStatus).toHaveBeenCalledWith(
        queueId,
        QueueStatus.MINING,
        TransactionProgress.MINING,
        undefined,
        txHash,
      )

      // Verify transaction was synced
      expect(mockQueueService.getQueue).toHaveBeenCalled()
      expect(mockTransactionService.updateActiveTransactionsFromQueue).toHaveBeenCalledWith([
        expect.objectContaining({ id: "queue123" }),
      ])
    })

    it("should handle missing queue item gracefully", () => {
      mockQueueService.getQueue.mockReturnValue([])

      // Should not throw
      expect(() => {
        manager.updateTransactionHash("nonexistent", "0xtxhash")
      }).not.toThrow()

      expect(mockTransactionService.updateActiveTransactionsFromQueue).not.toHaveBeenCalled()
    })
  })

  describe("completeTransaction", () => {
    it("should complete successful transaction", () => {
      const queueId = "queue123"
      const txHash = "0xtxhash123"

      manager.completeTransaction(queueId, QueueStatus.SUCCESS, undefined, txHash)

      // Verify queue update
      expect(mockQueueService.updateStatus).toHaveBeenCalledWith(
        queueId,
        QueueStatus.SUCCESS,
        TransactionProgress.SUCCESS,
        undefined,
        txHash,
      )

      // Verify transaction completion
      expect(mockTransactionService.updateTransactionCompletion).toHaveBeenCalledWith(
        queueId,
        QueueStatus.SUCCESS,
        expect.any(Number),
      )
    })

    it("should complete failed transaction with error", () => {
      const queueId = "queue123"
      const error = "Transaction reverted"

      manager.completeTransaction(queueId, QueueStatus.FAILED, error)

      // Verify queue update
      expect(mockQueueService.updateStatus).toHaveBeenCalledWith(
        queueId,
        QueueStatus.FAILED,
        TransactionProgress.FAILED,
        error,
        undefined,
      )

      // Verify transaction completion
      expect(mockTransactionService.updateTransactionCompletion).toHaveBeenCalledWith(
        queueId,
        QueueStatus.FAILED,
        expect.any(Number),
      )
    })
  })

  describe("updateTransactionProgress", () => {
    it("should update transaction progress from service events", () => {
      const queueId = "queue123"
      const status = QueueStatus.PROVING_AND_SENDING
      const progress = 50
      const txHash = "0xtxhash123"

      // Update queue item to reflect new status
      mockQueueService.getQueue.mockReturnValue([
        {
          id: "queue123",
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
          id: "queue123",
          status,
          progress,
          txHash,
        }),
      ])
    })
  })

  describe("getTransactions", () => {
    it("should return all transactions", async () => {
      const mockTransactions: Transaction[] = [
        {
          action: TOKEN_ACTIONS.SEND,
          token: mockToken,
          status: "success",
          txHash: "0xtx1",
          timestamp: Date.now(),
        },
        {
          action: TOKEN_ACTIONS.SHIELD,
          token: mockToken,
          status: "pending",
          txHash: "0xtx2",
          timestamp: Date.now(),
        },
      ]

      mockTransactionService.getTransactions.mockResolvedValue(mockTransactions)

      const result = await manager.getTransactions()

      expect(result).toEqual(mockTransactions)
      expect(mockTransactionService.getTransactions).toHaveBeenCalled()
    })
  })

  describe("getActiveTransactions", () => {
    it("should return only pending transactions", async () => {
      const mockTransactions: Transaction[] = [
        {
          action: TOKEN_ACTIONS.SEND,
          token: mockToken,
          status: "success",
          txHash: "0xtx1",
          timestamp: Date.now(),
        },
        {
          action: TOKEN_ACTIONS.SHIELD,
          token: mockToken,
          status: "pending",
          txHash: "0xtx2",
          timestamp: Date.now(),
        },
        {
          action: TOKEN_ACTIONS.UNSHIELD,
          token: mockToken,
          status: "failed",
          txHash: "0xtx3",
          timestamp: Date.now(),
        },
      ]

      mockTransactionService.getTransactions.mockResolvedValue(mockTransactions)

      const result = await manager.getActiveTransactions()

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        status: "pending",
        txHash: "0xtx2",
      })
    })

    it("should return empty array when no pending transactions", async () => {
      const mockTransactions: Transaction[] = [
        {
          action: TOKEN_ACTIONS.SEND,
          token: mockToken,
          status: "success",
          txHash: "0xtx1",
          timestamp: Date.now(),
        },
      ]

      mockTransactionService.getTransactions.mockResolvedValue(mockTransactions)

      const result = await manager.getActiveTransactions()

      expect(result).toHaveLength(0)
    })
  })

  describe("checkTransactionStatuses", () => {
    it("should check transaction statuses", async () => {
      await manager.checkTransactionStatuses()

      expect(mockTransactionService.checkTransactionStatuses).toHaveBeenCalled()
    })
  })

  describe("clearTransactions", () => {
    it("should clear all transactions", () => {
      manager.clearTransactions()

      expect(mockTransactionService.clearTransactions).toHaveBeenCalled()
    })
  })

  describe("monitoring methods", () => {
    it("should disable monitoring", () => {
      manager.disableMonitoring()

      expect(mockTransactionService.disableMonitoring).toHaveBeenCalled()
    })

    it("should check monitoring status", () => {
      mockTransactionService.isMonitoring.mockReturnValue(true)

      const result = manager.isMonitoring()

      expect(result).toBe(true)
      expect(mockTransactionService.isMonitoring).toHaveBeenCalled()
    })
  })

  describe("edge cases", () => {
    it("should handle queue service errors gracefully", async () => {
      mockQueueService.addToQueue.mockImplementation(() => {
        throw new Error("Queue service error")
      })

      await expect(manager.addTokenTransaction(TOKEN_ACTIONS.SEND, mockToken)).rejects.toThrow(
        "Queue service error",
      )

      // Transaction should not be added if queue fails
      expect(mockTransactionService.addTokenTransaction).not.toHaveBeenCalled()
    })

    it("should handle empty queue when updating progress", () => {
      mockQueueService.getQueue.mockReturnValue([])

      // Should not throw
      expect(() => {
        manager.updateTransactionProgress("queue123", QueueStatus.PENDING, 0)
      }).not.toThrow()

      expect(mockTransactionService.updateActiveTransactionsFromQueue).not.toHaveBeenCalled()
    })
  })
})
