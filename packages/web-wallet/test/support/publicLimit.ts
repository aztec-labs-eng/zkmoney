import { PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"

export const LIMIT = PUBLIC_TX_LIMIT_USD

export const grouped = (n: number, cents = false) =>
  n.toLocaleString("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 })

export const LIMIT_USD = `$${grouped(LIMIT)}`

export const typed = (n: number) => String(Number(n.toFixed(2)))
