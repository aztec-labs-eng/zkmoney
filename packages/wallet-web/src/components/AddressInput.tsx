import React, { useState, useEffect } from "react"
import { AutocompleteInput } from "./AutocompleteInput"
import { AccountStorage } from "src/backend"
import { useAccountContext } from "src/contexts/useAccountContext"
import { compAddrToAztecAddrStr } from "src/utils"
import { useAddressBookSuggestions } from "src/hooks"

export const AddressInput: React.FC<{
  value: { label: string; value: string }
  onChange: (value: { label: string; value: string }) => void
  placeholder?: string
  disabled?: boolean
  onSuggestionSelect?: (suggestion: { label: string; value: string }) => Promise<void>
  isValidating?: boolean
}> = ({
  value,
  onChange,
  placeholder = "Enter address",
  disabled = false,
  onSuggestionSelect,
  isValidating = false,
}) => {
  const { obsidionAccount } = useAccountContext()
  const [accounts, setAccounts] = useState<{ address: string; name: string }[]>([])

  // Get address book suggestions (all entries, not just emails)
  const { suggestions: addressBookSuggestions } = useAddressBookSuggestions({
    input: value.label,
    emailsOnly: false, // Include all entries for AddressInput
    excludeExactMatches: false,
    maxResults: 20,
  })

  // Combine accounts and address book suggestions
  const allSuggestions = [
    ...accounts.map((acc) => ({
      label: acc.name,
      value: acc.address,
    })),
    ...addressBookSuggestions.map((entry) => ({
      label: entry.email ? `${entry.name} (${entry.email})` : entry.name,
      value: entry.address,
    })),
  ]

  useEffect(() => {
    const loadAccounts = async () => {
      if (!obsidionAccount) return

      const loadedAccounts = AccountStorage.getAccounts()
      const accounts = await Promise.all(
        loadedAccounts.map(async (acc) => ({
          address: await compAddrToAztecAddrStr(acc.completeAddress),
          name: acc.name,
        })),
      )
      setAccounts(accounts)
    }
    loadAccounts()
  }, [obsidionAccount])

  return (
    <AutocompleteInput
      value={value}
      onChange={onChange}
      suggestions={allSuggestions}
      placeholder={placeholder}
      disabled={disabled}
      onSuggestionSelect={onSuggestionSelect}
      isValidating={isValidating}
    />
  )
}
