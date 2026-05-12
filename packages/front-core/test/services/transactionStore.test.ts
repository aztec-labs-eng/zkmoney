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
  getAccount: vi.fn(),
  updateAccount: vi.fn(),
}
const mockNetworkStorageInstance = {
  getNetwork: vi.fn(),
}

vi.mock("../../src/core/storages", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/storages")>()
  return {
    ...actual,
    AccountStorage: {
      get: vi.fn(() => mockAccountStorageInstance),
    },
    NetworkStorage: {
      get: vi.fn(() => mockNetworkStorageInstance),
    },
  }
})

vi.mock("../../src/core/services/transactions/TransactionQueueManager", () => ({
  TransactionQueueManager: vi.fn(),
}))

// Mock backend
vi.mock("../../src/core", async () => {
  const actual = await vi.importActual("../../src/core")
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
} from "../../src/core"
import {
  TokenInTxService,
  TokenAction,
  ContractCallTransaction,
  AccountActions,
} from "../../src/types"
import {
  AZTEC_NODE_URL,
  L1_RPC_URL,
  Network,
  QueueStatus,
} from "@obsidion/sdk"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { TxStatus } from "@aztec/stdlib/tx"

vi.mock("@aztec/aztec.js/node", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aztec/aztec.js/node")>()
  return {
    ...actual,
    createAztecNodeClient: vi.fn(),
  }
})

vi.mock("@aztec/stdlib/tx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aztec/stdlib/tx")>()
  return {
    ...actual,
    TxHash: {
      ...actual.TxHash,
      fromString: vi.fn((str: string) => ({ toString: () => str })),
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
      },
      transactions: [],
    }

    // Setup mock network config
    mockNetworkConfig = {
      name: Network.TESTNET,
      displayName: "Test Network",
      description: "Test",
      id: "test-id",
      type: Network.TESTNET,
      pxeUrl: "",
      nodeUrl: AZTEC_NODE_URL,
      l1RpcUrl: L1_RPC_URL.LOCAL,
      fetchContracts: false,
      current: true,
    }

    // Setup mock node
    mockNode = {
      getTxReceipt: vi.fn(),
    }

    // Configure mock implementations
    mockAccountStorageInstance.getAccount.mockReturnValue(mockAccountState)
    mockAccountStorageInstance.updateAccount.mockImplementation(() => {})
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
      expect(mockAccountStorageInstance.getAccount).toHaveBeenCalled()
    })

    it("should return empty array when no account is selected", async () => {
      mockAccountStorageInstance.getAccount.mockReturnValue(undefined)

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
        TransactionStore.addTokenTransaction("" as unknown as TokenAction, token, "pending")
      }).toThrow("Action must be a valid token action")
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
        { action: "send", timestamp: Date.now(), status: "pending" },
      ]

      await TransactionStore.clearTransactions()

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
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
        status: TxStatus.CHECKPOINTED,
      })

      await TransactionStore.getTransactions()

      expect(mockNode.getTxReceipt).toHaveBeenCalled()
      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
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
        status: TxStatus.DROPPED,
      })

      await TransactionStore.getTransactions()

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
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
        "Pay To Email",
        token,
        "recipient@example.com",
        "escrow-secret",
        "0xobsidionaddress",
        "0xpartialaddress",
        "0xtokenaddress",
        "https://paylink.example",
      )

      expect(AccountStorage.get().updateAccount).toHaveBeenCalledWith(
        expect.objectContaining({
          transactions: expect.arrayContaining([
            expect.objectContaining({
              emailPaymentAction: "Pay To Email",
              token: token,
              to: "recipient@example.com",
              payToEmailSecret: "escrow-secret",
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
      vi.mocked(AccountStorage.get().getAccount).mockReturnValue(Promise.resolve(undefined))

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

  describe("incoming-transfer write API", () => {
    const sampleToken: TokenInTxService = {
      name: "Obsidion USDC",
      symbol: "USDC",
      decimals: 6,
      logo: "https://example.com/usdc.png",
      price: 1,
      address: "0xtokencontract",
      amount: 5,
    }

    const sampleInput = {
      txHash: "0xtx-incoming-1",
      from: "alice",
      senderL2Address: "0xaliceL2",
      to: "self",
      token: sampleToken,
      timestamp: 1_700_000_000_000,
      memo: "thanks",
      xmtpMessageId: "xmtp-msg-1",
    }

    describe("addIncomingTokenTransaction", () => {
      it("inserts a receive row with all fields populated and reports inserted:true", async () => {
        const result = await TransactionStore.addIncomingTokenTransaction(sampleInput)

        expect(result.inserted).toBe(true)
        const { tx } = result
        expect(tx.action).toBe("receive")
        expect(tx.from).toBe("alice")
        expect(tx.to).toBe("self")
        expect(tx.senderL2Address).toBe("0xaliceL2")
        expect(tx.memo).toBe("thanks")
        expect(tx.xmtpMessageId).toBe("xmtp-msg-1")
        expect(tx.txHash).toBe("0xtx-incoming-1")
        expect(tx.status).toBe("success")
        expect(mockAccountState.transactions).toHaveLength(1)
        expect(mockAccountStorageInstance.updateAccount).toHaveBeenCalledTimes(1)
      })

      it("throws NoAccountError when wallet is locked", async () => {
        mockAccountStorageInstance.getAccount.mockReturnValue(undefined)

        await expect(TransactionStore.addIncomingTokenTransaction(sampleInput)).rejects.toThrow(
          "No current account",
        )
        expect(mockAccountStorageInstance.updateAccount).not.toHaveBeenCalled()
      })

      it("serializes concurrent writes via the receive-write lock", async () => {
        // Kick off three concurrent inserts with different txHashes; all should land.
        await Promise.all([
          TransactionStore.addIncomingTokenTransaction({ ...sampleInput, txHash: "0xa" }),
          TransactionStore.addIncomingTokenTransaction({ ...sampleInput, txHash: "0xb" }),
          TransactionStore.addIncomingTokenTransaction({ ...sampleInput, txHash: "0xc" }),
        ])

        expect(mockAccountState.transactions).toHaveLength(3)
        expect(mockAccountState.transactions.map((t: any) => t.txHash).sort()).toEqual([
          "0xa",
          "0xb",
          "0xc",
        ])
      })

      it("is idempotent by txHash: re-insert returns existing row with inserted:false", async () => {
        const first = await TransactionStore.addIncomingTokenTransaction(sampleInput)
        expect(first.inserted).toBe(true)

        const second = await TransactionStore.addIncomingTokenTransaction({
          ...sampleInput,
          // Different sender data — first-writer wins, second is a no-op.
          from: "mallory",
          senderL2Address: "0xmalloryL2",
          memo: "spoofed",
        })

        expect(second.inserted).toBe(false)
        expect(second.tx.from).toBe("alice")
        expect(second.tx.senderL2Address).toBe("0xaliceL2")
        expect(second.tx.memo).toBe("thanks")
        expect(mockAccountState.transactions).toHaveLength(1)
        expect(mockAccountStorageInstance.updateAccount).toHaveBeenCalledTimes(1)
      })

      it("two parallel calls with the same txHash produce exactly one row", async () => {
        const [a, b] = await Promise.all([
          TransactionStore.addIncomingTokenTransaction({ ...sampleInput, txHash: "0xrace" }),
          TransactionStore.addIncomingTokenTransaction({ ...sampleInput, txHash: "0xrace" }),
        ])

        // Exactly one row appended; exactly one updateAccount write.
        expect(mockAccountState.transactions.filter((t: any) => t.txHash === "0xrace")).toHaveLength(1)
        expect(mockAccountStorageInstance.updateAccount).toHaveBeenCalledTimes(1)
        // Exactly one caller observed inserted=true, the other inserted=false.
        const insertedFlags = [a.inserted, b.inserted].sort()
        expect(insertedFlags).toEqual([false, true])
      })

      it("emits receiveWritten exactly once on insert, not on duplicate", async () => {
        const listener = vi.fn()
        const { globalEventEmitter } = await import("../../src/core/services/GlobalEventEmitter")
        globalEventEmitter.onReceiveWritten(listener)

        try {
          await TransactionStore.addIncomingTokenTransaction(sampleInput)
          expect(listener).toHaveBeenCalledTimes(1)
          expect(listener.mock.calls[0][0].txHash).toBe("0xtx-incoming-1")

          // Second call is a duplicate; no emission.
          await TransactionStore.addIncomingTokenTransaction(sampleInput)
          expect(listener).toHaveBeenCalledTimes(1)
        } finally {
          globalEventEmitter.offReceiveWritten(listener)
        }
      })

      it("listener throw inside emit does not poison the lock or fail the write", async () => {
        const throwingListener = vi.fn(() => {
          throw new Error("listener boom")
        })
        const { globalEventEmitter } = await import("../../src/core/services/GlobalEventEmitter")
        globalEventEmitter.onReceiveWritten(throwingListener)

        try {
          const result = await TransactionStore.addIncomingTokenTransaction(sampleInput)
          // Write still succeeded even though the listener threw.
          expect(result.inserted).toBe(true)
          expect(mockAccountState.transactions).toHaveLength(1)
          expect(throwingListener).toHaveBeenCalledTimes(1)

          // Next caller can still acquire the lock.
          const next = await TransactionStore.addIncomingTokenTransaction({
            ...sampleInput,
            txHash: "0xanother",
          })
          expect(next.inserted).toBe(true)
          expect(mockAccountState.transactions).toHaveLength(2)
        } finally {
          globalEventEmitter.offReceiveWritten(throwingListener)
        }
      })
    })

    describe("findByTxHash", () => {
      it("returns a previously inserted receive row", async () => {
        await TransactionStore.addIncomingTokenTransaction(sampleInput)

        const found = await TransactionStore.findByTxHash("0xtx-incoming-1")

        expect(found).not.toBeNull()
        expect(found?.action).toBe("receive")
        expect(found?.txHash).toBe("0xtx-incoming-1")
      })

      it("returns null when no token row matches the txHash", async () => {
        await TransactionStore.addIncomingTokenTransaction(sampleInput)

        const found = await TransactionStore.findByTxHash("0xnope")
        expect(found).toBeNull()
      })

      it("also matches outgoing rows by txHash", async () => {
        // Seed an outgoing row directly into the account state.
        mockAccountState.transactions.push({
          action: "send",
          token: sampleToken,
          timestamp: Date.now(),
          status: "success",
          txHash: "0xoutgoing",
          to: "bob",
        })

        const found = await TransactionStore.findByTxHash("0xoutgoing")
        expect(found).not.toBeNull()
        expect(found?.action).toBe("send")
      })

      it("throws NoAccountError when wallet is locked", async () => {
        mockAccountStorageInstance.getAccount.mockReturnValue(undefined)

        await expect(TransactionStore.findByTxHash("0xanything")).rejects.toThrow(
          "No current account",
        )
      })
    })

  })
})
