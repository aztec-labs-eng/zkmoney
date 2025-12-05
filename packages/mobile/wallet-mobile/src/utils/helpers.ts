

import { ImageSourcePropType, ImageURISource } from "react-native"

// Truncates the middle of a string to a given length
export const truncateMiddle = (str: string, maxLength = 20) => {
  if (str.length <= maxLength) return str

  // Reserve 3 characters for the "..."
  const charsToShow = maxLength - 3
  const startChars = Math.ceil(charsToShow / 2)
  const endChars = Math.floor(charsToShow / 2)

  const start = str.slice(0, startChars)
  const end = str.slice(-endChars)
  return `${start}...${end}`
}

// Formats a number to a given number of decimal places
export const formatNumber = (num: number, decimals = 2, commas = true) => {
  if (commas) {
    return num.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
  } else {
    return num.toFixed(decimals)
  }
}

export const getInitials = (name: string) => {
  return name.charAt(0).toUpperCase()
}


export const getAlias = (address: string, type: "recipient" | "sender"): string => {
  // TODO: Some code to get the alias of the person
  if (type === "recipient") {
    return "niall"
  } else {
    return "niall"
  }
}

export const getAccountAlias = (address: string): string => {
  // TODO: Some code to get the alias of the account
  return "primary"
}

export const formatDate = (dateString: string) => {
  const date = new Date(dateString)
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  })
}

export const resolveImageSource = (
  source?: string | ImageSourcePropType
): ImageSourcePropType | undefined => {
  if (!source) return undefined

  if (typeof source === "string") {
    return { uri: source } as ImageURISource
  }

  return source
}
