import { truncateMiddle } from "@obsidion/front-core"
import { ImageSourcePropType, ImageURISource } from "react-native"

export { truncateMiddle }

export const formatNumber = (num: number, decimals = 2, commas = true) => {
  if (commas) {
    return num.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })
  } else {
    return num.toFixed(decimals)
  }
}

export const getInitials = (name: string) => {
  return name.charAt(0).toUpperCase()
}

export const getAlias = (address: string, _type: "recipient" | "sender"): string => {
  return truncateMiddle(address, 12)
}

export const getAccountAlias = (address: string): string => {
  return truncateMiddle(address, 12)
}

export const formatTimestamp = (timestamp: number) => {
  const date = new Date(timestamp)
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  })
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
  source?: string | ImageSourcePropType,
): ImageSourcePropType | undefined => {
  if (!source) return undefined

  if (typeof source === "string") {
    return { uri: source } as ImageURISource
  }

  return source
}

export const displaySymbol = (symbol: string) => symbol
