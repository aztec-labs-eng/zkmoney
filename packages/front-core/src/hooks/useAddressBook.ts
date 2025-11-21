import { useState, useCallback, useEffect } from "react"
import { AddressBookStorage } from "src/backend"
import { AddressEntry } from "src/types"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { assert } from "ts-essentials"
import { useEmailContext } from "src/contexts"

interface AddContactError {
  addressError?: string
  emailError?: string
  nameError?: string
}

interface UseAddressBookSuggestionsOptions {
  input: string
  emailsOnly?: boolean
  excludeExactMatches?: boolean
  maxResults?: number
  debounceMs?: number
  customSort?: (a: AddressEntry, b: AddressEntry) => number
}

interface FormattedEntry extends AddressEntry {
  searchLabel: string
}

export function useAddressBook() {
  const { getEmailForAddress } = useEmailContext()

  useEffect(() => {
    const loadAddressBook = async () => {
      await AddressBookStorage.get().initialize()
    }
    loadAddressBook()
  }, [])

  const addContact = useCallback(
    async (
      name: string,
      address: string,
      email?: string,
      verified?: boolean,
    ): Promise<{ success: boolean; errors?: AddContactError }> => {
      console.log("addContact...")

      try {
        assert(name && address, "Name and Address cannot be empty.")

        const aztecAddress = AztecAddress.fromString(address)
        assert(aztecAddress, "Invalid Aztec Address")

        // Use the provided email or fetch from registry if not provided
        const contactEmail = email || (await getEmailForAddress(address))
        console.log("Using email for address:", contactEmail)

        // Create the new entry with the email and verification status
        const newEntry: AddressEntry = {
          name,
          address,
          email: contactEmail || undefined,
          verified: verified,
        }

        await AddressBookStorage.get().addEntry(newEntry)
        console.log("Contact added successfully:", newEntry)
        return { success: true }
      } catch (error) {
        console.error("Failed to add contact:", error)

        const errors: AddContactError = {}

        if (error instanceof Error && error.message.includes("Duplicate entry - email")) {
          errors.emailError = "A contact with this email already exists"
        } else if (error instanceof Error && error.message.includes("Duplicate entry - address")) {
          errors.addressError = "A contact with this address already exists"
        } else if (error instanceof Error && error.message.includes("Duplicate entry - name")) {
          errors.nameError = "A contact with this name already exists"
        } else if (error instanceof Error && error.message.includes("Invalid Aztec Address")) {
          errors.addressError = "Invalid address format"
        } else {
          errors.addressError = "Failed to add contact"
        }

        return { success: false, errors }
      }
    },
    [getEmailForAddress],
  )

  const getContacts = useCallback(async () => {
    return await AddressBookStorage.get().getEntries()
  }, [])

  const removeContact = useCallback(async (address: string) => {
    await AddressBookStorage.get().removeEntry(address)
  }, [])

  const getSuggestions = useCallback(
    async ({
      input,
      emailsOnly = false,
      excludeExactMatches = false,
      maxResults = 10,
      customSort,
    }: Omit<UseAddressBookSuggestionsOptions, "debounceMs">) => {
      if (!input.trim()) {
        return []
      }

      try {
        const allEntries = await AddressBookStorage.get().getEntries()

        // Apply initial filters
        let filteredEntries = allEntries

        // Filter to emails only if requested
        if (emailsOnly) {
          filteredEntries = filteredEntries.filter((entry) => entry.email)
        }

        // Add search labels and apply search filtering
        const entriesWithLabels: FormattedEntry[] = filteredEntries
          .map((entry) => ({
            ...entry,
            searchLabel: entry.email
              ? `${entry.name} (${entry.email})`.toLowerCase()
              : entry.name.toLowerCase(),
          }))
          .filter((entry) => {
            const inputLower = input.toLowerCase()

            // Check if name starts with input
            if (entry.name.toLowerCase().startsWith(inputLower)) {
              return true
            }

            // Check if email starts with input (if entry has email)
            if (entry.email && entry.email.toLowerCase().startsWith(inputLower)) {
              return true
            }

            return false
          })

        // Exclude exact matches if requested
        if (excludeExactMatches) {
          filteredEntries = entriesWithLabels.filter((entry) => {
            if (emailsOnly && entry.email) {
              return entry.email !== input
            }
            return entry.name !== input
          })
        } else {
          filteredEntries = entriesWithLabels
        }

        // Apply custom sorting or default
        if (customSort) {
          filteredEntries.sort(customSort)
        }

        // Limit results
        const limitedResults = filteredEntries.slice(0, maxResults)

        return limitedResults
      } catch (error) {
        console.error("Error filtering address book suggestions:", error)
        return []
      }
    },
    [],
  )

  return {
    addContact,
    getContacts,
    removeContact,
    getSuggestions,
  }
}

// Hook for components that need live suggestions with debouncing
export function useAddressBookSuggestions(options: UseAddressBookSuggestionsOptions) {
  const { getSuggestions } = useAddressBook()
  const [suggestions, setSuggestions] = useState<AddressEntry[]>([])
  const [isLoading, setIsLoading] = useState(false)

  const {
    input,
    emailsOnly = false,
    excludeExactMatches = false,
    maxResults = 10,
    debounceMs = 0,
    customSort,
  } = options

  useEffect(() => {
    if (!input.trim()) {
      setSuggestions([])
      return
    }

    const timeoutId = setTimeout(async () => {
      setIsLoading(true)

      try {
        const results = await getSuggestions({
          input,
          emailsOnly,
          excludeExactMatches,
          maxResults,
          customSort,
        })
        setSuggestions(results)
      } catch (error) {
        console.error("Error getting address book suggestions:", error)
        setSuggestions([])
      } finally {
        setIsLoading(false)
      }
    }, debounceMs)

    return () => clearTimeout(timeoutId)
  }, [input, emailsOnly, excludeExactMatches, maxResults, debounceMs, customSort, getSuggestions])

  return {
    suggestions,
    isLoading,
    hasSuggestions: suggestions.length > 0,
  }
}
