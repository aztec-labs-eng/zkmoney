import type { Contact } from "@obsidion/front-core/headless"

type Named = Pick<Contact, "name" | "tag">

export function l2ContactLabel(entry: Named): string | undefined {
  const name = entry.name.trim()
  if (!name || !entry.tag || name === entry.tag || /^0x[0-9a-f]+$/i.test(name)) return undefined
  return name
}

const bare = (tag: string) => tag.trim().replace(/^@/, "").toLowerCase()

export function savedTagName(tag: string, contacts: readonly Named[]): string | undefined {
  const saved = contacts.find((c) => !!c.tag && bare(c.tag) === bare(tag))
  return saved && l2ContactLabel(saved)
}

export const savedTag = (tag: string, contacts: readonly Pick<Contact, "tag">[]): boolean =>
  contacts.some((c) => !!c.tag && bare(c.tag) === bare(tag))

export function payeeName(contacts: readonly Named[], tag: string): string {
  return savedTagName(tag, contacts) ?? `@${bare(tag)}`
}
