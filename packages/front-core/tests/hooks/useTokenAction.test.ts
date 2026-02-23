import { describe, it, expect, beforeEach, vi } from "vitest"
import React from "react"
import { render, act, waitFor } from "@testing-library/react"
import { useTokenAction } from "../../src/hooks/useTokenAction"
import { TokenStorage } from "../../src/backend"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Visibility } from "@obsidion/sdk"

const VALID_ADDRESS = "0x2b9d7dc8dea863ae525610940367c386cdbad3e4c693802e0d9cb5c0509e5380"
const mockToken = {
  address: VALID_ADDRESS,
  name: "Test Token",
  symbol: "TST",
  decimals: 18,
}

// Mock TokenStorage
vi.mock("../../src/backend", () => ({
  TokenStorage: {
    get: vi.fn(() => ({
      addToken: vi.fn(),
    })),
  },
}))

const renderUseTokenActionHook = async (service: any) => {
  const result: { current: ReturnType<typeof useTokenAction> | null } = { current: null }

  const Wrapper = () => {
    result.current = useTokenAction(service)
    return null
  }

  const { unmount } = render(React.createElement(Wrapper))
  expect(result.current).not.toBeNull()

  return { result: result as { current: ReturnType<typeof useTokenAction> }, unmount }
}

describe("useTokenAction", () => {
  let mockTokenService: any

  beforeEach(() => {
    vi.clearAllMocks()

    // Setup mock TokenService - create a fresh instance for each test
    mockTokenService = {
      fetchTokenInformation: vi.fn(),
      sendToken: vi.fn(),
    }
  })

  describe("Initial state", () => {
    it("should initialize with correct default values", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      expect(result.current.sendTxHash).toBeUndefined()
      expect(result.current.isLoading).toBe(false)
      expect(result.current.error).toBeUndefined()

      unmount()
    })
  })

  describe("validateAddress (internal)", () => {
    it("should accept valid Aztec address in sendToken", async () => {
      mockTokenService.sendToken.mockResolvedValue({
        txHash: { toString: () => "0xtxhash123" },
      })

      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await act(async () => {
        await result.current.sendToken(
          mockToken,
          VALID_ADDRESS,
          "10",
          Visibility.PRIVATE,
          Visibility.PRIVATE,
        )
      })

      expect(result.current.error).toBeUndefined()
      expect(mockTokenService.sendToken).toHaveBeenCalled()

      unmount()
    })

    it("should reject invalid address in sendToken", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await act(async () => {
        await result.current.sendToken(
          mockToken,
          "invalid-address",
          "10",
          Visibility.PRIVATE,
          Visibility.PRIVATE,
        )
      })

      expect(result.current.error).toBe("Invalid recipient address.")
      expect(mockTokenService.sendToken).not.toHaveBeenCalled()

      unmount()
    })
  })

  describe("validateAmount (internal)", () => {
    it("should accept valid positive number", async () => {
      mockTokenService.sendToken.mockResolvedValue({
        txHash: { toString: () => "0xtxhash123" },
      })

      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await act(async () => {
        await result.current.sendToken(
          mockToken,
          VALID_ADDRESS,
          "100.5",
          Visibility.PRIVATE,
          Visibility.PRIVATE,
        )
      })

      expect(result.current.error).toBeUndefined()
      expect(mockTokenService.sendToken).toHaveBeenCalled()

      unmount()
    })

    it("should reject zero amount", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await act(async () => {
        await result.current.sendToken(
          mockToken,
          VALID_ADDRESS,
          "0",
          Visibility.PRIVATE,
          Visibility.PRIVATE,
        )
      })

      expect(result.current.error).toBe("Invalid amount.")
      expect(mockTokenService.sendToken).not.toHaveBeenCalled()

      unmount()
    })

    it("should reject negative amount", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await act(async () => {
        await result.current.sendToken(
          mockToken,
          VALID_ADDRESS,
          "-10",
          Visibility.PRIVATE,
          Visibility.PRIVATE,
        )
      })

      expect(result.current.error).toBe("Invalid amount.")
      expect(mockTokenService.sendToken).not.toHaveBeenCalled()

      unmount()
    })

    it("should reject non-numeric amount", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await act(async () => {
        await result.current.sendToken(
          mockToken,
          VALID_ADDRESS,
          "not-a-number",
          Visibility.PRIVATE,
          Visibility.PRIVATE,
        )
      })

      expect(result.current.error).toBe("Invalid amount.")
      expect(mockTokenService.sendToken).not.toHaveBeenCalled()

      unmount()
    })
  })

  describe("addToken", () => {
    it("should successfully add token with valid information", async () => {
      const mockTokenInfo = {
        name: "Test Token",
        symbol: "TST",
        decimals: 18,
      }

      mockTokenService.fetchTokenInformation.mockResolvedValue(mockTokenInfo)
      const mockAddToken = vi.fn()
      vi.mocked(TokenStorage.get).mockReturnValue({
        addToken: mockAddToken,
      } as any)

      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await act(async () => {
        await result.current.addToken(VALID_ADDRESS)
      })

      expect(mockTokenService.fetchTokenInformation).toHaveBeenCalledWith(VALID_ADDRESS)
      expect(mockAddToken).toHaveBeenCalledWith({
        address: VALID_ADDRESS,
        name: mockTokenInfo.name,
        symbol: mockTokenInfo.symbol,
        decimals: mockTokenInfo.decimals,
      })

      unmount()
    })

    it("should throw error when token service is null", async () => {
      const { result, unmount } = await renderUseTokenActionHook(null)

      await expect(async () => {
        await act(async () => {
          await result.current.addToken(VALID_ADDRESS)
        })
      }).rejects.toThrow("Token Service not available")

      unmount()
    })

    it("should throw error when token information is not found", async () => {
      mockTokenService.fetchTokenInformation.mockResolvedValue(null)

      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await expect(async () => {
        await act(async () => {
          await result.current.addToken(VALID_ADDRESS)
        })
      }).rejects.toThrow("Token information not found")

      unmount()
    })

    it("should handle fetch token information error", async () => {
      const error = new Error("Network error")
      mockTokenService.fetchTokenInformation.mockRejectedValue(error)

      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await expect(async () => {
        await act(async () => {
          await result.current.addToken(VALID_ADDRESS)
        })
      }).rejects.toThrow("Network error")

      unmount()
    })
  })

  describe("sendToken", () => {
    it("should return undefined when token service is null", async () => {
      const { result, unmount } = await renderUseTokenActionHook(null)

      let returnValue
      await act(async () => {
        returnValue = await result.current.sendToken(
          mockToken,
          VALID_ADDRESS,
          "10",
          Visibility.PRIVATE,
          Visibility.PRIVATE,
        )
      })

      expect(returnValue).toBeUndefined()

      unmount()
    })

    it("should successfully send token with all parameters", async () => {
      const amount = "100"
      const mockTxHash = "0xtxhash123"

      mockTokenService.sendToken.mockResolvedValue({
        txHash: { toString: () => mockTxHash },
      })

      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      let returnValue
      await act(async () => {
        returnValue = await result.current.sendToken(
          mockToken,
          VALID_ADDRESS,
          amount,
          Visibility.PRIVATE,
          Visibility.PUBLIC,
        )
      })

      expect(mockTokenService.sendToken).toHaveBeenCalledWith(
        mockToken,
        AztecAddress.fromString(VALID_ADDRESS),
        amount,
        Visibility.PRIVATE,
        Visibility.PUBLIC,
      )
      expect(result.current.sendTxHash).toBe(mockTxHash)
      expect(result.current.isLoading).toBe(false)
      expect(result.current.error).toBeUndefined()
      expect(returnValue).toEqual({ txHash: { toString: expect.any(Function) } })

      unmount()
    })

    it("should manage loading state correctly during send", async () => {
      let resolvePromise: any

      mockTokenService.sendToken.mockReturnValue(
        new Promise((resolve) => {
          resolvePromise = resolve
        }),
      )

      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      // Start sending
      act(() => {
        result.current.sendToken(
          mockToken,
          VALID_ADDRESS,
          "10",
          Visibility.PRIVATE,
          Visibility.PRIVATE,
        )
      })

      // Check loading state is true
      await waitFor(() => {
        expect(result.current.isLoading).toBe(true)
      })

      // Resolve the promise
      await act(async () => {
        resolvePromise({ txHash: { toString: () => "0xtxhash123" } })
      })

      // Check loading state is false
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      unmount()
    })

    it("should clear previous error and txHash before sending", async () => {
      mockTokenService.sendToken.mockResolvedValue({
        txHash: { toString: () => "0xnewtxhash" },
      })

      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      // Set initial error and txHash
      act(() => {
        result.current.setError("Previous error")
        result.current.setSendTxHash("0xoldtxhash")
      })

      expect(result.current.error).toBe("Previous error")
      expect(result.current.sendTxHash).toBe("0xoldtxhash")

      // Send token
      await act(async () => {
        await result.current.sendToken(
          mockToken,
          VALID_ADDRESS,
          "10",
          Visibility.PRIVATE,
          Visibility.PRIVATE,
        )
      })

      expect(result.current.error).toBeUndefined()
      expect(result.current.sendTxHash).toBe("0xnewtxhash")

      unmount()
    })

    it("should handle send token error", async () => {
      mockTokenService.sendToken.mockRejectedValue(new Error("Send failed"))

      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await act(async () => {
        await result.current.sendToken(
          mockToken,
          VALID_ADDRESS,
          "10",
          Visibility.PRIVATE,
          Visibility.PRIVATE,
        )
      })

      expect(result.current.error).toBe("Send failed")
      expect(result.current.isLoading).toBe(false)
      expect(result.current.sendTxHash).toBeUndefined()

      unmount()
    })

    it("should support both PRIVATE and PUBLIC visibility combinations", async () => {
      mockTokenService.sendToken.mockResolvedValue({
        txHash: { toString: () => "0xtxhash" },
      })

      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      const visibilityCombinations = [
        [Visibility.PRIVATE, Visibility.PRIVATE],
        [Visibility.PRIVATE, Visibility.PUBLIC],
        [Visibility.PUBLIC, Visibility.PRIVATE],
        [Visibility.PUBLIC, Visibility.PUBLIC],
      ] as const

      for (const [source, destination] of visibilityCombinations) {
        mockTokenService.sendToken.mockClear()

        await act(async () => {
          await result.current.sendToken(mockToken, VALID_ADDRESS, "10", source, destination)
        })

        expect(mockTokenService.sendToken).toHaveBeenCalledWith(
          mockToken,
          AztecAddress.fromString(VALID_ADDRESS),
          "10",
          source,
          destination,
        )
      }

      unmount()
    })
  })

  describe("State setters", () => {
    it("should allow manual error setting", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      act(() => {
        result.current.setError("Custom error")
      })

      expect(result.current.error).toBe("Custom error")

      unmount()
    })

    it("should allow manual txHash setting", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      act(() => {
        result.current.setSendTxHash("0xcustomhash")
      })

      expect(result.current.sendTxHash).toBe("0xcustomhash")

      unmount()
    })

    it("should allow clearing error", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      act(() => {
        result.current.setError("Error message")
      })

      expect(result.current.error).toBe("Error message")

      act(() => {
        result.current.setError(undefined)
      })

      expect(result.current.error).toBeUndefined()

      unmount()
    })
  })
})
