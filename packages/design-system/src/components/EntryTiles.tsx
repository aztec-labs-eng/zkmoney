import type { ReactNode } from "react"

/**
 * A row of entry tiles, each a one-row `MenuList`, as Requests and Paylinks under Wallet's and
 * Activity's lists. Every tile takes the tallest tile's height, and its row fills it, so the press and
 * hover surface covers the whole tile and the content sits centered.
 */
export function EntryTiles({ children }: { children: ReactNode }) {
  return <div className="zkm-entry-tiles">{children}</div>
}
