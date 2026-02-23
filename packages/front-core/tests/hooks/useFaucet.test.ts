import { describe, it, expect, beforeEach, vi, afterEach } from "vitest"
import React from "react"
import { render, act } from "@testing-library/react"
import { useFaucet } from "../../src/hooks/useFaucet"
import type { TokenService, Token } from "@obsidion/sdk"

const MOCK_TOKEN_ADDRESS = "0x1234567890123456789012345678901234567890123456789012345678901234"
const MOCK_TX_HASH = "0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890"

// Mock TokenStorage
vi.mock("../../src/backend/storages/TokenStorage", () => ({
  TokenStorage: {
    get: vi.fn(() => ({
      addToken: vi.fn(),
    })),
  },
}))

// Mock TransactionService
vi.mock("../../src/backend/services/transactions/TransactionService", () => ({
  TransactionService: {
    getInstance: vi.fn(() => ({
      startTrackingTx: vi.fn().mockResolvedValue("queue-id-123"),
      recordTransaction: vi.fn(),
      completeTransaction: vi.fn(),
    })),
  },
}))

// Mock backend exports
vi.mock("../../src/backend", async () => {
  const actual = await vi.importActual<typeof import("../../src/backend")>("../../src/backend")
  return {
    ...actual,
    getEstTime: vi.fn((ms: number) => Promise.resolve(ms)),
    TokenStorage: {
      get: vi.fn(() => ({
        addToken: vi.fn(),
      })),
    },
    TransactionService: {
      getInstance: vi.fn(() => ({
        startTrackingTx: vi.fn().mockResolvedValue("queue-id-123"),
        recordTransaction: vi.fn(),
        completeTransaction: vi.fn(),
      })),
    },
  }
})

// Mock SDK exports
vi.mock("@obsidion/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/sdk")>()
  return {
    ...actual,
    ContractService: {
      getInstance: vi.fn(() => ({
        getContractAddress: vi.fn(),
      })),
    },
    QueueStatus: {
      SUCCESS: "SUCCESS",
      FAILED: "FAILED",
      PENDING: "PENDING",
    },
  }
})

const renderUseFaucetHook = (tokenService: TokenService | null) => {
  const result: { current: ReturnType<typeof useFaucet> | null } = { current: null }

  const Wrapper = () => {
    result.current = useFaucet(tokenService)
    return null
  }

  const { unmount } = render(React.createElement(Wrapper))
  expect(result.current).not.toBeNull()

  return { result: result as { current: ReturnType<typeof useFaucet> }, unmount }
}

describe("useFaucet", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe("getFaucet", () => {
    it("should throw error when tokenService is null", async () => {
      const { result, unmount } = renderUseFaucetHook(null)

      await expect(async () => {
        await act(async () => {
          await result.current.getFaucet("WETH")
        })
      }).rejects.toThrow("Token Service not available")

      unmount()
    })

    it("should successfully drip tokens", async () => {
      const mockTxResult = {
        txHash: Promise.resolve(MOCK_TX_HASH),
        txPromise: Promise.resolve({ txHash: MOCK_TX_HASH }),
      }

      const mockTokenService = {
        dripToken: vi.fn().mockResolvedValue(mockTxResult),
      } as unknown as TokenService

      const { ContractService } = await import("@obsidion/sdk")
      vi.mocked(ContractService.getInstance).mockReturnValue({
        getContractAddress: vi.fn().mockResolvedValue({ toString: () => MOCK_TOKEN_ADDRESS }),
      } as any)

      const { TransactionService } = await import("../../src/backend")
      const mockStartTrackingTx = vi.fn().mockResolvedValue("queue-id-123")
      const mockRecordTransaction = vi.fn()
      const mockCompleteTransaction = vi.fn()

      vi.mocked(TransactionService.getInstance).mockReturnValue({
        startTrackingTx: mockStartTrackingTx,
        recordTransaction: mockRecordTransaction,
        completeTransaction: mockCompleteTransaction,
      } as any)

      const { TokenStorage } = await import("../../src/backend")
      const mockAddToken = vi.fn()
      vi.mocked(TokenStorage.get).mockReturnValue({
        addToken: mockAddToken,
      } as any)

      const { result, unmount } = renderUseFaucetHook(mockTokenService)

      let token: Token | undefined
      await act(async () => {
        token = await result.current.getFaucet("WETH")
      })

      expect(token).toBeDefined()
      expect(token?.address).toBe(MOCK_TOKEN_ADDRESS)
      expect(token?.symbol).toBe("WETH")
      expect(token?.name).toBe("WETH")
      expect(token?.decimals).toBe(18)

      expect(mockTokenService.dripToken).toHaveBeenCalledWith(
        {
          address: MOCK_TOKEN_ADDRESS,
          name: "WETH",
          symbol: "WETH",
          decimals: 18,
        },
        "3",
        false,
      )

      expect(mockAddToken).toHaveBeenCalledWith({
        address: MOCK_TOKEN_ADDRESS,
        name: "WETH",
        symbol: "WETH",
        decimals: 18,
      })

      expect(mockStartTrackingTx).toHaveBeenCalled()
      expect(mockRecordTransaction).toHaveBeenCalledWith(
        "queue-id-123",
        MOCK_TX_HASH,
        expect.any(String),
        expect.objectContaining({
          token: expect.objectContaining({
            address: MOCK_TOKEN_ADDRESS,
            symbol: "WETH",
          }),
        }),
      )
      expect(mockCompleteTransaction).toHaveBeenCalledWith("queue-id-123", "SUCCESS", MOCK_TX_HASH)

      unmount()
    })

    it("should handle error when asset not found", async () => {
      const mockTokenService = {
        dripToken: vi.fn(),
      } as unknown as TokenService

      const { TransactionService } = await import("../../src/backend")
      const mockCompleteTransaction = vi.fn()

      vi.mocked(TransactionService.getInstance).mockReturnValue({
        startTrackingTx: vi.fn().mockResolvedValue("queue-id-123"),
        recordTransaction: vi.fn(),
        completeTransaction: mockCompleteTransaction,
      } as any)

      const { result, unmount } = renderUseFaucetHook(mockTokenService)

      let token: Token | undefined
      await act(async () => {
        token = await result.current.getFaucet("INVALID_TOKEN")
      })

      expect(token).toBeUndefined()
      expect(mockCompleteTransaction).toHaveBeenCalledWith(
        "queue-id-123",
        "FAILED",
        expect.stringContaining("No Asset found"),
      )

      unmount()
    })

    it("should handle error when contract address not found", async () => {
      const mockTokenService = {
        dripToken: vi.fn(),
      } as unknown as TokenService

      const { ContractService } = await import("@obsidion/sdk")
      vi.mocked(ContractService.getInstance).mockReturnValue({
        getContractAddress: vi.fn().mockResolvedValue(null),
      } as any)

      const { TransactionService } = await import("../../src/backend")
      const mockCompleteTransaction = vi.fn()

      vi.mocked(TransactionService.getInstance).mockReturnValue({
        startTrackingTx: vi.fn().mockResolvedValue("queue-id-123"),
        recordTransaction: vi.fn(),
        completeTransaction: mockCompleteTransaction,
      } as any)

      const { result, unmount } = renderUseFaucetHook(mockTokenService)

      let token: Token | undefined
      await act(async () => {
        token = await result.current.getFaucet("WETH")
      })

      expect(token).toBeUndefined()
      expect(mockCompleteTransaction).toHaveBeenCalledWith(
        "queue-id-123",
        "FAILED",
        expect.stringContaining("No address found for the asset"),
      )

      unmount()
    })

    it("should handle error when dripToken fails", async () => {
      const mockTokenService = {
        dripToken: vi.fn().mockRejectedValue(new Error("Drip failed")),
      } as unknown as TokenService

      const { ContractService } = await import("@obsidion/sdk")
      vi.mocked(ContractService.getInstance).mockReturnValue({
        getContractAddress: vi.fn().mockResolvedValue({ toString: () => MOCK_TOKEN_ADDRESS }),
      } as any)

      const { TransactionService } = await import("../../src/backend")
      const mockCompleteTransaction = vi.fn()

      vi.mocked(TransactionService.getInstance).mockReturnValue({
        startTrackingTx: vi.fn().mockResolvedValue("queue-id-123"),
        recordTransaction: vi.fn(),
        completeTransaction: mockCompleteTransaction,
      } as any)

      const { result, unmount } = renderUseFaucetHook(mockTokenService)

      let token: Token | undefined
      await act(async () => {
        token = await result.current.getFaucet("WETH")
      })

      expect(token).toBeUndefined()
      expect(mockCompleteTransaction).toHaveBeenCalledWith("queue-id-123", "FAILED", "Drip failed")

      unmount()
    })

    it("should successfully drip USDC tokens", async () => {
      const mockTxResult = {
        txHash: Promise.resolve(MOCK_TX_HASH),
        txPromise: Promise.resolve({ txHash: MOCK_TX_HASH }),
      }

      const mockTokenService = {
        dripToken: vi.fn().mockResolvedValue(mockTxResult),
      } as unknown as TokenService

      const { ContractService } = await import("@obsidion/sdk")
      vi.mocked(ContractService.getInstance).mockReturnValue({
        getContractAddress: vi.fn().mockResolvedValue({ toString: () => MOCK_TOKEN_ADDRESS }),
      } as any)

      const { TransactionService } = await import("../../src/backend")
      vi.mocked(TransactionService.getInstance).mockReturnValue({
        startTrackingTx: vi.fn().mockResolvedValue("queue-id-123"),
        recordTransaction: vi.fn(),
        completeTransaction: vi.fn(),
      } as any)

      const { TokenStorage } = await import("../../src/backend")
      vi.mocked(TokenStorage.get).mockReturnValue({
        addToken: vi.fn(),
      } as any)

      const { result, unmount } = renderUseFaucetHook(mockTokenService)

      let token: Token | undefined
      await act(async () => {
        token = await result.current.getFaucet("USDC")
      })

      expect(token).toBeDefined()
      expect(token?.symbol).toBe("USDC")
      expect(token?.decimals).toBe(6)

      expect(mockTokenService.dripToken).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: "USDC",
          decimals: 6,
        }),
        "1000",
        false,
      )

      unmount()
    })
  })
})
