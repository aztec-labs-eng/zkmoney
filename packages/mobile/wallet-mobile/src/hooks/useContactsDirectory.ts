import { useCallback, useEffect, useMemo, useState } from "react"
import { ContactStorage } from "@obsidion/front-core"
import { useFocusEffect } from "expo-router"

export interface ContactRow {
  id: string
  name: string
  tag: string
  address: string
  addressKind: "aztec-l2" | "ethereum-l1"
  provider?: string
  provenance?: "deposit-attested" | "saved-recipient"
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

export function isPaymentContactEntry(entry: AddressEntry): boolean {
  const addressKind = entry.addressKind ?? "aztec-l2"
  if (!entry.address) return false
  return addressKind === "ethereum-l1" || !!entry.tag
}

function truncateAddress(address: string): string {
  if (address.length <= 12) return address
  return `${address.slice(0, 6)}...${address.slice(-4)}`
}

export function contactRowFromEntry(entry: AddressEntry): ContactRow {
  const addressKind = entry.addressKind ?? "aztec-l2"
  const tag = addressKind === "ethereum-l1" ? truncateAddress(entry.address) : entry.tag!

  return {
    id: addressKind === "ethereum-l1" ? `l1:${entry.address.toLowerCase()}` : entry.tag!,
    name: entry.name,
    tag,
    address: entry.address,
    addressKind,
    provider: entry.l1Wallet?.provider,
    provenance: entry.l1Wallet?.provenance,
  }
}

export function contactsToNativeJson(contacts: ContactRow[]): string {
  return JSON.stringify(
    contacts.map((c) => ({
      id: c.id,
      name: c.name,
      tag: c.addressKind === "ethereum-l1" ? c.tag : `@${c.tag}.zk.money`,
      address: c.address,
      addressKind: c.addressKind,
      provider: c.provider,
      provenance: c.provenance,
    })),
  )
}

function truncateAddress(address: string): string {
  if (address.length <= 12) return address
  return `${address.slice(0, 6)}...${address.slice(-4)}`
}

export function contactRowFromEntry(entry: AddressEntry): ContactRow {
  const addressKind = entry.addressKind ?? "aztec-l2"
  const tag = addressKind === "ethereum-l1" ? truncateAddress(entry.address) : entry.tag!

  return {
    id: addressKind === "ethereum-l1" ? `l1:${entry.address.toLowerCase()}` : entry.tag!,
    name: entry.name,
    tag,
    address: entry.address,
    addressKind,
    provider: entry.l1Wallet?.provider,
    provenance: entry.l1Wallet?.provenance,
  }
}

export function contactsToNativeJson(contacts: ContactRow[]): string {
  return JSON.stringify(
    contacts.map((c) => ({
      id: c.id,
      name: c.name,
      tag: c.addressKind === "ethereum-l1" ? c.tag : `@${c.tag}.zk.money`,
      address: c.address,
      addressKind: c.addressKind,
      provider: c.provider,
      provenance: c.provenance,
    })),
  )
}

/**
 * Mobile-side contacts directory built on top of `useAddressBook` from
 * `@obsidion/front-core`. front-core exposes only async accessors; this hook
 * adds:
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
    const entries = await ContactStorage.get().getEntries()
    const rows: ContactRow[] = entries.filter(isPaymentContactEntry).map(contactRowFromEntry)
    setContacts(rows)
  }, [])

  // Seed dev contacts into ContactStorage (idempotent). Critically the
  // address fields are what makes the chat-history filter find a real contact.
  useEffect(() => {
    const seedAndLoad = async () => {
      const contactStorage = ContactStorage.get()
      await contactStorage.initialize()
      const entries = await contactStorage.getEntries()
      for (const contact of SEED_CONTACTS) {
        const existing = entries.find((entry) => entry.tag === contact.tag)
        if (!existing) {
          try {
            await contactStorage.addEntry({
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

  const contactsJson = useMemo(() => contactsToNativeJson(contacts), [contacts])

  const lookup = useCallback(
    (idOrTag: string): ContactRow | undefined =>
      contacts.find((c) => c.id === idOrTag || c.tag === idOrTag),
    [contacts],
  )

  return { contacts, contactsJson, refresh, lookup }
}
