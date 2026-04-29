import { useState, useCallback, useEffect } from "react"
import { AddressBookStorage } from "src/backend"
import { AddressEntry, AddressEntryAvatar, AddressEntryL1Wallet, AddressKind } from "src/types"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { useEmailContext } from "src/contexts"
import { addContactSchema } from "src/utils"
import z from "zod"

interface AddContactResponse {
  success: boolean
  errors?: string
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

interface AddContactOptions {
  addressKind?: AddressKind
  avatar?: AddressEntryAvatar
  l1Wallet?: AddressEntryL1Wallet
}

export function useAddressBook() {
  const { getEmailForAddress } = useEmailContext()

  const initialize = useCallback(async () => {
    await AddressBookStorage.get().initialize()
  }, [])

  useEffect(() => {
    initialize().catch(console.error)
  }, [initialize])

  const addContact = useCallback(
    async (
      name: string,
      address: string,
      email?: string,
      verified?: boolean,
      tag?: string,
      options: AddContactOptions = {},
    ): Promise<AddContactResponse> => {
      console.log("addContact...")

      try {
        // Validate inputs using Zod schema
        const validatedData = addContactSchema.parse({
          name,
          address,
          email,
          verified,
          tag,
          ...options,
        })

        // Use the provided email or fetch from registry if not provided
        const contactEmail =
          validatedData.addressKind === "ethereum-l1"
            ? validatedData.email
            : validatedData.email || (await getEmailForAddress(address))
        console.log("Using email for address:", contactEmail)

        // Create the new entry with the email and verification status
        const newEntry: AddressEntry = {
          name: validatedData.name,
          address: validatedData.address,
          email: contactEmail || undefined,
          verified: validatedData.verified,
          tag: validatedData.tag,
          ...(validatedData.addressKind ? { addressKind: validatedData.addressKind } : {}),
          ...(validatedData.avatar ? { avatar: validatedData.avatar } : {}),
          ...(validatedData.l1Wallet ? { l1Wallet: validatedData.l1Wallet } : {}),
        }

        await AddressBookStorage.get().addEntry(newEntry)
        console.log("Contact added successfully:", newEntry)
        return { success: true }
      } catch (error: any) {
        console.error("Failed to add contact:", error)

        // Handle Zod validation errors
        if (error instanceof z.ZodError) {
          const zodErrors = error.flatten().fieldErrors
          // Get the first error message from any field
          const firstError =
            zodErrors.name?.[0] ||
            zodErrors.address?.[0] ||
            zodErrors.email?.[0] ||
            zodErrors.l1Wallet?.[0] ||
            "Validation failed"
          return { success: false, errors: firstError }
        }
        return { success: false, errors: error.message }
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
    initialize,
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
