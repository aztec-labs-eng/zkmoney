/** Pure view logic for the Receive flow. Kept UI-free so vitest covers it. */
import type { ContactRow } from "@obsidion/front-core"

/**
 * Rows for the entry modal's "Recent contacts" group: zk.money contacts only — a request needs an
 * L2 recipient. The directory carries no interaction recency, so list order stands in.
 */
export function recentContacts(contacts: ContactRow[], limit = 4): ContactRow[] {
  return contacts.filter((c) => c.addressKind === "aztec-l2").slice(0, limit)
}
