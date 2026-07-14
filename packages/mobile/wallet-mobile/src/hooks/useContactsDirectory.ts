import { useCallback, useEffect, useMemo, useState } from "react"
import { Contact, ContactStorage, isZeroAddress } from "@obsidion/front-core"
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

export function isPaymentContactEntry(entry: Contact): boolean {
  const addressKind = entry.addressKind ?? "aztec-l2"
  if (!entry.address) return false
  // Hide any zero-address contact a token mint may have persisted before the
  // upsert guard landed (see `upsertDepositL1WalletContact`). A mint isn't a
  // routable wallet — it shouldn't pollute the directory as "External Wallet"
  // / "0x000…". This read-time filter also keeps it out of every consumer that
  // scans `contacts` (resolveWalletLabel, the tx-detail contact enrichment).
  if (isZeroAddress(entry.address)) return false
  // L1 wallets removed by the user survive in storage as tombstones (see
  // ContactL1Wallet.deletedAt) — hide them here too.
  if (entry.l1Wallet?.deletedAt !== undefined) return false
  return addressKind === "ethereum-l1" || (addressKind === "aztec-l2" && !!entry.tag)
}

export function contactRowFromEntry(entry: Contact): ContactRow {
  const isL1 = (entry.addressKind ?? "aztec-l2") === "ethereum-l1"
  // The payment directory only carries L1 wallets and tagged L2 contacts (see
  // `isPaymentContactEntry`, which gates this map). Pending handshake rows are
  // filtered out upstream, so a non-L1 entry here is always a routable L2
  // contact — collapse the kind accordingly.
  const addressKind: "aztec-l2" | "ethereum-l1" = isL1 ? "ethereum-l1" : "aztec-l2"
  const tag = isL1 ? truncateAddress(entry.address) : entry.tag!
  const provider = entry.l1Wallet?.provider ?? "unknown"

  return {
    id: isL1 ? `l1:${provider}:${entry.address.toLowerCase()}` : entry.tag!,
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

/**
 * Mobile-side contacts directory built on top of `ContactStorage` from
 * `@obsidion/front-core`. ContactStorage exposes only async accessors; this
 * hook adds:
 *
 *   - `useState<ContactRow[]>` cache so the UI re-renders on add/refresh
 *   - `contactsJson` derivation in the `@${tag}.zk.money` shape the SwiftUI
 *     bridge expects
 *   - Tab-focus-driven refresh via `useFocusEffect`
 *   - `lookup(tag)` accessor for resolving an address by bare tag
 */
export function useContactsDirectory() {
  const [contacts, setContacts] = useState<ContactRow[]>([])

  const refresh = useCallback(async () => {
    const entries = await ContactStorage.get().getEntries()
    const rows: ContactRow[] = entries.filter(isPaymentContactEntry).map(contactRowFromEntry)
    setContacts(rows)
  }, [])

  useEffect(() => {
    const loadOnMount = async () => {
      await ContactStorage.get().initialize()
      await refresh()
    }
    loadOnMount().catch(console.warn)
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

  // Address-keyed L2 lookup. Reads from the already-loaded `contacts` list —
  // no additional storage reads. Case-insensitive defensively; Aztec L2
  // addresses canonicalize lowercase but a manually-entered contact might
  // not. L1 contacts are excluded so an ETH/L2 address collision (40 vs 64
  // hex chars makes this near-impossible anyway) can never confuse the
  // activity feed.
  const lookupByAddress = useCallback(
    (address: string): ContactRow | undefined => {
      const needle = address.toLowerCase()
      return contacts.find(
        (c) => c.addressKind !== "ethereum-l1" && c.address.toLowerCase() === needle,
      )
    },
    [contacts],
  )

  return { contacts, contactsJson, refresh, lookup, lookupByAddress }
}
