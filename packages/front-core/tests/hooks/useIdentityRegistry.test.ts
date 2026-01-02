import { describe, it, expect, beforeEach, vi, afterEach } from "vitest"
import React from "react"
import { render, act } from "@testing-library/react"
import { useIdentityRegistry, IDAction } from "../../src/hooks/useIdentityRegistry"
import type { IdentityRegistryService, ObsidionAccount } from "@obsidion/sdk"

const MOCK_ADDRESS = "0x1234567890123456789012345678901234567890123456789012345678901234"

// Mock IdentityStorage
vi.mock("../../src/backend/storages/IdentityStorage", () => ({
  IdentityStorage: {
    get: vi.fn(() => ({
      saveIdentityToCache: vi.fn(),
      clearIdentityCache: vi.fn(),
      getIdentity: vi.fn(),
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
    getEstTime: vi.fn((ms?: number) => Promise.resolve(ms || 180000)),
    IdentityStorage: {
      get: vi.fn(() => ({
        saveIdentityToCache: vi.fn(),
        clearIdentityCache: vi.fn(),
        getIdentity: vi.fn(),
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

// Mock contexts
vi.mock("../../src/contexts/useAccountContext", () => ({
  useAccountContext: vi.fn(() => ({
    obsidionAccount: null,
  })),
}))

vi.mock("../../src/contexts/useContractServiceContext", () => ({
  useContractServiceContext: vi.fn(() => ({
    obsidionDeployer: null,
  })),
}))

vi.mock("../../src/contexts/useAztecContext", () => ({
  useAztecContext: vi.fn(() => ({
    obsidionWallet: null,
  })),
}))

// Mock SDK exports
vi.mock("@obsidion/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/sdk")>()
  return {
    ...actual,
    IdentityRegistryService: vi.fn(),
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
    DEFAULT_CONTRACTS: {
      identityRegistry: "IdentityRegistry",
    },
    CompressedProofHelper: {
      formatCompressedProofForContract: vi.fn(),
    },
  }
})

// Mock ZKPassport SDK
vi.mock("@zkpassport/sdk", () => ({
  ZKPassport: vi.fn(() => ({
    request: vi.fn(),
  })),
}))

// Mock utils
vi.mock("../../src/utils", () => ({
  getWalletLogoUrl: vi.fn(() => "https://example.com/logo.png"),
}))

// Mock AztecAddress
vi.mock("@aztec/stdlib/aztec-address", () => ({
  AztecAddress: {
    fromString: vi.fn((address: string) => ({ toString: () => address })),
  },
}))

const renderUseIdentityRegistryHook = () => {
  const result: { current: ReturnType<typeof useIdentityRegistry> | null } = { current: null }

  const Wrapper = () => {
    result.current = useIdentityRegistry()
    return null
  }

  const { unmount } = render(React.createElement(Wrapper))
  expect(result.current).not.toBeNull()

  return { result: result as { current: ReturnType<typeof useIdentityRegistry> }, unmount }
}

describe("useIdentityRegistry", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe("checkOtherUserZkID", () => {
    it("should return false when identityRegistryService is not available", async () => {
      const { result, unmount } = renderUseIdentityRegistryHook()

      let hasZkID
      await act(async () => {
        hasZkID = await result.current.checkOtherUserZkID(MOCK_ADDRESS)
      })

      expect(hasZkID).toBe(false)

      unmount()
    })

    it("should check if another user has zkID", async () => {
      const mockCheckOtherUserZkID = vi.fn().mockResolvedValue(true)

      const { useAccountContext } = await import("../../src/contexts/useAccountContext")
      const { useAztecContext } = await import("../../src/contexts/useAztecContext")
      const { useContractServiceContext } = await import(
        "../../src/contexts/useContractServiceContext"
      )

      // @ts-ignore
      vi.mocked(useAccountContext).mockReturnValue({
        obsidionAccount: {
          getAddress: vi.fn().mockReturnValue({ toString: () => MOCK_ADDRESS }),
        } as any,
      })
      // @ts-ignore
      vi.mocked(useAztecContext).mockReturnValue({
        obsidionWallet: {} as any,
      })
      // @ts-ignore
      vi.mocked(useContractServiceContext).mockReturnValue({
        obsidionDeployer: {} as any,
      })

      const { IdentityRegistryService } = await import("@obsidion/sdk")
      vi.mocked(IdentityRegistryService).mockImplementation(
        () =>
          ({
            checkExistingzkID: mockCheckOtherUserZkID,
          } as any),
      )

      const { result, unmount } = renderUseIdentityRegistryHook()

      // Wait for service initialization
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      let hasZkID
      await act(async () => {
        hasZkID = await result.current.checkOtherUserZkID(MOCK_ADDRESS)
      })

      expect(hasZkID).toBe(true)
      expect(mockCheckOtherUserZkID).toHaveBeenCalled()

      unmount()
    })

    it("should handle errors when checking other user zkID", async () => {
      const mockCheckOtherUserZkID = vi.fn().mockRejectedValue(new Error("Check failed"))

      const { useAccountContext } = await import("../../src/contexts/useAccountContext")
      const { useAztecContext } = await import("../../src/contexts/useAztecContext")
      const { useContractServiceContext } = await import(
        "../../src/contexts/useContractServiceContext"
      )

      // @ts-ignore
      vi.mocked(useAccountContext).mockReturnValue({
        obsidionAccount: {
          getAddress: vi.fn().mockReturnValue({ toString: () => MOCK_ADDRESS }),
        } as any,
      })
      // @ts-ignore
      vi.mocked(useAztecContext).mockReturnValue({
        obsidionWallet: {} as any,
      })
      // @ts-ignore
      vi.mocked(useContractServiceContext).mockReturnValue({
        obsidionDeployer: {} as any,
      })

      const { IdentityRegistryService } = await import("@obsidion/sdk")
      vi.mocked(IdentityRegistryService).mockImplementation(
        () =>
          ({
            checkOtherUserZkID: mockCheckOtherUserZkID,
          } as any),
      )

      const { result, unmount } = renderUseIdentityRegistryHook()

      // Wait for service initialization
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      let hasZkID
      await act(async () => {
        hasZkID = await result.current.checkOtherUserZkID(MOCK_ADDRESS)
      })

      expect(hasZkID).toBe(false)

      unmount()
    })
  })

  describe("addZkIDtoRegistry", () => {
    it("should return false when required data is missing", async () => {
      const { result, unmount } = renderUseIdentityRegistryHook()

      const mockAccount = {
        getAddress: vi.fn().mockReturnValue({ toString: () => MOCK_ADDRESS }),
      } as unknown as ObsidionAccount

      let success
      await act(async () => {
        success = await result.current.addZkIDtoRegistry(mockAccount)
      })

      expect(success).toBe(false)
      expect(result.current.error).toContain("Missing required data")

      unmount()
    })

    it("should return false when account is not provided", async () => {
      const { result, unmount } = renderUseIdentityRegistryHook()

      let success
      await act(async () => {
        success = await result.current.addZkIDtoRegistry(undefined)
      })

      expect(success).toBe(false)

      unmount()
    })
  })

  describe("removeZkIDWithAddress", () => {
    it("should return false when account is not provided", async () => {
      const { result, unmount } = renderUseIdentityRegistryHook()

      let success
      await act(async () => {
        success = await result.current.removeZkIDWithAddress(undefined)
      })

      expect(success).toBe(false)

      unmount()
    })

    it("should return false when required data is missing", async () => {
      const { result, unmount } = renderUseIdentityRegistryHook()

      const mockAccount = {
        getAddress: vi.fn().mockReturnValue({ toString: () => MOCK_ADDRESS }),
      } as unknown as ObsidionAccount

      let success
      await act(async () => {
        success = await result.current.removeZkIDWithAddress(mockAccount)
      })

      expect(success).toBe(false)
      expect(result.current.error).toBe("Missing required data for removal")

      unmount()
    })
  })

  describe("removeZkIDWithProof", () => {
    it("should return false when account is not provided", async () => {
      const { result, unmount } = renderUseIdentityRegistryHook()

      let success
      await act(async () => {
        success = await result.current.removeZkIDWithProof(undefined)
      })

      expect(success).toBe(false)

      unmount()
    })

    it("should return false when required data is missing", async () => {
      const { result, unmount } = renderUseIdentityRegistryHook()

      const mockAccount = {
        getAddress: vi.fn().mockReturnValue({ toString: () => MOCK_ADDRESS }),
      } as unknown as ObsidionAccount

      let success
      await act(async () => {
        success = await result.current.removeZkIDWithProof(mockAccount)
      })

      expect(success).toBe(false)
      expect(result.current.error).toBe("Missing required data for removal with proof")

      unmount()
    })
  })

  describe("resetError", () => {
    it("should reset error state", async () => {
      const { result, unmount } = renderUseIdentityRegistryHook()

      // Trigger an error by calling addZkIDtoRegistry without proper setup
      const mockAccount = {
        getAddress: vi.fn().mockReturnValue({ toString: () => MOCK_ADDRESS }),
      } as unknown as ObsidionAccount

      await act(async () => {
        await result.current.addZkIDtoRegistry(mockAccount)
      })

      expect(result.current.error).not.toBeNull()

      // Reset error
      act(() => {
        result.current.resetError()
      })

      expect(result.current.error).toBeNull()

      unmount()
    })
  })

  describe("initZKPassport", () => {
    it("should initialize ZKPassport verification", async () => {
      const mockOnRequestReceived = vi.fn()
      const mockOnGeneratingProof = vi.fn()
      const mockOnProofGenerated = vi.fn()
      const mockOnResult = vi.fn()
      const mockOnError = vi.fn()

      const mockQueryBuilder = {
        done: vi.fn(() => ({
          url: "https://zkpassport.example.com/verify",
          requestId: "request-123",
          onRequestReceived: mockOnRequestReceived,
          onGeneratingProof: mockOnGeneratingProof,
          onProofGenerated: mockOnProofGenerated,
          onResult: mockOnResult,
          onError: mockOnError,
        })),
      }

      const { ZKPassport } = await import("@zkpassport/sdk")
      vi.mocked(ZKPassport).mockImplementation(
        () =>
          ({
            request: vi.fn().mockResolvedValue(mockQueryBuilder),
          } as any),
      )

      const { result, unmount } = renderUseIdentityRegistryHook()

      await act(async () => {
        await result.current.initZKPassport()
      })

      expect(result.current.verificationUrl).toBe("https://zkpassport.example.com/verify")
      expect(result.current.isLoading).toBe(false)
      expect(mockOnRequestReceived).toHaveBeenCalled()
      expect(mockOnGeneratingProof).toHaveBeenCalled()
      expect(mockOnProofGenerated).toHaveBeenCalled()
      expect(mockOnResult).toHaveBeenCalled()
      expect(mockOnError).toHaveBeenCalled()

      unmount()
    })

    it("should handle errors during ZKPassport initialization", async () => {
      const { ZKPassport } = await import("@zkpassport/sdk")
      vi.mocked(ZKPassport).mockImplementation(() => {
        throw new Error("Initialization failed")
      })

      const { result, unmount } = renderUseIdentityRegistryHook()

      await act(async () => {
        await result.current.initZKPassport()
      })

      expect(result.current.error).toBe("Failed to initialize ZKPassport verification")
      expect(result.current.isLoading).toBe(false)

      unmount()
    })
  })
})
