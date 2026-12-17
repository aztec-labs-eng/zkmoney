/** How the wallet names a zk.money tag: by the name the account saved for it, else by the @tag. */
import type { Contact } from "@obsidion/front-core/headless"

type Named = Pick<Contact, "name" | "tag">

/** The name a user gave a zk.money contact, if any. A contact saves under its tag, and a connect
 *  can save one under its messaging address before the tag resolves; neither is a rename. */
export function l2ContactLabel(entry: Named): string | undefined {
  const name = entry.name.trim()
  if (!name || !entry.tag || name === entry.tag || /^0x[0-9a-f]+$/i.test(name)) return undefined
  return name
}

const bare = (tag: string) => tag.trim().replace(/^@/, "").toLowerCase()

/** The name the account saved for a zk.money tag, if it saved one. */
export function savedTagName(tag: string, contacts: readonly Named[]): string | undefined {
  const saved = contacts.find((c) => !!c.tag && bare(c.tag) === bare(tag))
  return saved && l2ContactLabel(saved)
}

/** Whether the account saved a contact under a zk.money tag. */
export const savedTag = (tag: string, contacts: readonly Pick<Contact, "tag">[]): boolean =>
  contacts.some((c) => !!c.tag && bare(c.tag) === bare(tag))

/** A payee as a pay sheet names them: the name the user saved for their tag, else the @tag. */
export function payeeName(contacts: readonly Named[], tag: string): string {
  return savedTagName(tag, contacts) ?? `@${bare(tag)}`
}
