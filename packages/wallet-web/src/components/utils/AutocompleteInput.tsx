import React, { useState } from "react"
import { Loader2 } from "lucide-react"

interface AutocompleteInputProps {
  value: { label: string; value: string }
  onChange: (value: { label: string; value: string }) => void
  suggestions: { label: string; value: string }[]
  disabled?: boolean
  placeholder?: string
  onSuggestionSelect?: (suggestion: { label: string; value: string }) => Promise<void>
  isValidating?: boolean
}

export const AutocompleteInput: React.FC<AutocompleteInputProps> = ({
  value,
  onChange,
  suggestions,
  disabled = false,
  placeholder = "",
  onSuggestionSelect,
  isValidating = false,
}) => {
  const [filteredSuggestions, setFilteredSuggestions] = useState<
    { label: string; value: string }[]
  >([])
  const [showSuggestions, setShowSuggestions] = useState(false)

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputValue = e.target.value
    onChange({ label: inputValue, value: inputValue })

    if (inputValue) {
      const filtered = suggestions.filter((suggestion) => {
        const lowerInput = inputValue.toLowerCase()
        const lowerLabel = suggestion.label.toLowerCase()

        // Check if name starts with input
        if (lowerLabel.startsWith(lowerInput)) {
          return true
        }

        // Check if there's an email part and if it starts with input
        const emailMatch = lowerLabel.match(/\(([^)]+)\)/)
        if (emailMatch && emailMatch[1].trim().startsWith(lowerInput)) {
          return true
        }

        return false
      })

      setFilteredSuggestions(filtered)
      setShowSuggestions(true)
    } else {
      setShowSuggestions(false)
    }
  }

  const handleSuggestionClick = async (suggestion: { label: string; value: string }) => {
    if (onSuggestionSelect) {
      await onSuggestionSelect(suggestion)
    } else {
      onChange(suggestion)
    }
    setShowSuggestions(false)
  }

  return (
    <div className="relative">
      <input
        type="text"
        value={value.label}
        onChange={handleChange}
        disabled={disabled}
        placeholder={placeholder}
        className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
      />
      {isValidating && (
        <div className="absolute right-2 top-1/2 transform -translate-y-1/2">
          <Loader2 className="w-4 h-4 animate-spin text-gray-500 dark:text-gray-400" />
        </div>
      )}
      {showSuggestions && filteredSuggestions.length > 0 && (
        <ul className="absolute z-10 w-full max-h-40 overflow-y-auto bg-white dark:bg-gray-600 border border-gray-300 dark:border-gray-500 rounded-md mt-1">
          {filteredSuggestions.map((suggestion, index) => (
            <li
              key={index}
              onClick={() => handleSuggestionClick(suggestion)}
              className="p-2 cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-600 text-gray-900 dark:text-gray-100"
            >
              {suggestion.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
