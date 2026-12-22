// hermes-check: skipped until S9 -- ZKM-2271
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import {
  normalizeTag,
  recentContacts,
  type ContactActivitySources,
  type ContactRow,
} from "@obsidion/front-core/headless"

export function recentPeople(
  contacts: readonly ContactRow[],
  sources: ContactActivitySources,
  limit: number,
): ContactRow[] {
  const savedTags = new Set(
    contacts.flatMap((c) => (c.addressKind === "ethereum-l1" ? [] : [c.tag])),
  )
  const unsaved = new Map<string, ContactRow>()
  const add = (rawTag: string | undefined, address?: string) => {
    const tag = rawTag && !/^0x/i.test(rawTag) ? normalizeTag(rawTag) : null
    if (!tag || savedTags.has(tag)) return
    const known = unsaved.get(tag)
    if (known) {
      if (!known.address && address) known.address = address
      return
    }
    unsaved.set(tag, { id: tag, name: tag, tag, address: address ?? "", addressKind: "aztec-l2" })
  }
  for (const tx of sources.transactions ?? []) {
    if (!("token" in tx) || !tx.token) continue
    if (tx.action === "send" && "toTag" in tx) add(tx.toTag, tx.to)
    if (tx.action === "receive" && "from" in tx) add(tx.from, tx.senderL2Address)
  }
  for (const request of sources.requests ?? []) {
    if (request.kind !== "link" && request.direction !== "incoming") add(request.contactTag)
  }

  const recent = recentContacts([...contacts, ...unsaved.values()], sources, limit)
  const listed = new Set(recent.map((row) => row.id))
  const fill = contacts
    .filter((c) => !listed.has(c.id))
    .slice(0, Math.max(0, limit - recent.length))
  return [...recent, ...fill]
}

export function holdOrder(
  shown: readonly ContactRow[],
  latest: readonly ContactRow[],
  contacts: readonly ContactRow[],
  limit: number,
): readonly ContactRow[] {
  const byId = new Map([...contacts, ...latest].map((row) => [row.id, row]))
  const kept = shown.map((row) => byId.get(row.id) ?? row)
  const ids = new Set(shown.map((row) => row.id))
  const next = [...kept, ...latest.filter((row) => !ids.has(row.id))].slice(0, limit)
  return next.length === shown.length && next.every((row, i) => row === shown[i]) ? shown : next
}
