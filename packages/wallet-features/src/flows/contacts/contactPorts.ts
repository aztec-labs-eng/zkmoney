/** What the chain scans read and write of the contact book. */

import { bestEffort } from "@obsidion/core/errors"
import {
  approvedContactTags,
  contactRowFromEntry,
  isPaymentContactEntry,
  tagVouched,
  type Contact,
  type Contacts,
  type ContactsByL2,
} from "@obsidion/front-core/headless"

/** The book, read once. */
type ContactReads = { all(): Promise<readonly Contact[]> }

/**
 * Contact lookup, auto-add, and promotion for transfer attribution. The lookup names only a contact
 * whose tag the Registry vouched for at that address: a scanned code's unconfirmed tag never labels
 * a transfer the scanner files. `registerL2` adds a verified counterparty (tag registry-resolved
 * and proven against the on-chain event) via the idempotent `mergeContact`, skipping tags or
 * names that collide with a `pending-handshake` row so a transfer never finishes a handshake the
 * user is still waiting on. Both sends and receives save a full contact: whoever pays the user is
 * most likely someone they know, and the user can delete them. `approveL2` promotes an existing
 * `autoAdded` row by address via `approveContact`.
 */
export function createContactsByL2(
  contacts: ContactReads & Pick<Contacts, "mergeContact" | "approveContact">,
): ContactsByL2 {
  const normalizeName = (name: string) => name.trim().replace(/\s+/g, "").toLowerCase()
  return {
    async findByL2Address(addr: string): Promise<{ tag: string; autoAdded?: boolean } | null> {
      const needle = addr.toLowerCase()
      const match = (await bestEffort("contact.unavailable", contacts.all()))?.find(
        (e) =>
          e.tag &&
          (e.addressKind ?? "aztec-l2") === "aztec-l2" &&
          e.address.toLowerCase() === needle &&
          tagVouched(e),
      )
      return match?.tag ? { tag: match.tag, ...(match.autoAdded && { autoAdded: true }) } : null
    },
    async registerL2({ tag, l2Address }: { tag: string; l2Address: string }): Promise<void> {
      // A stranger who claims a tag the user is mid-handshake with could otherwise take over that
      // contact by sending dust: the merge REPLACES a pending row on a tag/name collision.
      const tagNeedle = tag.toLowerCase()
      const nameNeedle = normalizeName(tag)
      const entries = await bestEffort("unknown", contacts.all())
      if (!entries) return
      const collidesWithPending = entries.some(
        (e) =>
          (e.addressKind as string | undefined) === "pending-handshake" &&
          ((e.tag ?? "").toLowerCase() === tagNeedle || normalizeName(e.name ?? "") === nameNeedle),
      )
      if (collidesWithPending) return

      await contacts.mergeContact({
        name: tag,
        address: l2Address,
        addressKind: "aztec-l2",
        tag,
        verified: true,
      })
    },
    async approveL2(l2Address: string): Promise<void> {
      await contacts.approveContact(l2Address)
    },
  }
}

/** Whether the user takes requests from `tag`: with the Settings toggle off, only contacts they added. */
export async function admitsRequester(
  contacts: ContactReads,
  allowNonContacts: boolean,
  tag: string,
): Promise<boolean> {
  if (allowNonContacts) return true
  const rows = (await contacts.all()).filter(isPaymentContactEntry).map(contactRowFromEntry)
  return approvedContactTags(rows).has(tag.toLowerCase())
}
