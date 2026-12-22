/** The one line that says whether the tab may close for an operation, read off its record. */
import type { TabLine as TabLineState } from "@obsidion/wallet-features/operations/operations"
import { useTabLine } from "@obsidion/wallet-features/flows/operations/useOperations"
import { useOpenSession } from "../../session/session"

/** A visitor's page is not a wallet tab to them. */
export type TabPlace = "tab" | "page"

export function tabLineText(line: TabLineState, place: TabPlace = "tab"): string {
  return line === "keep"
    ? `Keep this ${place} open until it's sent`
    : `Sent · You can close this ${place}`
}

export function TabLine({
  operationId,
  place,
  keepOnly,
}: {
  operationId: string | undefined
  place?: TabPlace
  /** Says nothing once the tab may close, where the user's next step is in it. */
  keepOnly?: boolean
}) {
  const line = useTabLine(useOpenSession(), operationId)
  return line && !(keepOnly && line === "safe") ? (
    <span className={`ww-tabline ww-tabline--${line}`}>{tabLineText(line, place)}</span>
  ) : null
}
