import { useCallback, useEffect, useMemo, useState } from "react"
import { AddressBookStorage } from "@obsidion/front-core"
import { useFocusEffect } from "expo-router"

export interface ContactRow {
  id: string
  name: string
  tag: string
  address: string
}

const SEED_CONTACTS = [
  {
    name: "Maria Teixeira",
    tag: "maria",
    address: "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138",
  },
  {
    name: "Theo",
    tag: "theo",
    address: "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12",
  },
  {
    name: "Simply Jack",
    tag: "simply-jack",
    address: "0x2393af26aa7ac639592ba4464e41ee8d28e2f138d186380922a740206fb38b4d",
  },
] as const

/**
 * Mobile-side contacts directory built on top of `AddressBookStorage` from
 * `@obsidion/sdk`. The storage exposes async accessors; this hook adds:
 *
 *   - `useState<ContactRow[]>` cache so the UI re-renders on add/refresh
 *   - `contactsJson` derivation in the `@${tag}.zk.money` shape the SwiftUI
 *     bridge expects
 *   - Tab-focus-driven refresh via `useFocusEffect`
 *   - Idempotent seeding of `SEED_CONTACTS` on mount (Maria / Theo / Simply Jack)
 *   - `lookup(tag)` accessor for resolving an address by bare tag
 */
export function useContactsDirectory() {
  const [contacts, setContacts] = useState<ContactRow[]>([])

  const refresh = useCallback(async () => {
    const entries = await AddressBookStorage.get().getEntries()
    const rows: ContactRow[] = entries
      .filter((e) => e.tag && e.address)
      .map((e) => ({
        id: e.tag!,
        name: e.name,
        tag: e.tag!,
        address: e.address!,
      }))
    setContacts(rows)
  }, [])

  // Seed dev contacts into AddressBookStorage (idempotent). Critically the
  // address fields are what makes the chat-history filter find a real contact.
  useEffect(() => {
    const seedAndLoad = async () => {
      const addressBook = AddressBookStorage.get()
      await addressBook.initialize()
      const entries = await addressBook.getEntries()
      for (const contact of SEED_CONTACTS) {
        const existing = entries.find((entry) => entry.tag === contact.tag)
        if (!existing) {
          try {
            await addressBook.addEntry({
              name: contact.name,
              address: contact.address,
              tag: contact.tag,
            })
          } catch {}
        }
      }
      await refresh()
    }
    seedAndLoad().catch(console.warn)
  }, [refresh])

  useFocusEffect(
    useCallback(() => {
      refresh().catch(console.warn)
    }, [refresh]),
  )

  const contactsJson = useMemo(
    () =>
      JSON.stringify(
        contacts.map((c) => ({
          id: c.id,
          name: c.name,
          tag: `@${c.tag}.zk.money`,
        })),
      ),
    [contacts],
  )

  const lookup = useCallback(
    (tag: string): ContactRow | undefined => contacts.find((c) => c.tag === tag),
    [contacts],
  )

  return { contacts, contactsJson, refresh, lookup }
}
