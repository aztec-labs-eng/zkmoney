/** Pure view logic for the header search dropdown. Kept UI-free so vitest covers it. */
import type { ContactRow } from "@obsidion/front-core"
import { filterContacts, type InlinePanelState } from "../contacts/contactsView"

export type HeaderSearchState =
  | { kind: "closed" }
  | { kind: "results"; contacts: ContactRow[]; nonContactTag: string | null }
  | { kind: "loading" }
  | { kind: "not-found" }

/**
 * Dropdown content for a query: saved contacts match loosely (any substring of name or tag, L1
 * wallet rows excluded — search finds zk.money users); a non-contact surfaces only when the
 * registry resolved the exact typed tag. Both can show at once. With neither, the pending registry
 * lookup shows as loading and everything else is the not-found empty state.
 */
export function headerSearchState(
  contacts: ContactRow[],
  query: string,
  panel: InlinePanelState,
): HeaderSearchState {
  if (!query.trim().replace(/^@/, "")) return { kind: "closed" }
  const matches = filterContacts(contacts, query).filter((c) => c.addressKind !== "ethereum-l1")
  const nonContactTag = panel.kind === "add-offer" ? panel.tag : null
  if (matches.length > 0 || nonContactTag) {
    return { kind: "results", contacts: matches, nonContactTag }
  }
  if (panel.kind === "looking-up") return { kind: "loading" }
  return { kind: "not-found" }
}
