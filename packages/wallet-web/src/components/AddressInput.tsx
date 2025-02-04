import React, { useState, useEffect } from "react"
import { AutocompleteInput } from "./AutocompleteInput"
import { AddressBookService, AddressEntry } from "src/backend"
import { useAccountContext } from "src/contexts/useAccountContext"
import { CompleteAddress } from "@aztec/circuits.js"

export const AddressInput: React.FC<{
  value: { label: string; value: string }
  onChange: (value: { label: string; value: string }) => void
  placeholder?: string
  disabled?: boolean
}> = ({ value, onChange, placeholder = "Enter address", disabled = false }) => {
  const [suggestions, setSuggestions] = useState<{ label: string; value: string }[]>([])

  const { kernelAccount } = useAccountContext()
  const walletAddress = kernelAccount?.getAddress().toString()

  const { accountStorage } = useAccountContext()

  const [accounts, setAccounts] = useState<{ address: string; name: string }[]>([])

  useEffect(() => {
    const loadAccounts = async () => {
      if (!accountStorage) return

      const loadedAccounts = accountStorage.getAccounts()
      const accounts = await Promise.all(
        loadedAccounts.map(async (acc) => ({
          address: (await CompleteAddress.fromString(acc.address.toString())).address.toString(),
          name: acc.name,
        })),
      )
      setAccounts(accounts)
    }
    loadAccounts()
  }, [accountStorage])

  useEffect(() => {
    const fetchSuggestions = () => {
      const addressBookService = new AddressBookService()
      const entries: AddressEntry[] = addressBookService.getEntries(walletAddress as string)
      setSuggestions([
        ...accounts.map((acc) => ({
          label: acc.name,
          value: acc.address,
        })),
        ...entries.map((entry) => ({
          label: entry.name,
          value: entry.address,
        })),
      ])
    }

    fetchSuggestions()
  }, [accounts])

  return (
    <AutocompleteInput
      value={value}
      onChange={onChange}
      suggestions={suggestions}
      placeholder={placeholder}
      disabled={disabled}
    />
  )
}
