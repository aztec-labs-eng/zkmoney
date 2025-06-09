import { useState, useEffect, useMemo } from "react"
import { AddressBookService } from "src/backend/services/AddressBookService"
import { AddressEntry } from "src/types"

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

export function useAddressBookSuggestions({
  input,
  emailsOnly = false,
  excludeExactMatches = false,
  maxResults = 10,
  debounceMs = 0,
  customSort,
}: UseAddressBookSuggestionsOptions) {
  const [suggestions, setSuggestions] = useState<AddressEntry[]>([])
  const [isLoading, setIsLoading] = useState(false)

  // Create a single instance of AddressBookService
  const addressBookService = useMemo(() => new AddressBookService(), [])

  useEffect(() => {
    if (!input.trim()) {
      setSuggestions([])
      return
    }

    const timeoutId = setTimeout(() => {
      setIsLoading(true)

      try {
        const allEntries = addressBookService.getEntries()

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

        setSuggestions(limitedResults)
      } catch (error) {
        console.error("Error filtering address book suggestions:", error)
        setSuggestions([])
      } finally {
        setIsLoading(false)
      }
    }, debounceMs)

    return () => clearTimeout(timeoutId)
  }, [
    input,
    emailsOnly,
    excludeExactMatches,
    maxResults,
    debounceMs,
    customSort,
    addressBookService,
  ])

  return {
    suggestions,
    isLoading,
    hasSuggestions: suggestions.length > 0,
  }
}
