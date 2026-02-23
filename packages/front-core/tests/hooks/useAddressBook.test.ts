import { describe, it, expect, beforeEach, vi } from "vitest"
import React from "react"
import { render, act, waitFor } from "@testing-library/react"
import { useAddressBook, useAddressBookSuggestions } from "../../src/hooks/useAddressBook"
import { AddressEntry } from "../../src/types"

const VALID_ADDRESS = "0x2b9d7dc8dea863ae525610940367c386cdbad3e4c693802e0d9cb5c0509e5380"
const VALID_ADDRESS_2 = "0x1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b"

const VALID_CONTACT = {
  name: "Alice",
  address: VALID_ADDRESS,
  email: "alice@example.com",
  verified: true,
}

// Mock NetworkStorage first to prevent it from loading dependencies like simulateTransaction
vi.mock("../../src/backend/storages/NetworkStorage", () => ({
  NetworkStorage: {
    get: vi.fn(() => ({
      getNetwork: vi.fn(),
      updateNetwork: vi.fn(),
    })),
  },
}))

// Mock AddressBookStorage directly to avoid loading entire backend
// This prevents importing the real module which would pull in NetworkStorage and other dependencies
vi.mock("../../src/backend/storages/AddressBookStorage", () => {
  const mockStorageInstance = {
    initialize: vi.fn(),
    addEntry: vi.fn(),
    getEntries: vi.fn(),
    removeEntry: vi.fn(),
  }

  return {
    AddressBookStorage: {
      get: vi.fn(() => mockStorageInstance),
    },
  }
})

// Mock useEmailContext
vi.mock("../../src/contexts/useEmailContext", () => ({
  useEmailContext: vi.fn(() => ({
    getEmailForAddress: vi.fn(),
  })),
}))

const renderUseAddressBookHook = async () => {
  const result: { current: ReturnType<typeof useAddressBook> | null } = { current: null }

  const Wrapper = () => {
    result.current = useAddressBook()
    return null
  }

  const { unmount } = render(React.createElement(Wrapper))
  expect(result.current).not.toBeNull()

  return { result: result as { current: ReturnType<typeof useAddressBook> }, unmount }
}

const renderUseAddressBookSuggestionsHook = async (
  options: Parameters<typeof useAddressBookSuggestions>[0],
) => {
  const result: { current: ReturnType<typeof useAddressBookSuggestions> | null } = { current: null }

  const Wrapper = () => {
    result.current = useAddressBookSuggestions(options)
    return null
  }

  const { unmount } = render(React.createElement(Wrapper))
  expect(result.current).not.toBeNull()

  return { result: result as { current: ReturnType<typeof useAddressBookSuggestions> }, unmount }
}

describe("useAddressBook", () => {
  let mockStorage: any
  let mockGetEmailForAddress: any

  beforeEach(async () => {
    vi.clearAllMocks()

    mockStorage = {
      initialize: vi.fn().mockResolvedValue(undefined),
      addEntry: vi.fn().mockResolvedValue(undefined),
      getEntries: vi.fn().mockResolvedValue([]),
      removeEntry: vi.fn().mockResolvedValue(undefined),
    }

    // Access the mocked module directly - no dynamic import needed
    // The mock at the top prevents loading the real module and its dependencies
    const { AddressBookStorage } = await import("../../src/backend/storages/AddressBookStorage")
    vi.mocked(AddressBookStorage.get).mockReturnValue(mockStorage)

    mockGetEmailForAddress = vi.fn().mockResolvedValue(null)
    // Access the mocked module directly - no dynamic import needed
    // @ts-ignore
    const { useEmailContext } = await import("../../src/contexts/useEmailContext")
    vi.mocked(useEmailContext).mockReturnValue({
      getEmailForAddress: mockGetEmailForAddress,
    } as any)
  })

  describe("Initialization", () => {
    it("should initialize address book storage on mount", async () => {
      const { unmount } = await renderUseAddressBookHook()

      await waitFor(() => {
        expect(mockStorage.initialize).toHaveBeenCalled()
      })

      unmount()
    })
  })

  describe("addContact", () => {
    it("should successfully add a contact with all fields", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      let response
      await act(async () => {
        response = await result.current.addContact(
          VALID_CONTACT.name,
          VALID_CONTACT.address,
          VALID_CONTACT.email,
          VALID_CONTACT.verified,
        )
      })

      expect(response).toEqual({ success: true })
      expect(mockStorage.addEntry).toHaveBeenCalledWith({
        name: VALID_CONTACT.name,
        address: VALID_CONTACT.address,
        email: VALID_CONTACT.email,
        verified: VALID_CONTACT.verified,
      })

      unmount()
    })

    it("should add contact without email", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      let response
      await act(async () => {
        response = await result.current.addContact("Bob", VALID_ADDRESS)
      })

      expect(response).toEqual({ success: true })
      expect(mockStorage.addEntry).toHaveBeenCalledWith({
        name: "Bob",
        address: VALID_ADDRESS,
        email: undefined,
        verified: undefined,
      })

      unmount()
    })

    it("should fetch email from registry if not provided", async () => {
      mockGetEmailForAddress.mockResolvedValue("registry@example.com")

      const { result, unmount } = await renderUseAddressBookHook()

      let response
      await act(async () => {
        response = await result.current.addContact("Charlie", VALID_ADDRESS)
      })

      expect(mockGetEmailForAddress).toHaveBeenCalledWith(VALID_ADDRESS)
      expect(response).toEqual({ success: true })
      expect(mockStorage.addEntry).toHaveBeenCalledWith({
        name: "Charlie",
        address: VALID_ADDRESS,
        email: "registry@example.com",
        verified: undefined,
      })

      unmount()
    })

    it("should return error for invalid address", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      let response
      await act(async () => {
        response = await result.current.addContact("Dave", "invalid-address")
      })

      expect(response!).toEqual({
        success: false,
        errors: "Invalid Aztec Address",
      })
      expect(mockStorage.addEntry).not.toHaveBeenCalled()

      unmount()
    })

    it("should return error for empty name", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      let response
      await act(async () => {
        response = await result.current.addContact("", VALID_ADDRESS)
      })

      expect(response).toEqual({
        success: false,
        errors: "Name cannot be empty",
      })
      expect(mockStorage.addEntry).not.toHaveBeenCalled()

      unmount()
    })

    it("should return error for duplicate email", async () => {
      mockStorage.addEntry.mockRejectedValue(new Error("Duplicate entry - email"))

      const { result, unmount } = await renderUseAddressBookHook()

      let response
      await act(async () => {
        response = await result.current.addContact("Eve", VALID_ADDRESS, "duplicate@example.com")
      })

      expect(response).toEqual({
        success: false,
        errors: "Duplicate entry - email",
      })

      unmount()
    })

    it("should return error for duplicate address", async () => {
      mockStorage.addEntry.mockRejectedValue(new Error("Duplicate entry - address"))

      const { result, unmount } = await renderUseAddressBookHook()

      let response
      await act(async () => {
        response = await result.current.addContact("Frank", VALID_ADDRESS)
      })

      expect(response).toEqual({
        success: false,
        errors: "Duplicate entry - address",
      })

      unmount()
    })

    it("should return error for duplicate name", async () => {
      mockStorage.addEntry.mockRejectedValue(new Error("Duplicate entry - name"))

      const { result, unmount } = await renderUseAddressBookHook()

      let response
      await act(async () => {
        response = await result.current.addContact("Grace", VALID_ADDRESS)
      })

      expect(response).toEqual({
        success: false,
        errors: "Duplicate entry - name",
      })

      unmount()
    })
  })

  describe("getContacts", () => {
    it("should return all contacts", async () => {
      const mockEntries: AddressEntry[] = [
        { name: "Alice", address: VALID_ADDRESS, email: "alice@example.com" },
        { name: "Bob", address: VALID_ADDRESS_2, email: "bob@example.com" },
      ]

      mockStorage.getEntries.mockResolvedValue(mockEntries)

      const { result, unmount } = await renderUseAddressBookHook()

      let contacts
      await act(async () => {
        contacts = await result.current.getContacts()
      })

      expect(contacts).toEqual(mockEntries)
      expect(mockStorage.getEntries).toHaveBeenCalled()

      unmount()
    })

    it("should return empty array when no contacts", async () => {
      mockStorage.getEntries.mockResolvedValue([])

      const { result, unmount } = await renderUseAddressBookHook()

      let contacts
      await act(async () => {
        contacts = await result.current.getContacts()
      })

      expect(contacts).toEqual([])

      unmount()
    })
  })

  describe("removeContact", () => {
    it("should remove a contact by address", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      await act(async () => {
        await result.current.removeContact(VALID_ADDRESS)
      })

      expect(mockStorage.removeEntry).toHaveBeenCalledWith(VALID_ADDRESS)

      unmount()
    })
  })

  describe("getSuggestions", () => {
    const mockEntries: AddressEntry[] = [
      { name: "Alice Anderson", address: VALID_ADDRESS, email: "alice@example.com" },
      { name: "Bob Builder", address: VALID_ADDRESS_2, email: "bob@example.com" },
      { name: "Alice Wonder", address: VALID_ADDRESS, email: "wonder@example.com" },
      { name: "Charlie", address: VALID_ADDRESS },
    ]

    beforeEach(() => {
      mockStorage.getEntries.mockResolvedValue(mockEntries)
    })

    it("should return empty array for empty input", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      let suggestions
      await act(async () => {
        suggestions = await result.current.getSuggestions({ input: "" })
      })

      expect(suggestions).toEqual([])

      unmount()
    })

    it("should filter suggestions by name prefix", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      let suggestions
      await act(async () => {
        suggestions = await result.current.getSuggestions({ input: "Ali" })
      })

      expect(suggestions).toHaveLength(2)
      expect(suggestions!.map((s: any) => s.name)).toEqual(["Alice Anderson", "Alice Wonder"])

      unmount()
    })

    it("should filter suggestions by email prefix", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      let suggestions
      await act(async () => {
        suggestions = await result.current.getSuggestions({ input: "bob" })
      })

      expect(suggestions).toHaveLength(1)
      expect(suggestions![0].name).toBe("Bob Builder")

      unmount()
    })

    it("should filter to emails only when requested", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      let suggestions
      await act(async () => {
        suggestions = await result.current.getSuggestions({
          input: "C",
          emailsOnly: true,
        })
      })

      // Charlie has no email, so should be excluded
      expect(suggestions).toHaveLength(0)

      unmount()
    })

    it("should exclude exact matches when requested", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      let suggestions
      await act(async () => {
        suggestions = await result.current.getSuggestions({
          input: "Alice Anderson",
          excludeExactMatches: true,
        })
      })

      expect(suggestions).toHaveLength(0)

      unmount()
    })

    it("should limit results to maxResults", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      let suggestions
      await act(async () => {
        suggestions = await result.current.getSuggestions({
          input: "Ali",
          maxResults: 1,
        })
      })

      expect(suggestions).toHaveLength(1)

      unmount()
    })

    it("should apply custom sort", async () => {
      const { result, unmount } = await renderUseAddressBookHook()

      let suggestions
      await act(async () => {
        suggestions = await result.current.getSuggestions({
          input: "Ali",
          customSort: (a, b) => b.name.localeCompare(a.name), // Reverse alphabetical
        })
      })

      expect(suggestions![0].name).toBe("Alice Wonder")
      expect(suggestions![1].name).toBe("Alice Anderson")

      unmount()
    })

    it("should handle errors gracefully", async () => {
      mockStorage.getEntries.mockRejectedValue(new Error("Storage error"))

      const { result, unmount } = await renderUseAddressBookHook()

      let suggestions
      await act(async () => {
        suggestions = await result.current.getSuggestions({ input: "test" })
      })

      expect(suggestions).toEqual([])

      unmount()
    })
  })
})

describe("useAddressBookSuggestions", () => {
  let mockStorage: any
  let mockGetEmailForAddress: any

  beforeEach(async () => {
    vi.clearAllMocks()

    mockStorage = {
      initialize: vi.fn().mockResolvedValue(undefined),
      addEntry: vi.fn().mockResolvedValue(undefined),
      getEntries: vi.fn().mockResolvedValue([]),
      removeEntry: vi.fn().mockResolvedValue(undefined),
    }

    const { AddressBookStorage } = await import("../../src/backend/storages/AddressBookStorage")
    vi.mocked(AddressBookStorage.get).mockReturnValue(mockStorage)

    mockGetEmailForAddress = vi.fn().mockResolvedValue(null)
    // @ts-ignore
    const { useEmailContext } = await import("../../src/contexts/useEmailContext")
    vi.mocked(useEmailContext).mockReturnValue({
      getEmailForAddress: mockGetEmailForAddress,
    } as any)
  })

  it("should return empty suggestions for empty input", async () => {
    const { result, unmount } = await renderUseAddressBookSuggestionsHook({ input: "" })

    expect(result.current.suggestions).toEqual([])
    expect(result.current.isLoading).toBe(false)
    expect(result.current.hasSuggestions).toBe(false)

    unmount()
  })

  it("should fetch and display suggestions", async () => {
    const mockEntries: AddressEntry[] = [
      { name: "Alice", address: VALID_ADDRESS, email: "alice@example.com" },
    ]

    mockStorage.getEntries.mockResolvedValue(mockEntries)

    const { result, unmount } = await renderUseAddressBookSuggestionsHook({ input: "Ali" })

    await waitFor(() => {
      expect(result.current.suggestions).toHaveLength(1)
      expect(result.current.hasSuggestions).toBe(true)
    })

    unmount()
  })

  it("should debounce suggestions", async () => {
    const mockEntries: AddressEntry[] = [
      { name: "Alice", address: VALID_ADDRESS, email: "alice@example.com" },
    ]

    mockStorage.getEntries.mockResolvedValue(mockEntries)

    const { result, unmount } = await renderUseAddressBookSuggestionsHook({
      input: "Ali",
      debounceMs: 300,
    })

    // Initially loading should be false (not triggered yet)
    expect(result.current.isLoading).toBe(false)

    // Wait for debounce
    await waitFor(
      () => {
        expect(result.current.suggestions).toHaveLength(1)
      },
      { timeout: 500 },
    )

    unmount()
  })

  it("should handle loading state", async () => {
    let resolveGetEntries: any
    mockStorage.getEntries.mockReturnValue(
      new Promise((resolve) => {
        resolveGetEntries = resolve
      }),
    )

    const { result, unmount } = await renderUseAddressBookSuggestionsHook({ input: "test" })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(true)
    })

    await act(async () => {
      resolveGetEntries([])
    })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    unmount()
  })

  it("should pass options to getSuggestions", async () => {
    const mockEntries: AddressEntry[] = [
      { name: "Alice", address: VALID_ADDRESS, email: "alice@example.com" },
      { name: "Bob", address: VALID_ADDRESS_2 },
    ]

    mockStorage.getEntries.mockResolvedValue(mockEntries)

    const { result, unmount } = await renderUseAddressBookSuggestionsHook({
      input: "A",
      emailsOnly: true,
      maxResults: 5,
    })

    await waitFor(() => {
      // Only Alice has email
      expect(result.current.suggestions).toHaveLength(1)
      expect(result.current.suggestions[0].name).toBe("Alice")
    })

    unmount()
  })

  it("should handle errors gracefully", async () => {
    mockStorage.getEntries.mockRejectedValue(new Error("Storage error"))

    const { result, unmount } = await renderUseAddressBookSuggestionsHook({ input: "test" })

    await waitFor(() => {
      expect(result.current.suggestions).toEqual([])
      expect(result.current.isLoading).toBe(false)
    })

    unmount()
  })
})
