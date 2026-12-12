// hermes-check: skipped until S9 -- ZKM-2271
/** How the split screens name a payer. */
import type { ContactRow } from "@obsidion/front-core/headless"
import { savedTagName } from "../contacts/contactsView"

/** A tagged payer by the name the account saved them under, else by their @tag. */
export function taggedPayerName(tag: string, contacts: readonly ContactRow[]): string {
  return savedTagName(tag, contacts) ?? `@${tag.replace(/^@/, "")}`
}
