// hermes-check: skipped until S9 -- ZKM-2271
/** How the split screens name a payer. */
import type { ContactRow } from "@obsidion/front-core/headless"
import { contactDisplayName } from "../contacts/contactsView"

/** A tagged payer by the name the account saved them under, else by their @tag. */
export function taggedPayerName(tag: string, contacts: readonly ContactRow[]): string {
  const contact = contacts.find((c) => c.addressKind === "aztec-l2" && c.tag.toLowerCase() === tag)
  return contact ? contactDisplayName(contact) : `@${tag}`
}

/** Whether a split payer's tag is a saved zk.money contact. */
export function isSavedPayerTag(tag: string, contacts: readonly ContactRow[]): boolean {
  return contacts.some((c) => c.addressKind === "aztec-l2" && c.tag.toLowerCase() === tag)
}
