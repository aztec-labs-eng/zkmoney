import { describe, it, expect, beforeEach, vi, afterEach } from "vitest"
import { UnifiedTransactionManager } from "../../src/backend/services/UnifiedTransactionManager"
import { TransactionService } from "../../src/backend/services/TransactionService"
import { TransactionQueueService } from "../../src/backend/services/TransactionQueueService"
import { EmailAction } from "../../src/hooks/useEmail"
import { QueueStatus } from "@obsidion/sdk"

// Mock the services
vi.mock("../../src/backend/services/TransactionService")
vi.mock("../../src/backend/services/TransactionQueueService")

describe("useEmail Queue Integration with UnifiedTransactionManager", () => {
  let manager: UnifiedTransactionManager
  let mockQueueService: any
  let mockTransactionService: any

  beforeEach(() => {
    // Clear all mocks
    vi.clearAllMocks()

    // Reset singleton instance
    // @ts-expect-error - accessing private property for testing
    UnifiedTransactionManager.instance = null

    // Get fresh instance
    manager = UnifiedTransactionManager.getInstance()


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
      createEmailRegistryTransaction: vi.fn(),
      updateActiveTransactionsFromQueue: vi.fn(),
      updateTransactionCompletion: vi.fn(),
    }

    // Mock TransactionService static methods
    vi.mocked(TransactionService.createEmailRegistryTransaction).mockImplementation(
      mockTransactionService.createEmailRegistryTransaction
    )
    vi.mocked(TransactionService.updateActiveTransactionsFromQueue).mockImplementation(
      mockTransactionService.updateActiveTransactionsFromQueue
    )
    vi.mocked(TransactionService.updateTransactionCompletion).mockImplementation(
      mockTransactionService.updateTransactionCompletion
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("Email Operation Queue Management", () => {
    it("should create queue entry for registering email", () => {
      const email = "user@example.com"
      
      const queueId = manager.startEmailOperation(EmailAction.Register, email)
      
      expect(mockQueueService.addToQueue).toHaveBeenCalledWith(
        "Register Email in Registry",
        240000
      )
      expect(queueId).toBe("queue123")
    })

    it("should create queue entry for changing email", () => {
      const email = "newuser@example.com"
      
      const queueId = manager.startEmailOperation(EmailAction.Change, email)
      
      expect(mockQueueService.addToQueue).toHaveBeenCalledWith(
        "Change Email in Registry",
        240000
      )
      expect(queueId).toBe("queue123")
    })

    it("should create queue entry for removing email", () => {
      const email = "user@example.com"
      
      const queueId = manager.startEmailOperation(EmailAction.Remove, email)
      
      expect(mockQueueService.addToQueue).toHaveBeenCalledWith(
        "Removing Email from Registry",
        240000
      )
      expect(queueId).toBe("queue123")
    })

    it("should use custom duration for email operations", () => {
      const email = "user@example.com"
      const customDuration = 180000
      
      const queueId = manager.startEmailOperation(EmailAction.Register, email, customDuration)
      
      expect(mockQueueService.addToQueue).toHaveBeenCalledWith(
        "Register Email in Registry",
        customDuration
      )
      expect(queueId).toBe("queue123")
    })
  })

  describe("Email Transaction Flow", () => {
    it("should handle complete email registration flow", () => {
      const email = "user@example.com"
      const txHash = "0xtxhash123"
      
      // Step 1: Start email operation
      const queueId = manager.startEmailOperation(EmailAction.Register, email)
      expect(queueId).toBe("queue123")
      
      // Step 2: Create transaction record
      manager.createEmailRegistryTransaction(queueId, txHash, EmailAction.Register, email)
      expect(mockTransactionService.createEmailRegistryTransaction).toHaveBeenCalledWith(
        queueId,
        txHash,
        EmailAction.Register,
        email
      )
      
      // Step 3: Update transaction hash
      manager.updateTransactionHash(queueId, txHash)
      expect(mockQueueService.updateStatus).toHaveBeenCalledWith(
        queueId,
        QueueStatus.MINING,
        80, // TransactionProgress.MINING
        undefined,
        txHash
      )
      expect(mockTransactionService.updateActiveTransactionsFromQueue).toHaveBeenCalled()
      
      // Step 4: Complete transaction
      manager.completeTransaction(queueId, QueueStatus.SUCCESS, undefined, txHash)
      expect(mockQueueService.updateStatus).toHaveBeenCalledWith(
        queueId,
        QueueStatus.SUCCESS,
        100, // TransactionProgress.SUCCESS
        undefined,
        txHash
      )
      expect(mockTransactionService.updateTransactionCompletion).toHaveBeenCalledWith(
        queueId,
        QueueStatus.SUCCESS,
        expect.any(Number)
      )
    })

    it("should handle email registration failure", () => {
      const email = "user@example.com"
      const error = "Registration failed"
      
      // Step 1: Start email operation
      const queueId = manager.startEmailOperation(EmailAction.Register, email)
      
      // Step 2: Fail the transaction
      manager.completeTransaction(queueId, QueueStatus.FAILED, error)
      
      expect(mockQueueService.updateStatus).toHaveBeenCalledWith(
        queueId,
        QueueStatus.FAILED,
        100, // TransactionProgress.FAILED
        error,
        undefined
      )
      expect(mockTransactionService.updateTransactionCompletion).toHaveBeenCalledWith(
        queueId,
        QueueStatus.FAILED,
        expect.any(Number)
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
        txHash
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