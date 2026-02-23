import { describe, it, expect, beforeEach, vi, afterEach } from "vitest"
import React from "react"
import { render, act } from "@testing-library/react"
import { useEmail, EMAIL_REGEX } from "../../src/hooks/useEmail"
import type { CredentialResponse } from "@react-oauth/google"

const VALID_ADDRESS = "0x2b9d7dc8dea863ae525610940367c386cdbad3e4c693802e0d9cb5c0509e5380"
const VALID_EMAIL = "test@example.com"

// Mock all storage dependencies
vi.mock("../../src/backend/storages/LastJwkIdUpdateStorage", () => ({
  LastJwkIdUpdateStorage: {
    get: vi.fn(() => ({
      getLastJwkIdUpdateCheck: vi.fn(),
      setLastJwkIdUpdateCheck: vi.fn(),
    })),
  },
}))

vi.mock("../../src/backend/storages/EmailStorage", () => ({
  EmailStorage: {
    get: vi.fn(() => ({
      saveEmailToCache: vi.fn(),
      getRegisteredEmail: vi.fn(),
      removeEmailFromRegistry: vi.fn(),
    })),
  },
}))

vi.mock("../../src/backend/storages/NetworkStorage", () => ({
  NetworkStorage: {
    get: vi.fn(() => ({
      getNetwork: vi.fn().mockResolvedValue({ id: "test-network" }),
    })),
  },
}))

vi.mock("../../src/backend/storages/AddressBookStorage", () => ({
  AddressBookStorage: {
    get: vi.fn(() => ({
      addAutoEntry: vi.fn(),
      getEntries: vi.fn(),
      removeEntry: vi.fn(),
      modifyEntryFromRegistry: vi.fn(),
    })),
  },
}))

// Mock TransactionService
vi.mock("../../src/backend/services/transactions/TransactionService", () => ({
  TransactionService: {
    getInstance: vi.fn(() => ({
      startTrackingTx: vi.fn(),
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
    LastJwkIdUpdateStorage: {
      get: vi.fn(() => ({
        getLastJwkIdUpdateCheck: vi.fn(),
        setLastJwkIdUpdateCheck: vi.fn(),
      })),
    },
    EmailStorage: {
      get: vi.fn(() => ({
        saveEmailToCache: vi.fn(),
        getRegisteredEmail: vi.fn(),
        removeEmailFromRegistry: vi.fn(),
      })),
    },
    NetworkStorage: {
      get: vi.fn(() => ({
        getNetwork: vi.fn().mockResolvedValue({ id: "test-network" }),
      })),
    },
    AddressBookStorage: {
      get: vi.fn(() => ({
        addAutoEntry: vi.fn(),
        getEntries: vi.fn(),
        removeEntry: vi.fn(),
        modifyEntryFromRegistry: vi.fn(),
      })),
    },
    TransactionService: {
      getInstance: vi.fn(() => ({
        startTrackingTx: vi.fn(),
        recordTransaction: vi.fn(),
        completeTransaction: vi.fn(),
      })),
    },
  }
})

// Mock all contexts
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

vi.mock("../../src/contexts/useUserPreferencesContext", () => ({
  useUserPreferencesContext: vi.fn(() => ({
    autoAddEmailRecipients: false,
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
    EmailRegistryService: vi.fn(),
    ContractService: {
      getInstance: vi.fn(() => ({
        getContractAddress: vi.fn(),
      })),
    },
    PublicKeyRegistry: vi.fn(),
    prepareJwtFromGoogle: vi.fn(),
  }
})

const renderUseEmailHook = async (registryUrl: string, googleClientId: string) => {
  const result: { current: ReturnType<typeof useEmail> | null } = { current: null }

  const Wrapper = () => {
    result.current = useEmail(registryUrl, googleClientId)
    return null
  }

  const { unmount } = render(React.createElement(Wrapper))
  expect(result.current).not.toBeNull()

  return { result: result as { current: ReturnType<typeof useEmail> }, unmount }
}

describe("useEmail", () => {
  const registryUrl = "https://test-registry.com"
  const googleClientId = "test-client-id"

  beforeEach(async () => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe("Initial state", () => {
    it("should initialize with correct default values", async () => {
      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      expect(result.current.registryUrl).toBe(registryUrl)
      expect(result.current.emailRegistryService).toBeNull()
      expect(result.current.isProcessing).toBe(false)
      expect(result.current.error).toBeNull()
      expect(result.current.success).toBe(false)

      unmount()
    })
  })

  describe("EMAIL_REGEX", () => {
    it("should validate correct email formats", () => {
      expect(EMAIL_REGEX.test("test@example.com")).toBe(true)
      expect(EMAIL_REGEX.test("user.name@example.co.uk")).toBe(true)
      expect(EMAIL_REGEX.test("user+tag@example.com")).toBe(true)
    })

    it("should reject invalid email formats", () => {
      expect(EMAIL_REGEX.test("invalid")).toBe(false)
      expect(EMAIL_REGEX.test("@example.com")).toBe(false)
      expect(EMAIL_REGEX.test("user@")).toBe(false)
      expect(EMAIL_REGEX.test("user@.com")).toBe(false)
      expect(EMAIL_REGEX.test("")).toBe(false)
    })
  })

  describe("getEmailForAddress", () => {
    it("should return email for valid address", async () => {
      const mockGetRegisteredEmail = vi.fn().mockResolvedValue(VALID_EMAIL)
      const { EmailStorage } = await import("../../src/backend")
      vi.mocked(EmailStorage.get).mockReturnValue({
        getRegisteredEmail: mockGetRegisteredEmail,
        saveEmailToCache: vi.fn(),
        removeEmailFromRegistry: vi.fn(),
      } as any)

      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      let email
      await act(async () => {
        email = await result.current.getEmailForAddress(VALID_ADDRESS)
      })

      expect(email).toBe(VALID_EMAIL)
      expect(mockGetRegisteredEmail).toHaveBeenCalledWith(VALID_ADDRESS)

      unmount()
    })

    it("should return null when email not found", async () => {
      const mockGetRegisteredEmail = vi.fn().mockResolvedValue(null)
      const { EmailStorage } = await import("../../src/backend")
      vi.mocked(EmailStorage.get).mockReturnValue({
        getRegisteredEmail: mockGetRegisteredEmail,
        saveEmailToCache: vi.fn(),
        removeEmailFromRegistry: vi.fn(),
      } as any)

      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      let email
      await act(async () => {
        email = await result.current.getEmailForAddress(VALID_ADDRESS)
      })

      expect(email).toBeNull()

      unmount()
    })

    it("should handle errors gracefully", async () => {
      const mockGetRegisteredEmail = vi.fn().mockRejectedValue(new Error("Storage error"))
      const { EmailStorage } = await import("../../src/backend")
      vi.mocked(EmailStorage.get).mockReturnValue({
        getRegisteredEmail: mockGetRegisteredEmail,
        saveEmailToCache: vi.fn(),
        removeEmailFromRegistry: vi.fn(),
      } as any)

      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      let email
      await act(async () => {
        email = await result.current.getEmailForAddress(VALID_ADDRESS)
      })

      expect(email).toBeNull()

      unmount()
    })
  })

  describe("autoLookupEmailAddress", () => {
    it("should return error when email registry not available", async () => {
      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      let lookupResult
      await act(async () => {
        lookupResult = await result.current.autoLookupEmailAddress(VALID_EMAIL)
      })

      expect(lookupResult).toEqual({
        success: false,
        message: "Email registry service not available",
        isChecking: false,
      })

      unmount()
    })

    it("should return error for invalid email format", async () => {
      // Mock the required contexts so emailRegistryService is initialized
      const { useAccountContext } = await import("../../src/contexts/useAccountContext")
      const { useAztecContext } = await import("../../src/contexts/useAztecContext")
      const { useContractServiceContext } = await import(
        "../../src/contexts/useContractServiceContext"
      )

      vi.mocked(useAccountContext).mockReturnValue({
        showUnlockModal: false,
        accountExists: true,
        obsidionAccount: { getAddress: vi.fn() } as any,
        setObsidionAccount: vi.fn(),
        createAccount: vi.fn(),
        removeAccount: vi.fn(),
        switchAccount: vi.fn(),
      } as any)
      vi.mocked(useAztecContext).mockReturnValue({
        obsidionWallet: { node: { getBlockNumber: vi.fn().mockResolvedValue(1) } } as any,
        l1Client: null,
        networkStatus: null,
        currentNetwork: null,
        setCurrentNetwork: vi.fn(),
        networks: [],
        setNetworks: vi.fn(),
        initializePXE: vi.fn(),
      } as any)
      // @ts-ignore
      vi.mocked(useContractServiceContext).mockReturnValue({
        obsidionDeployer: {} as any,
      })

      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      // Wait for emailRegistryService to be initialized
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      let lookupResult
      await act(async () => {
        lookupResult = await result.current.autoLookupEmailAddress("invalid-email")
      })

      expect(lookupResult).toEqual({
        success: false,
        message: "Invalid email format",
        isChecking: false,
      })

      unmount()
    })
  })

  describe("lookupEmailAddress", () => {
    it("should return error when email registry not available", async () => {
      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      let lookupResult
      await act(async () => {
        lookupResult = await result.current.lookupEmailAddress(VALID_EMAIL)
      })

      expect(lookupResult).toEqual({
        success: false,
        message: "Email registry service not available",
        isChecking: false,
      })

      unmount()
    })
  })

  describe("processGoogleCredential", () => {
    it("should return null for empty credential", async () => {
      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      let authResult
      await act(async () => {
        authResult = await result.current.processGoogleCredential("")
      })

      expect(authResult).toBeNull()
      expect(result.current.error).toBe("No credential received from Google")

      unmount()
    })

    it("should process valid credential", async () => {
      const mockProcessedResult = {
        input: { jwt: "test-jwt" } as any,
        subHash: BigInt(123),
        emailHash: BigInt(456),
        email: VALID_EMAIL,
      }

      const { prepareJwtFromGoogle } = await import("@obsidion/sdk")
      vi.mocked(prepareJwtFromGoogle).mockResolvedValue(mockProcessedResult)

      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      let authResult
      await act(async () => {
        authResult = await result.current.processGoogleCredential("valid-credential")
      })

      expect(authResult).toEqual({
        input: mockProcessedResult.input,
        subHash: mockProcessedResult.subHash,
        preEmailHash: mockProcessedResult.emailHash,
        email: mockProcessedResult.email,
      })

      unmount()
    })

    it("should handle processing errors", async () => {
      const { prepareJwtFromGoogle } = await import("@obsidion/sdk")
      vi.mocked(prepareJwtFromGoogle).mockRejectedValue(new Error("Invalid JWT"))

      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      let authResult
      await act(async () => {
        authResult = await result.current.processGoogleCredential("invalid-credential")
      })

      expect(authResult).toBeNull()
      expect(result.current.error).toContain("Failed to process Google login")

      unmount()
    })
  })

  describe("handleAddEmailSuccess", () => {
    it("should return false when email registry not initialized", async () => {
      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      const mockCredential: CredentialResponse = {
        credential: "test-credential",
      }

      let success
      await act(async () => {
        success = await result.current.handleAddEmailSuccess(mockCredential, false)
      })

      expect(success).toBe(false)
      expect(result.current.error).toBe("Email registry not initialized")

      unmount()
    })

    it("should return false when no credential provided", async () => {
      const { useAccountContext } = await import("../../src/contexts/useAccountContext")
      const { useAztecContext } = await import("../../src/contexts/useAztecContext")
      const { useContractServiceContext } = await import(
        "../../src/contexts/useContractServiceContext"
      )

      vi.mocked(useAccountContext).mockReturnValue({
        showUnlockModal: false,
        accountExists: true,
        obsidionAccount: { getAddress: vi.fn() },
        setObsidionAccount: vi.fn(),
        createAccount: vi.fn(),
        removeAccount: vi.fn(),
        switchAccount: vi.fn(),
      } as any)
      vi.mocked(useAztecContext).mockReturnValue({
        obsidionWallet: { node: { getBlockNumber: vi.fn().mockResolvedValue(1) } } as any,
        l1Client: null,
        networkStatus: null,
        currentNetwork: null,
        setCurrentNetwork: vi.fn(),
        networks: [],
        setNetworks: vi.fn(),
        initializePXE: vi.fn(),
      } as any)
      // @ts-ignore
      vi.mocked(useContractServiceContext).mockReturnValue({
        obsidionDeployer: {} as any,
      })
      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      // Wait for emailRegistryService to be initialized
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      const mockCredential: CredentialResponse = {}

      let success
      await act(async () => {
        success = await result.current.handleAddEmailSuccess(mockCredential, false)
      })

      expect(success).toBe(false)
      expect(result.current.error).toBe("No credential received from Google")

      unmount()
    })
  })

  describe("handleUnlinkEmailSuccess", () => {
    it("should return false when email registry not initialized", async () => {
      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      const mockCredential: CredentialResponse = {
        credential: "test-credential",
      }

      let success
      await act(async () => {
        success = await result.current.handleUnlinkEmailSuccess(mockCredential)
      })

      expect(success).toBe(false)
      expect(result.current.error).toBe("Email registry not initialized")

      unmount()
    })
  })

  describe("handleRemoveEmailSuccess", () => {
    it("should return false when email registry not initialized", async () => {
      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      let success
      await act(async () => {
        success = await result.current.handleRemoveEmailSuccess(VALID_EMAIL)
      })

      expect(success).toBe(false)
      expect(result.current.error).toBe("Email registry not initialized")

      unmount()
    })
  })

  describe("resetState", () => {
    it("should reset error and success states", async () => {
      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      // Trigger an error first
      const mockCredential: CredentialResponse = {}
      await act(async () => {
        await result.current.handleAddEmailSuccess(mockCredential, false)
      })

      expect(result.current.error).not.toBeNull()

      // Reset state
      act(() => {
        result.current.resetState()
      })

      expect(result.current.error).toBeNull()
      expect(result.current.success).toBe(false)

      unmount()
    })
  })

  describe("autoAddEmailRecipient", () => {
    it("should add email recipient when autoAddEmailRecipients is true", async () => {
      const mockAddAutoEntry = vi.fn()
      const { AddressBookStorage } = await import("../../src/backend")
      vi.mocked(AddressBookStorage.get).mockReturnValue({
        addAutoEntry: mockAddAutoEntry,
        getEntries: vi.fn(),
        removeEntry: vi.fn(),
        modifyEntryFromRegistry: vi.fn(),
      } as any)

      const { useUserPreferencesContext } = await import(
        "../../src/contexts/useUserPreferencesContext"
      )
      vi.mocked(useUserPreferencesContext).mockReturnValue({
        autoAddEmailRecipients: true,
      } as any)

      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      await act(async () => {
        await result.current.autoAddEmailRecipient(VALID_EMAIL, VALID_ADDRESS)
      })

      expect(mockAddAutoEntry).toHaveBeenCalledWith(VALID_EMAIL, VALID_ADDRESS)

      unmount()
    })

    it("should not add email recipient when autoAddEmailRecipients is false", async () => {
      const mockAddAutoEntry = vi.fn()
      const { AddressBookStorage } = await import("../../src/backend")
      vi.mocked(AddressBookStorage.get).mockReturnValue({
        addAutoEntry: mockAddAutoEntry,
        getEntries: vi.fn(),
        removeEntry: vi.fn(),
        modifyEntryFromRegistry: vi.fn(),
      } as any)

      const { useUserPreferencesContext } = await import(
        "../../src/contexts/useUserPreferencesContext"
      )
      vi.mocked(useUserPreferencesContext).mockReturnValue({
        autoAddEmailRecipients: false,
      } as any)

      const { result, unmount } = await renderUseEmailHook(registryUrl, googleClientId)

      await act(async () => {
        await result.current.autoAddEmailRecipient(VALID_EMAIL, VALID_ADDRESS)
      })

      expect(mockAddAutoEntry).not.toHaveBeenCalled()

      unmount()
    })
  })
})
