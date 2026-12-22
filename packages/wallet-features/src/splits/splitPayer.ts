import type { ContactRow } from "@obsidion/front-core/headless"
import { payeeName } from "../contactName"

export function taggedPayerName(tag: string, contacts: readonly ContactRow[]): string {
  return payeeName(contacts, tag)
}

export function isSavedPayerTag(tag: string, contacts: readonly ContactRow[]): boolean {
  return contacts.some((c) => c.addressKind === "aztec-l2" && c.tag.toLowerCase() === tag)
}
