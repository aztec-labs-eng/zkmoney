import { useEffect, useState } from "react"
import type { Address } from "viem"
import { ContactStorage } from "@obsidion/front-core"
import type { Contact } from "@obsidion/front-core"

export interface SavedL1Wallet {
  address: Address
  name: string
  entry: Contact
}

/** Most-recent L1 wallet contacts (saved recipients + deposit funders), tombstones hidden. */
export const useSavedL1Wallets = (limit = 3): SavedL1Wallet[] => useSavedL1WalletList(limit).wallets

/** `useSavedL1Wallets`, and whether the contacts were read. */
export function useSavedL1WalletList(limit = 3): { wallets: SavedL1Wallet[]; loaded: boolean } {
  const [wallets, setWallets] = useState<SavedL1Wallet[]>([])
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    // Before the storage is opened `get` throws; the list stays empty like any failed read.
    Promise.resolve()
      .then(() => ContactStorage.get().getEntries())
      .then((entries) => {
        const rows = entries
          .filter((e) => e.addressKind === "ethereum-l1" && !!e.l1Wallet)
          .filter((e) => {
            const w = e.l1Wallet!
            return !w.deletedAt || (w.lastUsedAt ?? 0) > w.deletedAt
          })
          .sort((a, b) => (b.l1Wallet!.lastUsedAt ?? 0) - (a.l1Wallet!.lastUsedAt ?? 0))
          .slice(0, limit)
          .map((e) => ({ address: e.address as Address, name: e.name, entry: e }))
        setWallets(rows)
      })
      .catch((e: unknown) => console.warn("[l1] saved wallets unread", e))
      .finally(() => setLoaded(true))
  }, [limit])
  return { wallets, loaded }
}
