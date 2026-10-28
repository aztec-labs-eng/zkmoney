/**
 * Who each roster slot is, for every place the split-link view puts a member next to an amount or
 * a state. Pure so vitest covers it without the asset layer.
 */
import type { PaylinkParams } from "@obsidion/sdk"

/** Anything with a tagged L2 address: `ContactRow` and stored `Contact` both fit. */
export interface MemberContactLike {
  tag?: string
  name?: string
  address?: string
  addressKind?: string
}

export interface MemberLabel {
  slot: number
  /** "You", "Name @tag", "@tag", or a short address. Never a bare index. */
  label: string
  tag: string | null
  isYou: boolean
}

function shortAddress(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

/**
 * Who each roster slot is, for display: the user's own slot reads "You"; otherwise a contact
 * with that address (name + @tag), else the fragment's tag for the slot, else a short address.
 */
export function resolveMemberLabels(
  params: Pick<PaylinkParams, "members" | "memberTags">,
  contacts: MemberContactLike[],
  me: string,
): MemberLabel[] {
  const members = params.members ?? []
  const tags = params.memberTags?.length === members.length ? params.memberTags : undefined
  return members.map((m, slot) => {
    const address = m.toString()
    if (address.toLowerCase() === me.toLowerCase())
      return { slot, label: "You", tag: null, isYou: true }
    const contact = contacts.find(
      (c) =>
        c.tag &&
        (c.addressKind ?? "aztec-l2") === "aztec-l2" &&
        c.address?.toLowerCase() === address.toLowerCase(),
    )
    const tag = contact?.tag ?? tags?.[slot] ?? null
    if (!tag) return { slot, label: shortAddress(address), tag: null, isYou: false }
    const name = contact?.name?.trim()
    const label = name && name.toLowerCase() !== tag.toLowerCase() ? `${name} @${tag}` : `@${tag}`
    return { slot, label, tag, isYou: false }
  })
}
