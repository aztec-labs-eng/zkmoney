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

// Mock modules
const mockAccountStorageInstance = {
  getCurrentAccount: vi.fn(),
  updateAccount: vi.fn(),
  getAccount: vi.fn(),
}
const mockNetworkStorageInstance = {
  getNetwork: vi.fn(),
}

vi.mock("../../src/backend/storages", () => ({
  AccountStorage: {
    get: vi.fn(() => mockAccountStorageInstance),
  },
  NetworkStorage: {
    get: vi.fn(() => mockNetworkStorageInstance),
  },
}))

vi.mock("../../src/backend/services/transactions/TransactionQueueManager", () => ({
  TransactionQueueManager: vi.fn(),
}))

// Mock backend
vi.mock("../../src/backend", async () => {
  const actual = await vi.importActual("../../src/backend")
  return {
    ...actual,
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
    getLogoForSymbol: vi.fn((symbol: string) => `https://example.com/${symbol}.png`),
    getPriceForSymbol: vi.fn(() => 1),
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

import {
  AccountStorage,
  NetworkStorage,
  TransactionStore,
  TransactionQueueManager,
  TransactionQueueItem,
} from "../../src/backend"
import {
  TokenInTxService,
  TokenAction,
  ContractCallTransaction,
  AccountActions,
} from "../../src/types"
import { QueueStatus } from "@obsidion/sdk"
import { createAztecNodeClient } from "@aztec/stdlib/interfaces/client"
import { TxStatus } from "@aztec/stdlib/tx"

vi.mock("@aztec/aztec.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aztec/stdlib/interfaces/client")>()
  return {
    ...actual,
    createAztecNodeClient: vi.fn(),
    TxHash: {
      fromString: vi.fn((str: string) => ({ toString: () => str })),
    },
    TxStatus: {
      SUCCESS: "SUCCESS",
      PENDING: "PENDING",
      APP_LOGIC_REVERTED: "APP_LOGIC_REVERTED",
      TEARDOWN_REVERTED: "TEARDOWN_REVERTED",
      BOTH_REVERTED: "BOTH_REVERTED",
      DROPPED: "DROPPED",
    },
  }
})

describe("TransactionStore", () => {
  let mockAccountState: any
  let mockNetworkConfig: any
  let mockTransactionQueueService: any
  let mockNode: any

  beforeEach(() => {
    // Clear all mocks
    vi.clearAllMocks()

    // Setup mock account state
    mockAccountState = {
      name: "Test Account",
      completeAddress: "0x123456789",
      salt: "test-salt",
      signKeyConfig: {
        type: "dev",
        webauthnData: { credentialId: "", pubkey: "" },
        ecdsaKey: "",
        schnorrKey: "",
        devKey: "test-key",
      },
      transactions: [],
    }

    // Setup mock network config
    mockNetworkConfig = {
      name: "testnet",
      displayName: "Test Network",
      description: "Test",
      id: "test-id",
      type: "testnet",
      pxeUrl: "",
      nodeUrl: "http://localhost:8080",
      l1RpcUrl: "http://localhost:8545",
      fetchContracts: false,
      current: true,
    }

    // Setup mock node
    mockNode = {
      getTxReceipt: vi.fn(),
    }

    // Configure mock implementations
    mockAccountStorageInstance.getCurrentAccount.mockReturnValue(mockAccountState)
    mockAccountStorageInstance.updateAccount.mockImplementation(() => {})
    mockAccountStorageInstance.getAccount.mockReturnValue(mockAccountState)
    mockNetworkStorageInstance.getNetwork.mockReturnValue(mockNetworkConfig)

    // Mock TransactionQueueManager
    mockTransactionQueueService = {
      getInstance: vi.fn().mockReturnValue({
        getQueue: vi.fn().mockReturnValue([]),
        updateStatus: vi.fn(),
        onTransactionComplete: vi.fn(),
        on: vi.fn(),
      }),
    }
    vi.mocked(TransactionQueueManager).mockImplementation(() => mockTransactionQueueService)
    TransactionQueueManager.getInstance = mockTransactionQueueService.getInstance

    // Mock createAztecNodeClient
    vi.mocked(createAztecNodeClient).mockReturnValue(mockNode)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("getTransactions", () => {
    it("should return transactions from current account", async () => {
      const mockTransactions = [{ action: "send", timestamp: Date.now(), status: "success" }]
      mockAccountState.transactions = mockTransactions

      const result = await TransactionStore.getTransactions()

      expect(result).toEqual(mockTransactions)
      expect(mockAccountStorageInstance.getCurrentAccount).toHaveBeenCalled()
    })

    it("should return empty array when no account is selected", async () => {
      mockAccountStorageInstance.getCurrentAccount.mockReturnValue(undefined)

      const result = await TransactionStore.getTransactions()
      expect(result).toEqual([])
    })
  })

  describe("addTokenTransaction", () => {
    it("should add a token transaction successfully", async () => {
      const token: TokenInTxService = {
        name: "ETH",
        decimals: 18,
        logo: "https://example.com/eth.png",
        price: 1000,
        symbol: "ETH",
        address: "0xtoken123",
        amount: 1000,
        hasUnknownAmount: false,
      }

      await TransactionStore.addTokenTransaction(
        "send",
        token,
        "pending",
        "0xtxhash123",
        "0xrecipient123",
        "queue123",
      )

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              action: "send",
              token: expect.objectContaining({
                symbol: "ETH",
                address: "0xtoken123",
                amount: 1000,
              }),
              status: "pending",
              txHash: "0xtxhash123",
              to: "0xrecipient123",
              queueId: "queue123",
              timestamp: expect.any(Number),
            }),
          ]),
        }),
      )
    })

    it("should handle unknown amount flag", async () => {
      const token: TokenInTxService = {
        name: "ETH",
        decimals: 18,
        logo: "https://example.com/eth.png",
        price: 1000,
        symbol: "ETH",
        address: "0xtoken123",
        amount: 0,
        hasUnknownAmount: false,
      }

      await TransactionStore.addTokenTransaction(
        "send",
        token,
        "pending",
        undefined,
        undefined,
        undefined,
        true, // hasUnknownAmount
      )

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              token: expect.objectContaining({
                hasUnknownAmount: true,
              }),
            }),
          ]),
        }),
      )
    })

    it("should throw error when token is null", () => {
      expect(() => {
        TransactionStore.addTokenTransaction("send", null, "pending")
      }).toThrow("Token must be provided")
    })

    it("should throw error when action is empty", () => {
      const token: TokenInTxService = {
        name: "ETH",
        decimals: 18,
        logo: "https://example.com/eth.png",
        price: 1000,
        symbol: "ETH",
        address: "0xtoken123",
        amount: 1000,
        hasUnknownAmount: false,
      }

      expect(() => {
        TransactionStore.addTokenTransaction("" as TokenAction, token, "pending")
      }).toThrow("Action must be token related")
    })
  })

  describe("addFaucetTransaction", () => {
    it("should add a faucet transaction successfully", async () => {
      const token: TokenInTxService = {
        name: "ETH",
        decimals: 18,
        logo: "https://example.com/eth.png",
        price: 1000,
        symbol: "ETH",
        address: "0xtoken123",
        amount: 1000,
        hasUnknownAmount: false,
      }

      await TransactionStore.addFaucetTransaction(token, "success", "0xtxhash123", "queue123")

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              action: "faucet",
              token: token,
              status: "success",
              txHash: "0xtxhash123",
              queueId: "queue123",
              description: "Received tokens from faucet",
            }),
          ]),
        }),
      )
    })

    it("should include queue item details when queueId is provided", async () => {
      const mockQueueItem = {
        id: "queue123",
        status: "processing",
        progress: 50,
        error: null,
        startTime: Date.now() - 5000,
        endTime: null,
        estimatedDuration: 10000,
      }

      mockTransactionQueueService.getInstance().getQueue.mockReturnValue([mockQueueItem])

      const token: TokenInTxService = {
        name: "ETH",
        decimals: 18,
        logo: "https://example.com/eth.png",
        price: 1000,
        symbol: "ETH",
        address: "0xtoken123",
        amount: 1000,
        hasUnknownAmount: false,
      }

      await TransactionStore.addFaucetTransaction(token, "pending", "0xtxhash123", "queue123")

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              detailedStatus: "processing",
              progress: 50,
              startTime: mockQueueItem.startTime,
              estimatedDuration: 10000,
            }),
          ]),
        }),
      )
    })
  })

  describe("addAccountCreationTransaction", () => {
    it("should add account creation transaction successfully", async () => {
      await TransactionStore.addAccountCreationTransaction(
        AccountActions.CREATE_ACCOUNT,
        "0xtxhash123",
        QueueStatus.SUCCESS,
        "queue123",
        "0xaccountaddress",
        false,
        true,
        QueueStatus.SUCCESS,
        100,
      )

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              action: AccountActions.CREATE_ACCOUNT,
              txHash: "0xtxhash123",
              status: "success",
              queueId: "queue123",
              accountAddress: "0xaccountaddress",
              isDevMode: false,
              hasEmail: true,
              detailedStatus: "success",
              progress: 100,
              description: "Account Created",
            }),
          ]),
        }),
      )
    })

    it("should set correct description for import account action", async () => {
      await TransactionStore.addAccountCreationTransaction(
        AccountActions.IMPORT_ACCOUNT,
        "0xtxhash123",
        "success",
        "queue123",
        mockAccountState.completeAddress,
      )

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              action: AccountActions.IMPORT_ACCOUNT,
              description: "Account Imported",
            }),
          ]),
        }),
      )
    })
  })

  describe("clearTransactions", () => {
    it("should clear all transactions", async () => {
      mockAccountState.transactions = [
        { action: "send", timestamp: Date.now(), status: "success" },
        { action: "shield", timestamp: Date.now(), status: "pending" },
      ]

      await TransactionStore.clearTransactions()

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: [],
        }),
      )
    })
  })

  describe("updateActiveTransactionsFromQueue", () => {
    it("should update active transactions based on queue items", async () => {
      // Set up initial transaction state - this represents a transaction that's already in progress
      const initialTransaction = {
        action: "send",
        status: "pending",
        queueId: "queue123", // This links the transaction to the queue item
        detailedStatus: "signing", // Initial state
        progress: 10, // Initial progress
        txHash: null, // No hash yet
        timestamp: Date.now() - 5000,
      }

      mockAccountState.transactions = [initialTransaction]

      // Verify the initial state before any updates
      expect(mockAccountState.transactions).toEqual([initialTransaction])
      expect(mockAccountState.transactions[0]).toMatchObject({
        action: "send",
        status: "pending",
        queueId: "queue123",
        detailedStatus: "signing",
        progress: 10,
        txHash: null,
      })

      // Ensure updateAccount hasn't been called yet
      expect(AccountStorage.get().updateAccount).not.toHaveBeenCalled()

      // Queue item with updated status - simulating progress in the transaction
      const mockQueueItem = {
        id: "queue123", // Same ID as the transaction's queueId
        status: QueueStatus.PROVING_AND_SENDING, // New status
        progress: 75, // Updated progress
        txHash: "0xnewtxhash", // Transaction hash now available
        error: undefined,
        endTime: undefined,
        description: "Processing transaction",
        startTime: Date.now(),
      }

      // Call the function to update transactions based on queue state
      await TransactionStore.updateActiveTransactionsFromQueue([mockQueueItem])

      // Verify the transaction in mockAccountState was updated
      expect(mockAccountState.transactions[0]).toMatchObject({
        action: "send", // Original action unchanged
        status: "pending", // Still pending (not success/failed)
        queueId: "queue123", // Queue ID unchanged
        detailedStatus: "proving and sending", // Updated from queue
        progress: 75, // Updated from queue
        txHash: "0xnewtxhash", // Updated from queue
        timestamp: initialTransaction.timestamp, // Original timestamp preserved
      })

      // Now verify that updateAccount was called with the updated state
      expect(AccountStorage.get().updateAccount).toHaveBeenCalledTimes(1)
      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        mockAccountState, // The entire updated account state
      )
    })

    it("should not update if no changes detected", async () => {
      const mockQueueItem = {
        id: "queue123",
        status: QueueStatus.PENDING,
        progress: 0,
        txHash: undefined,
        error: undefined,
        description: "pending",
        startTime: Date.now(),
      }

      mockAccountState.transactions = [
        {
          action: "send",
          status: "pending",
          queueId: "queue123",
          detailedStatus: "pending",
          progress: 0,
          txHash: undefined,
          error: null,
        },
      ]

      await TransactionStore.updateActiveTransactionsFromQueue([mockQueueItem])

      expect(AccountStorage.get().updateAccount).not.toHaveBeenCalled()
    })
  })

  describe("checkContractCallStatuses", () => {
    it("should update successful contract call transactions", async () => {
      mockAccountState.transactions = [
        {
          action: "contract_call",
          status: "pending",
          txHash: "0xtxhash123",
          queueId: undefined,
        } as ContractCallTransaction,
      ]

      mockNode.getTxReceipt.mockResolvedValue({
        status: TxStatus.SUCCESS,
      })

      await TransactionStore.getTransactions()

      expect(mockNode.getTxReceipt).toHaveBeenCalled()
      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              status: "success",
              detailedStatus: "success",
              endTime: expect.any(Number),
              progress: 100,
            }),
          ]),
        }),
      )
      // Test that the account update event was emitted
      // Note: This should trigger through AccountStorage.get().updateAccount which now uses globalEventEmitter
    })

    it("should update failed contract call transactions", async () => {
      mockAccountState.transactions = [
        {
          action: "contract_call",
          status: "pending",
          txHash: "0xtxhash123",
          queueId: undefined,
        } as ContractCallTransaction,
      ]

      mockNode.getTxReceipt.mockResolvedValue({
        status: TxStatus.APP_LOGIC_REVERTED,
      })

      await TransactionStore.getTransactions()

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              status: "failed",
              detailedStatus: "failed",
            }),
          ]),
        }),
      )
    })

    it("should handle transaction receipt errors gracefully", async () => {
      mockAccountState.transactions = [
        {
          action: "contract_call",
          status: "pending",
          txHash: "0xtxhash123",
          queueId: undefined,
        } as ContractCallTransaction,
      ]

      mockNode.getTxReceipt.mockRejectedValue(new Error("Transaction not found"))

      // Should not throw
      await expect(TransactionStore.getTransactions()).resolves.not.toThrow()
    })
  })

  describe("createEmailPaymentTransaction", () => {
    it("should create email payment transaction", async () => {
      const mockQueueItem = {
        id: "queue123",
        status: "pending",
        progress: 0,
        startTime: Date.now(),
        estimatedDuration: 30000,
        description: "Sending payment via email",
      }

      mockTransactionQueueService.getInstance().getQueue.mockReturnValue([mockQueueItem])

      const token: TokenInTxService = {
        name: "ETH",
        decimals: 18,
        logo: "https://example.com/eth.png",
        price: 1000,
        symbol: "ETH",
        address: "0xtoken123",
        amount: 1000,
        hasUnknownAmount: false,
      }

      await TransactionStore.createEmailPaymentTransaction(
        "queue123",
        "0xtxhash123",
        "send_email_payment",
        token,
        "recipient@example.com",
        "escrow-secret",
        "0xobsidionaddress",
        "0xpartialaddress",
        "0xtokenaddress",
        "https://paylink.example",
      )

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              emailPaymentAction: "send_email_payment",
              token: token,
              to: "recipient@example.com",
              escrowSecret: "escrow-secret",
              obsidionAccountAddress: "0xobsidionaddress",
              partialAddress: "0xpartialaddress",
              tokenAddress: "0xtokenaddress",
              paylink: "https://paylink.example",
            }),
          ]),
        }),
      )
    })
  })

  describe("updateTransactionCompletion", () => {
    it("should update transaction completion for current account", async () => {
      const completionTime = Date.now()
      mockAccountState.transactions = [
        {
          action: "send",
          status: "pending",
          queueId: "queue123",
          timestamp: Date.now() - 10000,
        },
      ]

      await TransactionStore.updateTransactionCompletion(
        "queue123",
        QueueStatus.SUCCESS,
        completionTime,
      )

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              timestamp: completionTime,
              endTime: completionTime,
              status: "success",
              queueId: undefined,
            }),
          ]),
        }),
      )
    })
  })

  describe("updateTransactionCompletionForAccount", () => {
    it("should update transaction completion for specific account", async () => {
      const completionTime = Date.now()
      const accountIndex = 2
      mockAccountState.transactions = [
        {
          action: "send",
          status: "pending",
          queueId: "queue123",
        },
      ]

      vi.mocked(AccountStorage.get().getAccount).mockReturnValue(mockAccountState)

      await TransactionStore.updateTransactionCompletionForAccount(
        accountIndex,
        "queue123",
        QueueStatus.FAILED,
        completionTime,
      )

      expect(AccountStorage.get().getAccount).toHaveBeenCalledWith(accountIndex)
      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        mockAccountState.completeAddress,
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              status: "failed",
              queueId: undefined,
            }),
          ]),
        }),
      )
    })

    it("should handle missing account gracefully", async () => {
      vi.mocked(AccountStorage.get().getAccount).mockReturnValue(Promise.resolve(undefined))

      // Should not throw
      await expect(async () => {
        await TransactionStore.updateTransactionCompletionForAccount(
          999,
          "queue123",
          QueueStatus.SUCCESS,
        )
      }).not.toThrow()

      expect(AccountStorage.get().updateAccount).not.toHaveBeenCalled()
    })
  })

  describe("edge cases", () => {
    it("should handle empty queue when updating active transactions", async () => {
      mockAccountState.transactions = [
        {
          action: "send",
          status: "pending",
          queueId: "queue123",
        },
      ]

      // Should not throw with empty queue
      await expect(async () => {
        await TransactionStore.updateActiveTransactionsFromQueue([])
      }).not.toThrow()
    })
    it("should skip update when no current account", async () => {
      vi.mocked(AccountStorage.get().getCurrentAccount).mockReturnValue(Promise.resolve(undefined))

      await expect(async () => {
        await TransactionStore.updateActiveTransactionsFromQueue([
          { id: "queue123" } as TransactionQueueItem,
        ])
      }).not.toThrow()

      expect(AccountStorage.get().updateAccount).not.toHaveBeenCalled()
    })

    it("should handle transaction without required token gracefully", async () => {
      await expect(async () => {
        await TransactionStore["_addTransaction"]({
          action: "send",
          timestamp: Date.now(),
          status: "pending",
          // Missing required token for TokenTransaction
        })
      }).rejects.toThrow("Token transaction requires a token object")
    })
  })
})
