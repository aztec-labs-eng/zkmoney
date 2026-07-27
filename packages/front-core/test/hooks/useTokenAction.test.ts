import { describe, it, expect, beforeEach, vi } from "vitest"
import React from "react"
import { render, act, waitFor } from "@testing-library/react"
import { useTokenAction } from "../../src/hooks/useTokenAction"
import { TokenStorage } from "../../src/core"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

const VALID_ADDRESS = "0x2b9d7dc8dea863ae525610940367c386cdbad3e4c693802e0d9cb5c0509e5380"
const mockToken = {
  address: VALID_ADDRESS,
  name: "Test Token",
  symbol: "TST",
  decimals: 18,
}

// Mock TokenStorage
vi.mock("../../src/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core")>()
  return {
    ...actual,
    TokenStorage: {
      get: vi.fn(() => ({
        addToken: vi.fn(),
      })),
    },
  }
})

// Mock the AccountContext so `useTokenAction`'s `useAccountContext()` call
// resolves to a stub `obsidionAccount` without needing the full
// `AccountProvider` + `useAuthenticator` chain set up in test.
// `useTokenAction` only consumes `obsidionAccount.makeSpendMetadataResolver()`
// on the `sendToken` success path; the resolver is then forwarded to a mocked
// `tokenService.sendToken`, so the resolver value itself is opaque.
const mockSpendMetadataResolver = vi.fn()
const mockObsidionAccount = {
  makeSpendMetadataResolver: vi.fn().mockResolvedValue(mockSpendMetadataResolver),
}
vi.mock("src/contexts", () => ({
  useAccountContext: () => ({ obsidionAccount: mockObsidionAccount }),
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
        await result.current.sendToken(mockToken, VALID_ADDRESS, "10")
      })

      expect(result.current.error).toBeUndefined()
      expect(mockTokenService.sendToken).toHaveBeenCalled()

      unmount()
    })

    it("should reject invalid address in sendToken", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      // validation failures now throw so the in-flow
      // modal can route to its `.failed` state via the catch path.
      await act(async () => {
        await expect(
          result.current.sendToken(mockToken, "invalid-address", "10"),
        ).rejects.toThrow("Invalid recipient address.")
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
        await result.current.sendToken(mockToken, VALID_ADDRESS, "100.5")
      })

      expect(result.current.error).toBeUndefined()
      expect(mockTokenService.sendToken).toHaveBeenCalled()

      unmount()
    })

    it("should reject zero amount", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await act(async () => {
        await expect(
          result.current.sendToken(mockToken, VALID_ADDRESS, "0"),
        ).rejects.toThrow("Invalid amount.")
      })

      expect(result.current.error).toBe("Invalid amount.")
      expect(mockTokenService.sendToken).not.toHaveBeenCalled()

      unmount()
    })

    it("should reject negative amount", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await act(async () => {
        await expect(
          result.current.sendToken(mockToken, VALID_ADDRESS, "-10"),
        ).rejects.toThrow("Invalid amount.")
      })

      expect(result.current.error).toBe("Invalid amount.")
      expect(mockTokenService.sendToken).not.toHaveBeenCalled()

      unmount()
    })

    it("should reject non-numeric amount", async () => {
      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      await act(async () => {
        await expect(
          result.current.sendToken(mockToken, VALID_ADDRESS, "not-a-number"),
        ).rejects.toThrow("Invalid amount.")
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

      expect(mockTokenService.fetchTokenInformation).toHaveBeenCalledWith()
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
    it("should throw when token service is null", async () => {
      const { result, unmount } = await renderUseTokenActionHook(null)

      // sendToken now throws on all error paths so the
      // in-flow modal can route to its `.failed` state via the catch path.
      await act(async () => {
        await expect(
          result.current.sendToken(mockToken, VALID_ADDRESS, "10"),
        ).rejects.toThrow("Token service not available")
      })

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
        returnValue = await result.current.sendToken(mockToken, VALID_ADDRESS, amount)
      })

      // `useTokenAction` now forwards a `resolveSpendMetadata` callback
      // sourced from `obsidionAccount.makeSpendMetadataResolver()`. The
      // resolver itself is opaque to the test (mocked above); we only
      // assert it's present and a function.
      expect(mockTokenService.sendToken).toHaveBeenCalledWith(
        AztecAddress.fromStringUnsafe(VALID_ADDRESS),
        amount,
        expect.objectContaining({ resolveSpendMetadata: expect.any(Function) }),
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
        result.current.sendToken(mockToken, VALID_ADDRESS, "10")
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
        await result.current.sendToken(mockToken, VALID_ADDRESS, "10")
      })

      expect(result.current.error).toBeUndefined()
      expect(result.current.sendTxHash).toBe("0xnewtxhash")

      unmount()
    })

    it("should handle send token error", async () => {
      mockTokenService.sendToken.mockRejectedValue(new Error("Send failed"))

      const { result, unmount } = await renderUseTokenActionHook(mockTokenService)

      // sendToken now rethrows after setting error state
      // so the caller's catch block can route to a failure UI.
      await act(async () => {
        await expect(
          result.current.sendToken(mockToken, VALID_ADDRESS, "10"),
        ).rejects.toThrow("Send failed")
      })

      expect(result.current.error).toBe("Send failed")
      expect(result.current.isLoading).toBe(false)
      expect(result.current.sendTxHash).toBeUndefined()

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
